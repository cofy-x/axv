package terminal

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/cofy-x/axv/apps/server/internal/guest/protocol"
	"github.com/cofy-x/axv/apps/server/internal/platform/httpx"
	"github.com/cofy-x/axv/apps/server/internal/platform/termsize"
	"github.com/cofy-x/axv/apps/server/internal/platform/wspty"
)

type Host interface {
	Context() context.Context
	BootID() string
	Directory(rel string) (string, error)
}

type Manager struct {
	host     Host
	mu       sync.Mutex
	sessions map[string]*Session
	requests map[string]string
	sequence uint64
	closed   bool
}

type Session struct {
	mu            sync.Mutex
	terminateOnce sync.Once
	id, request   string
	sequence      uint64
	file          *os.File
	cmd           *exec.Cmd
	done          chan struct{}
	ring          []byte
	truncated     bool
	ended         bool
	attached      bool
	output        chan []byte
}

func New(host Host) *Manager {
	return &Manager{host: host, sessions: map[string]*Session{}, requests: map[string]string{}}
}

func (m *Manager) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /v1/terminals", m.list)
	mux.HandleFunc("POST /v1/terminals", m.create)
	mux.HandleFunc("GET /v1/terminals/{id}", m.info)
	mux.HandleFunc("DELETE /v1/terminals/{id}", m.end)
	mux.HandleFunc("GET /v1/terminals/{id}/attach", m.attach)
}

func (m *Manager) Lookup(id string) *Session {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.sessions[id]
}

func (s *Session) Attached() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.attached
}

func (s *Session) Description(boot string) protocol.Terminal {
	s.mu.Lock()
	defer s.mu.Unlock()
	status := "running"
	if s.ended {
		status = "ended"
	}
	return protocol.Terminal{ID: s.id, BootID: boot, Status: status, Sequence: s.sequence}
}

func StartSessionForTest(id string, file *os.File, cmd *exec.Cmd) *Session {
	s := &Session{id: id, file: file, cmd: cmd, done: make(chan struct{})}
	go s.run()
	return s
}

func (s *Session) Done() <-chan struct{} { return s.done }

func (s *Session) Terminate() { s.terminate() }

func (s *Session) ReplaySnapshot() (ended, truncated bool, ring []byte) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.ended, s.truncated, append([]byte(nil), s.ring...)
}

func respond(w http.ResponseWriter, status int, value any) {
	httpx.WriteJSON(w, status, value)
}

func fail(w http.ResponseWriter, status int, code string, err error) {
	httpx.WriteError(w, status, code, err.Error())
}

func (m *Manager) create(w http.ResponseWriter, r *http.Request) {
	var req protocol.TerminalRequest
	if err := httpx.DecodeJSON(w, r, &req, httpx.DecodeOptions{MaxBytes: 1 << 20}); err != nil {
		fail(w, 400, "invalid_request", err)
		return
	}
	if len(req.RequestID) < 8 || len(req.RequestID) > 128 {
		fail(w, 400, "invalid_request", fmt.Errorf("requestId must contain 8–128 bytes"))
		return
	}
	if req.Cols == 0 {
		req.Cols = termsize.DefaultCols
	}
	if req.Rows == 0 {
		req.Rows = termsize.DefaultRows
	}
	if !termsize.Valid(int(req.Cols), int(req.Rows)) {
		fail(w, 400, "invalid_request", fmt.Errorf("invalid terminal size"))
		return
	}
	raw, _ := json.Marshal(req)
	m.mu.Lock()
	defer m.mu.Unlock()
	if prior, ok := m.requests[req.RequestID]; ok {
		session := m.sessions[prior]
		if session.request != string(raw) {
			fail(w, 409, "idempotency_conflict", fmt.Errorf("requestId was used for a different terminal request"))
			return
		}
		respond(w, 200, session.Description(m.host.BootID()))
		return
	}
	if m.closed || len(m.sessions) >= 1024 {
		fail(w, 503, "terminal_limit", fmt.Errorf("guest terminal history is full or the service is stopping"))
		return
	}
	active := 0
	for _, session := range m.sessions {
		session.mu.Lock()
		if !session.ended {
			active++
		}
		session.mu.Unlock()
	}
	if active >= 16 {
		fail(w, 503, "terminal_limit", fmt.Errorf("end another guest terminal before starting a new one"))
		return
	}
	dir, err := m.host.Directory(req.Directory)
	if err != nil {
		fail(w, 400, "invalid_directory", err)
		return
	}
	f, cmd, err := startTerminal(dir, req.Cols, req.Rows)
	if err != nil {
		fail(w, 502, "terminal_failed", err)
		return
	}
	m.sequence++
	session := &Session{
		id:       id(),
		request:  string(raw),
		sequence: m.sequence,
		file:     f,
		cmd:      cmd,
		done:     make(chan struct{}),
	}
	m.sessions[session.id], m.requests[req.RequestID] = session, session.id
	go session.run()
	respond(w, 201, session.Description(m.host.BootID()))
}

func (s *Session) run() {
	readDone := make(chan struct{})
	go func() { s.read(); close(readDone) }()
	_ = s.cmd.Wait()
	// Drain ordinary exit output, but do not let an inherited PTY keep the shell alive.
	select {
	case <-readDone:
	case <-time.After(250 * time.Millisecond):
	}
	s.file.Close()
	<-readDone
	s.mu.Lock()
	s.ended = true
	if len(s.ring) > 16<<10 {
		s.ring = append([]byte(nil), s.ring[len(s.ring)-(16<<10):]...)
		s.truncated = true
	}
	if s.output != nil {
		close(s.output)
		s.output = nil
	}
	s.mu.Unlock()
	close(s.done)
}

