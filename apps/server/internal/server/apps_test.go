package server

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/cofy-x/axv/apps/server/internal/apps"
	"github.com/cofy-x/axv/apps/server/internal/codex"
	codexhttp "github.com/cofy-x/axv/apps/server/internal/codex/httpapi"
	"github.com/cofy-x/axv/apps/server/internal/storage"
	"github.com/cofy-x/axv/apps/server/internal/terminal"
)

func testAppZip(t *testing.T) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, content := range map[string]string{
		"axv-app.json": `{"schemaVersion":2,"apiVersion":2,"id":"local.example","title":"Example","version":"1.0.0","capabilities":{"storage":true}}`,
		"index.html":   `<!doctype html><title>Example</title><script src="./_axv/sdk.js"></script><script type="module" src="./main.js"></script>`,
		"main.js":      `console.log("ok");`,
	} {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := io.WriteString(w, content); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestOpaqueAppRequestsCannotReachAnyDesktopAPI(t *testing.T) {
	reached := false
	s, err := storage.Open(filepath.Join(t.TempDir(), "axv.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	manager, err := codex.New(s, codex.Options{DataDir: t.TempDir(), WorkspaceDir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	defer manager.Close()
	agents := codexhttp.New(manager)
	defer agents.Close()
	terminals := terminal.New()
	defer terminals.Close()
	app := http.NewServeMux()
	app.Handle("/", http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { reached = true; w.WriteHeader(200) }))
	appsStore, err := apps.OpenShared(s.DB(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer appsStore.Close()
	apps.New(appsStore).Register(app)
	h := newHandler(app, terminals, agents)
	for _, path := range []string{"/api/runtime", "/api/bootstrap", "/api/terminal/info", "/api/host/codex/info", "/api/apps", "/api/project-previews/project-one"} {
		for _, origin := range []string{"null", ""} {
			r := httptest.NewRequest("GET", "http://localhost:3001"+path, nil)
			r.RemoteAddr = "127.0.0.1:1234"
			if origin != "" {
				r.Header.Set("Origin", origin)
			} else {
				r.Header.Set("Sec-Fetch-Site", "cross-site")
			}
			w := httptest.NewRecorder()
			h.ServeHTTP(w, r)
			if w.Code != 403 || !strings.Contains(w.Body.String(), "sandbox_request_forbidden") || reached {
				t.Fatalf("opaque API reached %s: %d %s", path, w.Code, w.Body.String())
			}
		}
	}
	for _, site := range []string{"same-site", "cross-site"} {
		r := httptest.NewRequest("GET", "http://localhost:3001/api/bootstrap", nil)
		r.RemoteAddr = "127.0.0.1:1234"
		r.Header.Set("Sec-Fetch-Site", site)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != 403 || reached {
			t.Fatalf("preview-origin API read was accepted: %s %d", site, w.Code)
		}
	}

	// Install a bundle and open a runtime session; verify /app-bundle/{token}/
	// serves HTML with sandbox CSP and allows opaque-origin ESM subresources.
	r := httptest.NewRequest("POST", "http://localhost:3001/api/apps/install", bytes.NewReader(testAppZip(t)))
	r.RemoteAddr = "127.0.0.1:1234"
	r.Header.Set("Origin", "http://localhost:3001")
	r.Header.Set("Content-Type", "application/zip")
	r.Header.Set(apps.StoreHeader, appsStore.ID())
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != 201 {
		t.Fatalf("install: %d %s", w.Code, w.Body.String())
	}
	var installed struct {
		App apps.Record `json:"app"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &installed); err != nil {
		t.Fatal(err)
	}

	sessReqBody, _ := json.Marshal(apps.SessionInput{
		Digest:     installed.App.Digest,
		Generation: installed.App.Generation,
		ClientID:   "client-1",
		WindowID:   "win-1",
	})
	r = httptest.NewRequest("POST", "http://localhost:3001/api/apps/local.example/sessions", bytes.NewReader(sessReqBody))
	r.RemoteAddr = "127.0.0.1:1234"
	r.Header.Set("Origin", "http://localhost:3001")
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set(apps.StoreHeader, appsStore.ID())
	w = httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != 201 {
		t.Fatalf("create session: %d %s", w.Code, w.Body.String())
	}
	var sess apps.SessionResponse
	if err := json.Unmarshal(w.Body.Bytes(), &sess); err != nil {
		t.Fatal(err)
	}

	r = httptest.NewRequest("GET", "http://localhost:3001"+sess.BundleURL, nil)
	r.RemoteAddr = "127.0.0.1:1234"
	w = httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != 200 || !strings.Contains(w.Header().Get("Content-Security-Policy"), "sandbox allow-scripts allow-forms;") || w.Header().Get("X-Frame-Options") != "SAMEORIGIN" {
		t.Fatalf("bundle HTML sandbox was overridden: %d %v", w.Code, w.Header())
	}

	// Opaque-origin ESM fetch to /app-bundle/{token}/main.js succeeds through newHandler.
	moduleURL := strings.TrimSuffix(sess.BundleURL, "index.html") + "main.js"
	r = httptest.NewRequest("GET", "http://localhost:3001"+moduleURL, nil)
	r.RemoteAddr = "127.0.0.1:1234"
	r.Header.Set("Origin", "null")
	r.Header.Set("Sec-Fetch-Site", "cross-site")
	w = httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != 200 || w.Header().Get("Access-Control-Allow-Origin") != "*" {
		t.Fatalf("bundle ESM subresource blocked: %d %v %s", w.Code, w.Header(), w.Body.String())
	}
}

func TestRemoteAppRoutesAreExplicit(t *testing.T) {
	for _, tc := range []struct {
		method, path       string
		allowed, localOnly bool
	}{
		{"GET", "/api/apps", true, false},
		{"GET", "/api/apps/local.app/data", true, false},
		{"GET", "/api/apps/local.app/icon/store-id/digest", true, false},
		{"POST", "/api/apps/local.app/sessions", true, false},
		{"POST", "/api/apps/local.app/sessions/key/renew", true, false},
		{"POST", "/api/apps/local.app/sessions/key/rpc", true, false},
		{"DELETE", "/api/apps/local.app/sessions/key", true, false},
		{"POST", "/api/apps/inspect", false, true},
		{"POST", "/api/apps/install", false, true},
		{"POST", "/api/apps/services", false, true},
		{"POST", "/api/apps/local.app/launch", true, false},
		{"PUT", "/api/apps/local.app", false, true},
		{"DELETE", "/api/apps/local.app", false, true},
		{"DELETE", "/api/apps/local.app/data", false, true},
		{"GET", "/app-bundle/token/index.html", true, false},
		{"GET", "/api/apps/local.app/future", false, false},
		{"PUT", "/api/apps/local.app/sessions/key/rpc", false, false},
	} {
		r := httptest.NewRequest(tc.method, tc.path, strings.NewReader(""))
		if got := remoteRoute(r); got != tc.allowed {
			t.Errorf("remote %s %s: %v", tc.method, tc.path, got)
		}
		if got := remoteLocalOnlyRoute(r); got != tc.localOnly {
			t.Errorf("local-only %s %s: %v", tc.method, tc.path, got)
		}
	}
}
