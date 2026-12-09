// Package guest owns execution inside a Linux VM. It cannot access host resources.
package guest

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/guest/internal/access"
	guestcodex "github.com/cofy-x/axv/apps/server/internal/guest/internal/codex"
	"github.com/cofy-x/axv/apps/server/internal/guest/internal/projectfs"
	"github.com/cofy-x/axv/apps/server/internal/guest/internal/tasks"
	guestterminal "github.com/cofy-x/axv/apps/server/internal/guest/internal/terminal"
	"github.com/cofy-x/axv/apps/server/internal/guest/protocol"
)

// Options is the typed service entry used by the AXV command tree.
type Options struct {
	ConfigPath string
	Listen     string
}

func readConfig(path string) (protocol.Config, error) {
	var config protocol.Config
	file, err := os.Open(path)
	if err != nil {
		return config, err
	}
	defer file.Close()
	err = json.NewDecoder(io.LimitReader(file, 1<<20)).Decode(&config)
	return config, err
}

type service struct {
	config       protocol.Config
	bootID       string
	instanceID   string
	files        *projectfs.Service
	terminals    *guestterminal.Manager
	tasks        *tasks.Manager
	codex        *guestcodex.Manager
	taskError    error
	access       *access.Server
	capabilities []string
	executions   chan struct{}
	ctx          context.Context
	cancel       context.CancelFunc
	projectReady func() error
	shutdown     func(context.Context) error
}

type serviceHost struct{ service *service }

func (h serviceHost) Context() context.Context           { return h.service.ctx }
func (h serviceHost) BootID() string                     { return h.service.bootID }
func (h serviceHost) InstanceID() string                 { return h.service.instanceID }
func (h serviceHost) ProjectRoot() string                { return h.service.config.ProjectRoot }
func (h serviceHost) ProjectReady() error                { return h.service.projectReady() }
func (h serviceHost) Directory(r string) (string, error) { return h.service.files.ResolveDir(r) }

// newService assembles request handling independently of guest boot discovery,
// project-mount verification and listener creation.
func newService(ctx context.Context, config protocol.Config, bootID string, capabilities []string, projectReady func() error, shutdown func(context.Context) error) *service {
	ctx, cancel := context.WithCancel(ctx)
	s := &service{
		config: config, bootID: bootID, instanceID: rand.Text(), capabilities: append([]string(nil), capabilities...),
		executions: make(chan struct{}, 8), ctx: ctx, cancel: cancel, projectReady: projectReady, shutdown: shutdown,
	}
	host := serviceHost{service: s}
	s.access = access.New(ctx, config.MachineID, bootID)
	s.files = projectfs.New(host)
	s.terminals = guestterminal.New(host)
	s.codex = guestcodex.New(host)
	return s
}

func (s *service) directory(relative string) (string, error) {
	return s.files.ResolveDir(relative)
}

func (s *service) close() {
	s.cancel()
	s.terminals.Close()
	if s.codex != nil {
		s.codex.Close()
	}
	if s.tasks != nil {
		s.tasks.Close()
	}
}

func (s *service) serve(listener net.Listener, output io.Writer) error {
	defer s.close()
	defer listener.Close()
	server := &http.Server{Handler: s.handler(), ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 30 * time.Second}
	done := make(chan error, 1)
	go func() { done <- server.Serve(listener) }()
	fmt.Fprintf(output, "AXV_GUEST_READY %s\n", s.config.MachineID)
	select {
	case err := <-done:
		if !errors.Is(err, http.ErrServerClosed) {
			return err
		}
	case <-s.ctx.Done():
	}
	s.close()
	shutdown, stop := context.WithTimeout(context.Background(), 5*time.Second)
	defer stop()
	return server.Shutdown(shutdown)
}
