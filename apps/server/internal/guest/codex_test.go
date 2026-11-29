package guest

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/cofy-x/axv/apps/server/internal/codex/vmproxy"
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
	defer s.codex.close()
	w := guestRequest(s, http.MethodGet, "/v1/codex/info", "")
	if w.Code != http.StatusOK {
		t.Fatalf("GET /v1/codex/info = %d: %s", w.Code, w.Body.String())
	}
	var info guestCodexInfo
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

func TestGuestCodexProxyBridgeDetectsHostProxy(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("OPENAI_API_KEY", "")
	t.Setenv("CODEX_HOME", filepath.Join(home, ".codex"))

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer sk-real-host-secret" {
			http.Error(w, "wrong auth", http.StatusUnauthorized)
			return
		}
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer upstream.Close()

	// Start host-side zero-credential proxy on a short Unix socket.
	sockDir, err := os.MkdirTemp("/tmp", "axv-vmproxy-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(sockDir) })
	sockPath := filepath.Join(sockDir, "proxy.sock")
	handler, err := vmproxy.NewHandler(vmproxy.Config{
		APIKey:                "sk-real-host-secret",
		BaseURL:               upstream.URL,
		AllowLoopbackUpstream: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	stop, err := vmproxy.ServeUnix(ctx, sockPath, handler)
	if err != nil {
		t.Fatal(err)
	}
	defer stop()
	t.Setenv("AXV_GUEST_CODEX_PROXY_SOCKET", sockPath)

	s := testService(t, "exec", "terminals", "codex")
	defer s.codex.close()
	w := guestRequest(s, http.MethodGet, "/v1/codex/info", "")
	if w.Code != http.StatusOK {
		t.Fatalf("GET /v1/codex/info = %d: %s", w.Code, w.Body.String())
	}
	var info guestCodexInfo
	if err := json.Unmarshal(w.Body.Bytes(), &info); err != nil {
		t.Fatal(err)
	}
	if !info.HostProxyAvailable || info.AuthMode != "proxy" || info.HostProxyMode != vmproxy.ModeAPIKey {
		t.Fatalf("expected hostProxyAvailable=true, authMode=proxy, hostProxyMode=api_key, got %+v", info)
	}
}

func TestGuestCodexOAuthProxyBridgeMaterializesZeroSecretHome(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("OPENAI_API_KEY", "")
	t.Setenv("CODEX_HOME", filepath.Join(home, ".codex"))

	hostAuthDir := t.TempDir()
	hostAuthFile := filepath.Join(hostAuthDir, "auth.json")
	if err := os.WriteFile(hostAuthFile, []byte(`{"auth_mode":"chatgpt","tokens":{"access_token":"real-host-oauth-secret","refresh_token":"real-refresh-secret","account_id":"real-account-id"}}`), 0600); err != nil {
		t.Fatal(err)
	}

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer real-host-oauth-secret" {
			http.Error(w, "wrong auth", http.StatusUnauthorized)
			return
		}
		if r.Header.Get("ChatGPT-Account-Id") != "real-account-id" {
			http.Error(w, "wrong account", http.StatusUnauthorized)
			return
		}
		_, _ = w.Write([]byte(`{"models":[]}`))
	}))
	defer upstream.Close()

	sockDir, err := os.MkdirTemp("/tmp", "axv-vmproxy-oauth-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(sockDir) })
	sockPath := filepath.Join(sockDir, "proxy.sock")
	handler, err := vmproxy.NewHandler(vmproxy.Config{
		Mode:                  vmproxy.ModeOAuth,
		AuthFile:              hostAuthFile,
		ChatGPTBaseURL:        upstream.URL + "/backend-api",
		OAuthTokenURL:         upstream.URL + "/oauth/token",
		AllowLoopbackUpstream: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	stop, err := vmproxy.ServeUnix(ctx, sockPath, handler)
	if err != nil {
		t.Fatal(err)
	}
	defer stop()
	t.Setenv("AXV_GUEST_CODEX_PROXY_SOCKET", sockPath)

	s := testService(t, "exec", "terminals", "codex")
	defer s.codex.close()
	w := guestRequest(s, http.MethodGet, "/v1/codex/info", "")
	if w.Code != http.StatusOK {
		t.Fatalf("GET /v1/codex/info = %d: %s", w.Code, w.Body.String())
	}
	var info guestCodexInfo
	if err := json.Unmarshal(w.Body.Bytes(), &info); err != nil {
		t.Fatal(err)
	}
	if !info.HostProxyAvailable || info.AuthMode != "proxy" || info.HostProxyMode != vmproxy.ModeOAuth {
		t.Fatalf("expected oauth proxy mode, got %+v", info)
	}

	profileHome := filepath.Join(home, ".local", "share", "axv", "codex")
	settings := s.codex.proxy.sessionSettings(ctx, profileHome)
	if settings.historyHome == "" || len(settings.config) != 2 || len(settings.env) != 2 {
		t.Fatalf("unexpected oauth proxy sessionSettings: %+v", settings)
	}
	var baseURL, caCertPath string
	for _, entry := range settings.env {
		if strings.HasPrefix(entry, "OPENAI_BASE_URL=") {
			baseURL = strings.TrimPrefix(entry, "OPENAI_BASE_URL=")
		}
		if strings.HasPrefix(entry, "CODEX_CA_CERTIFICATE=") {
			caCertPath = strings.TrimPrefix(entry, "CODEX_CA_CERTIFICATE=")
		}
	}
	if !strings.HasPrefix(baseURL, "https://127.0.0.1:") {
		t.Fatalf("expected HTTPS loopback OPENAI_BASE_URL for workspace routing, got %q", baseURL)
	}
	if caCertPath == "" {
		t.Fatalf("expected CODEX_CA_CERTIFICATE env var in %+v", settings.env)
	}
	caPEM, err := os.ReadFile(caCertPath)
	if err != nil {
		t.Fatalf("read proxy CA bundle: %v", err)
	}
	roots := x509.NewCertPool()
	if !roots.AppendCertsFromPEM(caPEM) {
		t.Fatalf("failed to parse proxy CA PEM")
	}
	tlsClient := &http.Client{Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: roots}}}
	probeReq, err := http.NewRequestWithContext(ctx, http.MethodGet, baseURL+"/models", nil)
	if err != nil {
		t.Fatal(err)
	}
	probeReq.Header.Set("Authorization", "Bearer "+vmproxy.OAuthProxyToken)
	probeResp, err := tlsClient.Do(probeReq)
	if err != nil {
		t.Fatalf("HTTPS request through guest loopback bridge failed: %v", err)
	}
	_ = probeResp.Body.Close()
	if probeResp.StatusCode != http.StatusOK {
		t.Fatalf("HTTPS bridge returned %d, want 200", probeResp.StatusCode)
	}

	raw, err := os.ReadFile(filepath.Join(settings.historyHome, "auth.json"))
	if err != nil {
		t.Fatalf("read synthetic guest auth.json: %v", err)
	}
	text := string(raw)
	if strings.Contains(text, "real-host-oauth-secret") || strings.Contains(text, "real-refresh-secret") || strings.Contains(text, "real-account-id") {
		t.Fatalf("real host secret leaked into guest auth.json: %s", text)
	}
	if !strings.Contains(text, vmproxy.OAuthProxyToken) {
		t.Fatalf("expected placeholder proxy token in guest auth.json: %s", text)
	}
}

func TestGuestCodexCreateSessionConfinesProjectPath(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	s := testService(t, "exec", "terminals", "codex")
	defer s.codex.close()

	w := guestRequest(s, http.MethodPost, "/v1/codex/sessions", `{"projectPath":"../../etc"}`)
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "invalid_directory") {
		t.Fatalf("expected invalid_directory 400 for path traversal, got %d: %s", w.Code, w.Body.String())
	}
}

func TestGuestCodexBinaryPushVerifiesELFAndDigest(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	s := testService(t, "exec", "terminals", "codex")
	defer s.codex.close()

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
