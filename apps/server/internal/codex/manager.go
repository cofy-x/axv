// Package codex owns local persistent Codex conversations, runs and attachments.
package codex

import (
	"context"
	"crypto/rand"
	"fmt"
	"path/filepath"
	"sync"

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
