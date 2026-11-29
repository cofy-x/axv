package vmproxy

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func testJWT(t *testing.T, claims map[string]any) string {
	t.Helper()
	tok, err := encodeUnsignedJWT(claims)
	if err != nil {
		t.Fatalf("encodeUnsignedJWT: %v", err)
	}
	return tok
}

func TestNewHandlerInjectsHostKeyAndRejectsInvalidGuestToken(t *testing.T) {
	var gotAuth, gotPath, gotCookie string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		gotPath = r.URL.Path
		gotCookie = r.Header.Get("Cookie")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer upstream.Close()

	handler, err := NewHandler(Config{
		APIKey:                "sk-real-host-secret",
		BaseURL:               upstream.URL + "/v1",
		AllowLoopbackUpstream: true,
	})
	if err != nil {
		t.Fatalf("NewHandler: %v", err)
	}

	// Health check succeeds without auth and reports mode JSON
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 on /healthz, got %d", rec.Code)
	}
	var health HealthInfo
	if err := json.Unmarshal(rec.Body.Bytes(), &health); err != nil {
		t.Fatalf("decode /healthz: %v", err)
	}
	if !health.OK || health.Mode != ModeAPIKey {
		t.Fatalf("unexpected /healthz: %+v", health)
	}

	// Wrong guest token is rejected
	rec = httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/v1/responses", strings.NewReader(`{}`))
	req.Header.Set("Authorization", "Bearer wrong")
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for invalid guest token, got %d", rec.Code)
	}

	// Valid guest placeholder token gets replaced with real host API key and strips cookies
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/v1/responses", strings.NewReader(`{"model":"gpt-5"}`))
	req.Header.Set("Authorization", "Bearer "+ProxyToken)
	req.Header.Set("Cookie", "session=should-be-stripped")
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d (%s)", rec.Code, rec.Body.String())
	}
	if gotAuth != "Bearer sk-real-host-secret" {
		t.Fatalf("expected injected host key, got %q", gotAuth)
	}
	if gotPath != "/v1/responses" {
		t.Fatalf("expected /v1/responses, got %q", gotPath)
	}
	if gotCookie != "" {
		t.Fatalf("expected cookie stripped, got %q", gotCookie)
	}
	body, _ := io.ReadAll(rec.Result().Body)
	if !strings.Contains(string(body), `"ok":true`) {
		t.Fatalf("unexpected body: %s", body)
	}
}

