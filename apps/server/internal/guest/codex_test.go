package guest

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	guestcodex "github.com/cofy-x/axv/apps/server/internal/guest/internal/codex"
)

func TestGuestCodexInfoAndCapabilityGating(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("OPENAI_API_KEY", "")
	t.Setenv("CODEX_HOME", filepath.Join(home, ".codex"))

	// Without "codex" capability, /v1/codex/info returns 501 unsupported.
	disabled := testService(t, "exec", "terminals")
	if w := guestRequest(disabled, http.MethodGet, "/v1/codex/info", ""); w.Code != http.StatusNotImplemented || !strings.Contains(w.Body.String(), `"code":"unsupported"`) {
		t.Fatalf("expected 501 unsupported when codex capability absent, got %d: %s", w.Code, w.Body.String())
	}

	// With "codex" capability, /v1/codex/info succeeds and reports defaults.
	s := testService(t, "exec", "terminals", "codex")
	defer s.codex.Close()
	w := guestRequest(s, http.MethodGet, "/v1/codex/info", "")
	if w.Code != http.StatusOK {
		t.Fatalf("GET /v1/codex/info = %d: %s", w.Code, w.Body.String())
	}
	var info guestcodex.Info
	if err := json.Unmarshal(w.Body.Bytes(), &info); err != nil {
		t.Fatalf("decode guestCodexInfo: %v", err)
	}
	if !info.FullAutoDefault {
		t.Fatalf("expected FullAutoDefault=true")
	}
	if info.AuthMode != "none" {
		t.Fatalf("expected authMode=none, got %q", info.AuthMode)
	}
	if info.Install.State != "idle" {
		t.Fatalf("expected install.state=idle, got %q", info.Install.State)
	}

	// Writing ~/.codex/auth.json reports authMode=oauth.
	if err := os.MkdirAll(filepath.Join(home, ".codex"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, ".codex", "auth.json"), []byte(`{"token":"demo"}`), 0600); err != nil {
		t.Fatal(err)
	}
	w = guestRequest(s, http.MethodGet, "/v1/codex/info", "")
	if w.Code != http.StatusOK {
		t.Fatalf("GET /v1/codex/info (oauth) = %d: %s", w.Code, w.Body.String())
	}
	if err := json.Unmarshal(w.Body.Bytes(), &info); err != nil {
		t.Fatal(err)
	}
	if info.AuthMode != "oauth" {
		t.Fatalf("expected authMode=oauth, got %q", info.AuthMode)
	}
}

func TestGuestCodexCreateSessionConfinesProjectPath(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	s := testService(t, "exec", "terminals", "codex")
	defer s.codex.Close()

	w := guestRequest(s, http.MethodPost, "/v1/codex/sessions", `{"projectPath":"../../etc"}`)
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "invalid_directory") {
		t.Fatalf("expected invalid_directory 400 for path traversal, got %d: %s", w.Code, w.Body.String())
	}
}

func TestGuestCodexBinaryPushVerifiesELFAndDigest(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	s := testService(t, "exec", "terminals", "codex")
	defer s.codex.Close()

	payload := make([]byte, 128)
	copy(payload[0:4], []byte{0x7f, 'E', 'L', 'F'})
	sum := sha256.Sum256(payload)
	hexSum := hex.EncodeToString(sum[:])

	// Missing digest is rejected.
	req := httptest.NewRequest(http.MethodPut, "/v1/codex/binary", strings.NewReader(string(payload)))
	req.Header.Set("Authorization", "Bearer "+s.config.Token)
	w := httptest.NewRecorder()
	s.handler().ServeHTTP(w, req)
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "invalid_digest") {
		t.Fatalf("expected invalid_digest 400, got %d: %s", w.Code, w.Body.String())
	}

	// Non-ELF payload is rejected.
	bad := []byte("#!/bin/sh\necho nope\n" + strings.Repeat("x", 64))
	badSum := sha256.Sum256(bad)
	req = httptest.NewRequest(http.MethodPut, "/v1/codex/binary", strings.NewReader(string(bad)))
	req.Header.Set("Authorization", "Bearer "+s.config.Token)
	req.Header.Set("X-AXV-Codex-SHA256", hex.EncodeToString(badSum[:]))
	w = httptest.NewRecorder()
	s.handler().ServeHTTP(w, req)
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "invalid_binary") {
		t.Fatalf("expected invalid_binary 400, got %d: %s", w.Code, w.Body.String())
	}

	// Valid ELF with matching SHA-256 installs atomically into ~/.local/bin/codex.
	req = httptest.NewRequest(http.MethodPut, "/v1/codex/binary", strings.NewReader(string(payload)))
	req.Header.Set("Authorization", "Bearer "+s.config.Token)
	req.Header.Set("X-AXV-Codex-SHA256", hexSum)
	w = httptest.NewRecorder()
	s.handler().ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("PUT /v1/codex/binary = %d: %s", w.Code, w.Body.String())
	}
	installedPath := filepath.Join(home, ".local", "bin", "codex")
	got, err := os.ReadFile(installedPath)
	if err != nil {
		t.Fatalf("read installed binary: %v", err)
	}
	if string(got) != string(payload) {
		t.Fatalf("installed binary contents mismatch")
	}
}

func TestGuestCodexRejectsInvalidBodies(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	s := testService(t, "codex")
	for _, tc := range []struct{ name, path, body string }{
		{"null session", "sessions", "null"},
		{"array session", "sessions", "[]"},
		{"scalar session", "sessions", "1"},
		{"trailing session", "sessions", "{} {}"},
		{"large session", "sessions", "{}" + strings.Repeat(" ", 16<<10)},
		{"unknown notification field", "notifications/resolve", `{"extra":1}`},
		{"trailing notification", "notifications/resolve", "{} {}"},
		{"large notification", "notifications/resolve", "{}" + strings.Repeat(" ", 16<<10)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := guestRequest(s, http.MethodPost, "/v1/codex/"+tc.path, tc.body)
			assertProblem(t, w, http.StatusBadRequest, "invalid_json")
		})
	}
	t.Run("unknown session field", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/v1/codex/sessions", strings.NewReader(`{"extra":true}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+s.config.Token)
		w := httptest.NewRecorder()
		s.handler().ServeHTTP(w, req)
		assertProblem(t, w, http.StatusBadRequest, "invalid_json")
	})

}

func TestGuestCodexForwardsRewrittenProjectPath(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	s := testService(t, "codex")
	if err := s.codex.Ensure(); err != nil {
		t.Fatal(err)
	}
	project := filepath.Join(s.config.ProjectRoot, "work")
	if err := os.Mkdir(project, 0700); err != nil {
		t.Fatal(err)
	}
	// Capture the rewritten body at the handoff without starting a Codex run.
	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/codex/sessions", func(w http.ResponseWriter, r *http.Request) {
		var payload map[string]string
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Fatal(err)
		}
		if payload["projectPath"] != project || payload["requestId"] != "example" {
			t.Fatalf("unexpected forwarded payload: %v", payload)
		}
		w.WriteHeader(http.StatusNoContent)
	})
	s.codex.SetMuxForTest(mux)
	w := guestRequest(s, http.MethodPost, "/v1/codex/sessions", `{"projectPath":"work","requestId":"example"}`)
	if w.Code != http.StatusNoContent {
		t.Fatalf("session handoff: %d %s", w.Code, w.Body)
	}
}
