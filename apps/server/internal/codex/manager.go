// Package codex owns local persistent Codex conversations, runs and attachments.
package codex

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"path/filepath"
	"sync"

	"github.com/cofy-x/axv/apps/server/internal/codex/vmproxy"
	"github.com/cofy-x/axv/apps/server/internal/platform/diagnostics"
	"github.com/cofy-x/axv/apps/server/internal/storage"
)

// Options contains resolved inputs supplied by the desktop composition root.
// Codex does not resolve profiles or depend on desktop listener configuration.
type Options struct {
	DataDir          string
	ProfileHome      string
	ConfigPath       string
	WorkspaceDir     string
	ProxyURL         string
	TmuxSocket       string
	RunnerExecutable string
	RunnerSubcommand string
	DefaultFullAuto  bool
	ExtraEnv         func() []string
	ExtraConfig      func() []string
	HistoryHome      func() string
	Logger           *diagnostics.Logger
}

// ErrorKind classifies service failures independently of a transport protocol.
type ErrorKind uint8

const (
	Invalid ErrorKind = iota + 1
	Conflict
	Unavailable
)

// Error carries the stable feature code and user-facing reason for a failure.
type Error struct {
	Kind    ErrorKind
	Code    string
	Message string
}

func (e *Error) Error() string { return e.Message }

func failure(kind ErrorKind, code, message string) error {
	return &Error{Kind: kind, Code: code, Message: message}
}

type runGate struct {
	token chan struct{}
	users int
}

// Gates serialize one run and release their memory when no callers remain.
type runGates struct {
	mu    sync.Mutex
	gates map[string]*runGate
}

func (g *runGates) acquire(ctx context.Context, id string) (func(), error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	g.mu.Lock()
	if g.gates == nil {
		g.gates = make(map[string]*runGate)
	}
	gate := g.gates[id]
	if gate == nil {
		gate = &runGate{token: make(chan struct{}, 1)}
		g.gates[id] = gate
	}
	gate.users++
	g.mu.Unlock()
	forget := func() {
		g.mu.Lock()
		gate.users--
		if gate.users == 0 {
			delete(g.gates, id)
		}
		g.mu.Unlock()
	}
	select {
	case gate.token <- struct{}{}:
		release := func() { <-gate.token; forget() }
		if err := ctx.Err(); err != nil {
			release()
			return nil, err
		}
		return release, nil
	case <-ctx.Done():
		forget()
		return nil, ctx.Err()
	}
}

func (m *Manager) connectionCount(id string) int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.connections[id])
}

type Manager struct {
	store         *storage.Store
	databaseID    string
	socket        string
	namePrefix    string
	settings      Options
	ctx           context.Context
	cancel        context.CancelFunc
	mu            sync.Mutex
	wg            sync.WaitGroup
	closed        bool
	runGates      runGates
	inputGates    runGates
	copyModes     sync.Map
	attachments   int
	leases        map[*Attachment]bool
	connections   map[string]map[*Attachment]bool
	activityMu    sync.Mutex
	activityEpoch string
	activityRead  uint64
	runnerCommand func(string) ([]string, error)
	verifyHistory func(context.Context, string, string, string, []string, string) error
	probe         func(context.Context) Info
	run           func(context.Context, string, ...string) (string, error)
}

func New(store *storage.Store, settings Options) (*Manager, error) {
	if settings.RunnerExecutable != "" && !filepath.IsAbs(settings.RunnerExecutable) {
		return nil, fmt.Errorf("Codex runner executable must be absolute")
	}
	dir, err := filepath.Abs(settings.DataDir)
	if err != nil {
		return nil, err
	}
	dir, err = filepath.EvalSymlinks(dir)
	if err != nil {
		return nil, err
	}
	id, err := store.DatabaseID(context.Background())
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(context.Background())
	m := &Manager{
		store:         store,
		databaseID:    id,
		settings:      settings,
		socket:        settings.TmuxSocket,
		namePrefix:    "axv-codex-" + instanceID(id, dir),
		ctx:           ctx,
		cancel:        cancel,
		connections:   make(map[string]map[*Attachment]bool),
		leases:        make(map[*Attachment]bool),
		activityEpoch: rand.Text(),
		probe:         probe,
		run:           command,
		verifyHistory: verifyCodexHistory,
	}
	m.runnerCommand = m.defaultRunnerCommand
	return m, nil
}

// Done closes when the service starts shutting down.
func (m *Manager) Done() <-chan struct{} { return m.ctx.Done() }

// Close cancels service operations and detaches clients without ending runs.
func (m *Manager) Close() {
	m.mu.Lock()
	m.closed = true
	m.cancel()
	leases := make([]*Attachment, 0, len(m.leases))
	for lease := range m.leases {
		leases = append(leases, lease)
	}
	m.mu.Unlock()
	for _, lease := range leases {
		lease.Close()
	}
	m.wg.Wait()
}

