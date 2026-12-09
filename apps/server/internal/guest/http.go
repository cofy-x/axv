package guest

import (
	"context"
	"crypto/subtle"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/guest/image"
	"github.com/cofy-x/axv/apps/server/internal/guest/protocol"
	"github.com/cofy-x/axv/apps/server/internal/platform/httpx"
)

func (s *service) handler() http.Handler {
	mux := http.NewServeMux()
	s.access.Register(mux)
	mux.HandleFunc("GET /v1/health", func(w http.ResponseWriter, r *http.Request) {
		health := protocol.Health{Version: protocol.Version, MachineID: s.config.MachineID, BootID: s.bootID, InstanceID: s.instanceID}
		health.SSHAvailable = image.Has(s.capabilities, "ssh") && s.access.Info(r.Context()).Available
		taskError := s.taskAvailabilityError()
		health.Capabilities = []string{}
		for _, capability := range image.Capabilities() {
			if image.Has(s.capabilities, capability) && (capability != "ssh" || health.SSHAvailable) && (capability != "project-tasks" || taskError == nil) {
				health.Capabilities = append(health.Capabilities, capability)
			}
		}
		if err := s.projectReady(); err != nil {
			health.Reason = err.Error()
		} else {
			health.Ready = true
		}
		if health.Reason == "" && image.Has(s.capabilities, "project-tasks") && taskError != nil {
			health.Reason = "Project tasks unavailable: " + taskError.Error()
		}
		respond(w, http.StatusOK, health)
	})
	mux.HandleFunc("POST /v1/exec", s.execute)
	s.files.Register(mux)
	mux.HandleFunc("POST /v1/project-github/{action}", s.projectGitHub)
	for _, action := range []string{"submit", "inspect", "logs", "cancel"} {
		mux.HandleFunc("POST /v1/project-tasks/"+action, func(w http.ResponseWriter, r *http.Request) { s.projectTaskRequest(w, r, action) })
	}
	s.terminals.Register(mux)
	s.codex.Register(mux)
	mux.HandleFunc("POST /v1/shutdown", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
		defer cancel()
		if err := s.shutdown(ctx); err != nil {
			fail(w, http.StatusServiceUnavailable, "shutdown_failed", err)
			return
		}
		respond(w, http.StatusAccepted, map[string]bool{"accepted": true})
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+s.config.Token)) != 1 {
			fail(w, http.StatusForbidden, "forbidden", fmt.Errorf("guest authentication failed"))
			return
		}
		capability := ""
		switch {
		case r.URL.Path == "/v1/project-files/restore-check":
			capability = "project-restore"
		case r.URL.Path == "/v1/project-preview":
			capability = "project-previews"
		case strings.HasPrefix(r.URL.Path, "/v1/project-github/"):
			capability = "project-github"
		case r.URL.Path == "/v1/exec":
			capability = "exec"
		case strings.HasPrefix(r.URL.Path, "/v1/project-files"):
			capability = "project-files"
		case strings.HasPrefix(r.URL.Path, "/v1/project-tasks"):
			capability = "project-tasks"
		case strings.HasPrefix(r.URL.Path, "/v1/terminals"):
			capability = "terminals"
		case strings.HasPrefix(r.URL.Path, "/v1/codex"):
			capability = "codex"
		case strings.HasPrefix(r.URL.Path, "/v1/ssh"):
			capability = "ssh"
		case strings.HasPrefix(r.URL.Path, "/v1/network"):
			capability = "network"
		}
		if capability != "" && !image.Has(s.capabilities, capability) {
			fail(w, http.StatusNotImplemented, "unsupported", fmt.Errorf("guest capability %s is not declared by this image", capability))
			return
		}
		mux.ServeHTTP(w, r)
	})
}

func respond(w http.ResponseWriter, status int, value any) {
	httpx.WriteJSON(w, status, value)
}

func fail(w http.ResponseWriter, status int, code string, err error) {
	httpx.WriteError(w, status, code, err.Error())
}

func decode(w http.ResponseWriter, r *http.Request, target any) error {
	return httpx.DecodeJSON(w, r, target, httpx.DecodeOptions{MaxBytes: 64 << 10})
}