func TestOAuthHandlerInjectsHostTokenRefreshesAndProxiesWebSockets(t *testing.T) {
	dir := t.TempDir()
	authPath := filepath.Join(dir, "auth.json")

	expiredAccess := testJWT(t, map[string]any{"exp": time.Now().Add(-5 * time.Minute).Unix()})
	freshAccess := testJWT(t, map[string]any{"exp": time.Now().Add(2 * time.Hour).Unix()})
	idToken := testJWT(t, map[string]any{
		"exp": time.Now().Add(2 * time.Hour).Unix(),
		"https://api.openai.com/auth": map[string]any{
			"chatgpt_plan_type":  "pro",
			"chatgpt_account_id": "acct-real-host-123",
		},
	})
	initial := map[string]any{
		"auth_mode":      "chatgpt",
		"OPENAI_API_KEY": nil,
		"tokens": map[string]any{
			"id_token":      idToken,
			"access_token":  expiredAccess,
			"refresh_token": "rt-real-host-refresh",
			"account_id":    "acct-real-host-123",
		},
		"last_refresh": "2026-11-28T00:00:00Z",
	}
	raw, _ := json.Marshal(initial)
	if err := os.WriteFile(authPath, raw, 0600); err != nil {
		t.Fatal(err)
	}

	var refreshCalls atomic.Int32
	var gotAuth, gotAccount, gotPath string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/oauth/token" {
			refreshCalls.Add(1)
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]string{
				"access_token":  freshAccess,
				"refresh_token": "rt-rotated-refresh",
			})
			return
		}
		gotAuth = r.Header.Get("Authorization")
		gotAccount = r.Header.Get("ChatGPT-Account-Id")
		gotPath = r.URL.Path
		if r.URL.Path == "/backend-api/wham/accounts/check" {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"accounts": []map[string]any{
					{
						"id":              "acct-real-host-123",
						"account_user_id": "user-real-host-secret",
						"email":           "owner@example.com",
						"plan_type":       "pro",
					},
				},
				"default_account_id": "acct-real-host-123",
			})
			return
		}
		if strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
			conn, err := websocket.Accept(w, r, nil)
			if err != nil {
				return
			}
			defer conn.Close(websocket.StatusNormalClosure, "done")
			_, msg, err := conn.Read(r.Context())
			if err == nil {
				_ = conn.Write(r.Context(), websocket.MessageText, append([]byte("echo:"), msg...))
			}
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"models":["gpt-5"]}`))
	}))
	defer upstream.Close()

	handler, err := NewHandler(Config{
		Mode:                  ModeOAuth,
		AuthFile:              authPath,
		ChatGPTBaseURL:        upstream.URL + "/backend-api",
		OAuthTokenURL:         upstream.URL + "/oauth/token",
		AllowLoopbackUpstream: true,
	})
	if err != nil {
		t.Fatalf("NewHandler(oauth): %v", err)
	}

	// /healthz exposes mode and planType without leaking any secret
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 on /healthz, got %d", rec.Code)
	}
	if strings.Contains(rec.Body.String(), "acct-real-host-123") || strings.Contains(rec.Body.String(), "rt-real-host") {
		t.Fatalf("/healthz leaked sensitive data: %s", rec.Body.String())
	}
	var health HealthInfo
	if err := json.Unmarshal(rec.Body.Bytes(), &health); err != nil {
		t.Fatal(err)
	}
	if !health.OK || health.Mode != ModeOAuth || health.PlanType != "pro" {
		t.Fatalf("unexpected /healthz: %+v", health)
	}

	// Invalid guest token rejected
	rec = httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/backend-api/codex/models", nil)
	req.Header.Set("Authorization", "Bearer bogus")
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for invalid guest token, got %d", rec.Code)
	}

	// Valid guest placeholder token triggers host refresh of expired token and injects real headers
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/backend-api/codex/models", nil)
	req.Header.Set("Authorization", "Bearer "+OAuthProxyToken)
	req.Header.Set("ChatGPT-Account-Id", OAuthProxyAccountID)
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	if refreshCalls.Load() != 1 {
		t.Fatalf("expected 1 OAuth refresh call, got %d", refreshCalls.Load())
	}
	if gotAuth != "Bearer "+freshAccess {
		t.Fatalf("expected refreshed access token, got %q", gotAuth)
	}
	if gotAccount != "acct-real-host-123" {
		t.Fatalf("expected real account ID, got %q", gotAccount)
	}
	if gotPath != "/backend-api/codex/models" {
		t.Fatalf("expected deduplicated path /backend-api/codex/models, got %q", gotPath)
	}

	// Verify persisted rotated tokens
	persisted, err := readOAuthFile(authPath)
	if err != nil {
		t.Fatalf("readOAuthFile after refresh: %v", err)
	}
	if persisted.AccessToken != freshAccess || persisted.RefreshToken != "rt-rotated-refresh" {
		t.Fatalf("expected persisted rotated tokens, got %+v", persisted)
	}

	// Verify /backend-api/wham/accounts/check sanitizes real account IDs & user PII
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/backend-api/wham/accounts/check", nil)
	req.Header.Set("Authorization", "Bearer "+OAuthProxyToken)
	req.Header.Set("ChatGPT-Account-Id", OAuthProxyAccountID)
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 on accounts/check, got %d: %s", rec.Code, rec.Body.String())
	}
	acctBody := rec.Body.String()
	for _, secret := range []string{"acct-real-host-123", "user-real-host-secret", "owner@example.com"} {
		if strings.Contains(acctBody, secret) {
			t.Fatalf("accounts/check leaked host identity %q: %s", secret, acctBody)
		}
	}
	if !strings.Contains(acctBody, OAuthProxyAccountID) || !strings.Contains(acctBody, "NO_CONSTRAINT") {
		t.Fatalf("expected anonymized proxy account in accounts/check response: %s", acctBody)
	}

	// Verify WebSocket upgrade works end-to-end through the OAuth proxy
	proxyServer := httptest.NewServer(handler)
	defer proxyServer.Close()
	wsURL := "ws" + strings.TrimPrefix(proxyServer.URL, "http") + "/backend-api/codex/responses"
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{
		HTTPHeader: http.Header{
			"Authorization":      []string{"Bearer " + OAuthProxyToken},
			"ChatGPT-Account-Id": []string{OAuthProxyAccountID},
		},
	})
	if err != nil {
		t.Fatalf("websocket.Dial via proxy: %v", err)
	}
	defer conn.Close(websocket.StatusNormalClosure, "")
	if err := conn.Write(ctx, websocket.MessageText, []byte("ping")); err != nil {
		t.Fatalf("ws write: %v", err)
	}
	_, reply, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("ws read: %v", err)
	}
	if string(reply) != "echo:ping" {
		t.Fatalf("unexpected ws reply: %q", reply)
	}
}

func TestFromEnvironmentPrecedence(t *testing.T) {
	dir := t.TempDir()
	authPath := filepath.Join(dir, "auth.json")
	if err := os.WriteFile(authPath, []byte(`{"auth_mode":"chatgpt","tokens":{"access_token":"tok","refresh_token":"ref"}}`), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("AXV_VM_CODEX_API_KEY", "")
	t.Setenv("OPENAI_API_KEY", "")
	t.Setenv("AXV_VM_CODEX_AUTH_FILE", authPath)

	cfg := FromEnvironment()
	if !cfg.Enabled() || cfg.Mode != ModeOAuth || cfg.Source != "host_oauth" {
		t.Fatalf("expected host_oauth when no API key set, got %+v", cfg)
	}

	t.Setenv("OPENAI_API_KEY", "sk-openai")
	cfg = FromEnvironment()
	if !cfg.Enabled() || cfg.Mode != ModeAPIKey || cfg.Source != "openai_env" {
		t.Fatalf("expected openai_env precedence over host_oauth, got %+v", cfg)
	}

	t.Setenv("AXV_VM_CODEX_API_KEY", "sk-axv")
	cfg = FromEnvironment()
	if !cfg.Enabled() || cfg.Mode != ModeAPIKey || cfg.Source != "axv_env" {
		t.Fatalf("expected axv_env highest precedence, got %+v", cfg)
	}
}

func TestSyntheticAuthJSONContainsNoSecrets(t *testing.T) {
	data, err := SyntheticAuthJSON("team")
	if err != nil {
		t.Fatal(err)
	}
	text := string(data)
	if !strings.Contains(text, OAuthProxyToken) || !strings.Contains(text, OAuthProxyAccountID) {
		t.Fatalf("expected placeholder token and account id in synthetic auth: %s", text)
	}
	if got := jwtPlanType(func() string {
		var parsed authFilePayload
		_ = json.Unmarshal(data, &parsed)
		return parsed.Tokens.IDToken
	}()); got != "team" {
		t.Fatalf("expected synthetic id_token planType=team, got %q", got)
	}
}

func TestValidateUpstreamRejectsUnsafeURLs(t *testing.T) {
	for _, raw := range []string{
		"http://api.openai.com/v1",
		"https://user:pass@api.openai.com/v1",
		"https://127.0.0.1:8080/v1",
		"https://169.254.169.254/latest",
	} {
		if _, err := NewHandler(Config{APIKey: "sk-test", BaseURL: raw}); err == nil {
			t.Fatalf("expected error for unsafe upstream %q", raw)
		}
	}
}

func TestStatusRedactsKey(t *testing.T) {
	cfg := Config{APIKey: "sk-super-secret-value", BaseURL: "https://api.openai.com/v1?key=secret", Source: "axv_env"}
	status := cfg.Status()
	if !status.Enabled || status.Mode != ModeAPIKey || status.BaseURL != "https://api.openai.com/v1" || status.Source != "axv_env" {
		t.Fatalf("unexpected status: %+v", status)
	}
}