// begin admits ordinary service work before shutdown starts waiting.
func (m *Manager) begin(parent context.Context) (context.Context, func(), error) {
	if err := parent.Err(); err != nil {
		return nil, nil, err
	}
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return nil, nil, failure(Unavailable, "server_stopping", "AXV is stopping. Try again after restarting it.")
	}
	m.wg.Add(1)
	m.mu.Unlock()
	ctx, cancel := context.WithCancel(parent)
	stop := context.AfterFunc(m.ctx, cancel)
	return ctx, func() { stop(); cancel(); m.wg.Done() }, nil
}

// DatabaseID is the immutable desktop store identity captured at startup.
func (m *Manager) DatabaseID() string { return m.databaseID }

// Info checks host dependencies and routing, without starting a conversation.
func (m *Manager) Info(ctx context.Context) (Info, error) {
	ctx, done, err := m.begin(ctx)
	if err != nil {
		return Info{}, err
	}
	defer done()
	info := m.probe(ctx)
	info.DefaultProjectPath, info.ConfigPath = m.settings.WorkspaceDir, m.settings.ConfigPath
	_, info.Network = m.environment(ctx)
	status := vmproxy.FromEnvironment().Status()
	info.VMProxy = &status
	return info, ctx.Err()
}

// List reconciles known conversations without launching or continuing them.
func (m *Manager) List(ctx context.Context) ([]Session, error) {
	ctx, done, err := m.begin(ctx)
	if err != nil {
		return nil, err
	}
	defer done()
	sessions, err := m.store.CodexSessions(ctx)
	if err != nil {
		return nil, err
	}
	result := make([]Session, 0, len(sessions))
	for _, session := range sessions {
		observed, err := m.observedSession(ctx, session)
		if err != nil {
			return nil, err
		}
		result = append(result, observed)
	}
	return result, nil
}

func (m *Manager) list(ctx context.Context) ([]storage.CodexSession, error) {
	sessions, err := m.store.CodexSessions(ctx)
	if err != nil {
		return nil, err
	}
	for i := range sessions {
		sessions[i], err = m.visibleSession(ctx, sessions[i])
		if err != nil {
			return nil, err
		}
	}
	return sessions, nil
}

// Runtime uncertainty preserves known identity and durable status for reads.
func (m *Manager) visibleSession(ctx context.Context, session storage.CodexSession) (storage.CodexSession, error) {
	release, err := m.runGates.acquire(ctx, session.RunID)
	if err != nil {
		return session, err
	}
	defer release()
	return m.visibleSessionLocked(ctx, session)
}

func (m *Manager) visibleSessionLocked(ctx context.Context, session storage.CodexSession) (storage.CodexSession, error) {
	current, err := m.reconcileLocked(ctx, session)
	var unavailable *Error
	if errors.As(err, &unavailable) && unavailable.Kind == Unavailable {
		current.Reason = unavailable.Message
		return current, nil
	}
	return current, err
}

// Keep inspection, its transient diagnostic and the activity stamp inside the
// same exact-run gate. A delayed list must not republish an older inspection
// after a later End or healthy recovery has already been observed.
func (m *Manager) observedSession(ctx context.Context, session storage.CodexSession) (Session, error) {
	release, err := m.runGates.acquire(ctx, session.RunID)
	if err != nil {
		return Session{}, err
	}
	defer release()
	session, err = m.visibleSessionLocked(ctx, session)
	if err != nil {
		return Session{}, err
	}
	return m.describeObserved(session), nil
}

// Get returns the latest recorded run of a conversation.
func (m *Manager) Get(ctx context.Context, id string) (Session, error) {
	ctx, done, err := m.begin(ctx)
	if err != nil {
		return Session{}, err
	}
	defer done()
	session, err := m.store.CodexSession(ctx, id)
	if err != nil {
		return Session{}, err
	}
	return m.observedSession(ctx, session)
}

// Projects reads recent confirmed projects without inspecting runtime state.
func (m *Manager) Projects(ctx context.Context) ([]storage.CodexProject, error) {
	ctx, done, err := m.begin(ctx)
	if err != nil {
		return nil, err
	}
	defer done()
	return m.store.CodexProjects(ctx)
}

// Patch updates metadata without probing, reconciling or reconnecting a run.
func (m *Manager) Patch(ctx context.Context, id string, patch storage.CodexMetadataPatch) (Session, error) {
	ctx, done, err := m.begin(ctx)
	if err != nil {
		return Session{}, err
	}
	defer done()
	session, err := m.store.PatchCodexMetadata(ctx, id, patch)
	session.Connections = m.connectionCount(session.RunID)
	return m.describe(session), err
}

func validSize(cols, rows int) bool { return cols >= 2 && cols <= 500 && rows >= 1 && rows <= 200 }
