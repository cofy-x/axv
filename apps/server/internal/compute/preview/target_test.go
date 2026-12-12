package preview

import (
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/cofy-x/axv/apps/server/internal/compute"
	"github.com/cofy-x/axv/apps/server/internal/compute/gateway"
	"github.com/cofy-x/axv/apps/server/internal/guest/protocol"
)

func TestGatewayResolverKeepsLocalPreviewOnCapturedHost(t *testing.T) {
	// Keep the path short enough for a Unix socket on all supported hosts.
	dir, err := os.MkdirTemp("", "axv-preview-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	socket := filepath.Join(dir, "host.sock")
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	binding := testBinding()
	var replaced atomic.Bool
	host := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/runtime":
			_ = json.NewEncoder(w).Encode(compute.Runtime{Ready: true, ProtocolVersion: compute.ProtocolVersion, HostID: binding.HostID, ConfigFingerprint: "original"})
		case "/v1/projects/project-one/binding":
			current := binding
			if replaced.Load() {
				current.InstanceID = "next-guest"
			}
			_ = json.NewEncoder(w).Encode(compute.ProjectBindingResult{Binding: current})
		case "/v1/project-preview":
			if r.Header.Get(protocol.PreviewPathHeader) != "/assets/main%2Fone" || r.Header.Get(protocol.PreviewPortHeader) != "5173" || r.URL.RawQuery != "v=2" {
				t.Errorf("private preview request lost path, port or query: %s %+v", r.URL, r.Header)
			}
			http.SetCookie(w, &http.Cookie{Name: "axv_preview_forged", Value: "drop"})
			http.SetCookie(w, &http.Cookie{Name: "application", Value: "keep", Domain: "example.com"})
		default:
			http.NotFound(w, r)
		}
	})}
	go host.Serve(listener)
	t.Cleanup(func() { host.Close() })

	g := gateway.NewGateway("", gateway.GatewayOptions{})
	defer g.Close()
	g.Bind(socket, binding.HostID, "original")
	target, err := GatewayResolver(g)(t.Context(), binding, 5173)
	if err != nil {
		t.Fatal(err)
	}
	defer target.Close()
	g.Bind(filepath.Join(dir, "other.sock"), "another-host", "other")
	if err := target.Validate(t.Context()); err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest("GET", "http://preview.localhost/assets/main%2Fone?v=2", nil)
	w := httptest.NewRecorder()
	target.Handler.ServeHTTP(w, request)
	cookies := w.Result().Cookies()
	if w.Code != http.StatusOK || len(cookies) != 1 || cookies[0].Name != "application" || cookies[0].Domain != "" {
		t.Fatalf("local preview response was not confined: %d %+v", w.Code, cookies)
	}
	replaced.Store(true)
	if err := target.Validate(t.Context()); err == nil {
		t.Fatal("accepted replacement guest on captured socket")
	}
	host.Close()
	w = httptest.NewRecorder()
	target.Handler.ServeHTTP(w, request)
	if w.Code != http.StatusServiceUnavailable || strings.TrimSpace(w.Body.String()) != "The original VM preview is unavailable." {
		t.Fatalf("local proxy error: HTTP %d %q", w.Code, w.Body.String())
	}
}