func (s *Session) read() {
	buffer := make([]byte, 16<<10)
	for {
		n, err := s.file.Read(buffer)
		if n > 0 {
			chunk := append([]byte(nil), buffer[:n]...)
			s.mu.Lock()
			s.ring = append(s.ring, chunk...)
			if len(s.ring) > 1<<20 {
				s.ring = append([]byte(nil), s.ring[len(s.ring)-(1<<20):]...)
				s.truncated = true
			}
			if s.output != nil {
				select {
				case s.output <- chunk:
				default:
					close(s.output)
					s.output = nil
				}
			}
			s.mu.Unlock()
		}
		if err != nil {
			break
		}
	}
}

func (m *Manager) list(w http.ResponseWriter, _ *http.Request) {
	m.mu.Lock()
	defer m.mu.Unlock()
	result := make([]protocol.Terminal, 0, len(m.sessions))
	for _, session := range m.sessions {
		result = append(result, session.Description(m.host.BootID()))
	}
	respond(w, 200, map[string]any{"terminals": result})
}

func (m *Manager) info(w http.ResponseWriter, r *http.Request) {
	s := m.Lookup(r.PathValue("id"))
	if s == nil {
		fail(w, 404, "terminal_lost", fmt.Errorf("terminal does not exist in this guest boot"))
		return
	}
	respond(w, 200, s.Description(m.host.BootID()))
}

func (m *Manager) end(w http.ResponseWriter, r *http.Request) {
	s := m.Lookup(r.PathValue("id"))
	if s == nil {
		fail(w, 404, "terminal_lost", fmt.Errorf("terminal does not exist in this guest boot"))
		return
	}
	s.terminate()
	respond(w, 200, s.Description(m.host.BootID()))
}

func (m *Manager) Close() {
	m.mu.Lock()
	m.closed = true
	sessions := make([]*Session, 0, len(m.sessions))
	for _, s := range m.sessions {
		sessions = append(sessions, s)
	}
	m.mu.Unlock()
	var wg sync.WaitGroup
	for _, s := range sessions {
		wg.Add(1)
		go func() { defer wg.Done(); s.terminate() }()
	}
	wg.Wait()
}

func (m *Manager) attach(w http.ResponseWriter, r *http.Request) {
	s := m.Lookup(r.PathValue("id"))
	if s == nil {
		fail(w, 404, "terminal_lost", fmt.Errorf("terminal does not exist in this guest boot"))
		return
	}
	s.mu.Lock()
	if s.attached {
		s.mu.Unlock()
		fail(w, 409, "terminal_attached", fmt.Errorf("this terminal already has an active attachment"))
		return
	}
	s.attached = true
	output := make(chan []byte, 64)
	s.output = output
	replay, truncated, ended := append([]byte(nil), s.ring...), s.truncated, s.ended
	if ended {
		close(output)
		s.output = nil
	}
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		s.attached = false
		if s.output == output {
			s.output = nil
		}
		s.mu.Unlock()
	}()
	// The host has authenticated the request with a per-machine secret. This API
	// is reachable only over vsock or the guest's private Unix socket.
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
	if err != nil {
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(wspty.DefaultMaxMessageBytes)
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	stop := context.AfterFunc(m.host.Context(), cancel)
	defer stop()
	write := func(kind websocket.MessageType, data []byte) error {
		return wspty.WriteMessage(ctx, conn, 10*time.Second, kind, data)
	}
	ready, _ := json.Marshal(map[string]any{"ready": true, "bootId": m.host.BootID(), "replayTruncated": truncated})
	if write(websocket.MessageText, ready) != nil {
		return
	}
	if len(replay) > 0 && write(websocket.MessageBinary, replay) != nil {
		return
	}
	inputDone := make(chan struct{})
	go func() {
		defer close(inputDone)
		defer cancel()
		for {
			kind, b, err := conn.Read(ctx)
			if err != nil {
				return
			}
			if kind == websocket.MessageBinary {
				if err = s.file.SetWriteDeadline(time.Now().Add(5 * time.Second)); err != nil {
					return
				}
				if _, err = s.file.Write(b); err != nil {
					return
				}
			} else {
				resize, err := wspty.DecodeControl(b, false)
				if err != nil {
					return
				}
				if s.resize(uint16(resize.Cols), uint16(resize.Rows)) != nil {
					return
				}
			}
		}
	}()
	defer func() { cancel(); conn.CloseNow(); <-inputDone }()
	for {
		select {
		case b, open := <-output:
			if !open {
				if s.Description(m.host.BootID()).Status == "ended" {
					_ = write(websocket.MessageText, []byte(`{"ended":true,"message":"Guest terminal ended."}`))
					_ = conn.Close(websocket.StatusNormalClosure, "Terminal ended")
				} else {
					_ = conn.Close(websocket.StatusTryAgainLater, "Output backlog exceeded; reconnect to replay")
				}
				return
			}
			if err = write(websocket.MessageBinary, b); err != nil {
				return
			}
		case <-ctx.Done():
			return
		}
	}
}

func id() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b[:])
}
