// Package vmproxy implements a zero-credential host-side LLM API reverse proxy
// for isolated guest VMs. Real API keys and ChatGPT OAuth tokens remain on the
// host and are never written into VM disks, environment variables, or logs.
package vmproxy

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/platform/httpx"
	"github.com/cofy-x/axv/apps/server/internal/platform/netproxy"
)

const (
	// ProxyToken is the placeholder bearer credential used inside the guest VM in API-key mode.
	ProxyToken     = "axv-vm-proxy"
	DefaultBaseURL = "https://api.openai.com/v1"
)

// Config controls the host-side upstream LLM endpoint and credential injection.
type Config struct {
	Mode                  string
	APIKey                string
	BaseURL               string
	AuthFile              string
	ChatGPTBaseURL        string
	OAuthTokenURL         string
	ProxyURL              string
	Source                string
	AllowLoopbackUpstream bool
}

// Status reports non-sensitive proxy configuration for UI and diagnostics.
type Status struct {
	Enabled bool   `json:"enabled"`
	Mode    string `json:"mode,omitempty"`
	BaseURL string `json:"baseUrl,omitempty"`
	Source  string `json:"source"`
}

func resolveOutboundProxyURL() string {
	for _, key := range []string{"AXV_VM_CODEX_PROXY_URL", "CODEX_MY_PROXY_URL"} {
		if value := strings.TrimSpace(os.Getenv(key)); value != "" {
			return value
		}
	}
	return ""
}

// FromEnvironment resolves host API proxy settings without exposing secrets.
// Precedence: AXV_VM_CODEX_API_KEY > OPENAI_API_KEY > host ~/.codex/auth.json (ChatGPT OAuth).
func FromEnvironment() Config {
	proxyURL := resolveOutboundProxyURL()
	apiKey := strings.TrimSpace(os.Getenv("AXV_VM_CODEX_API_KEY"))
	source := "axv_env"
	if apiKey == "" {
		apiKey = strings.TrimSpace(os.Getenv("OPENAI_API_KEY"))
		source = "openai_env"
	}
	if apiKey != "" {
		baseURL := strings.TrimSpace(os.Getenv("AXV_VM_CODEX_BASE_URL"))
		if baseURL == "" {
			baseURL = strings.TrimSpace(os.Getenv("OPENAI_BASE_URL"))
		}
		if baseURL == "" {
			baseURL = DefaultBaseURL
		}
		return Config{
			Mode:     ModeAPIKey,
			APIKey:   apiKey,
			BaseURL:  baseURL,
			ProxyURL: proxyURL,
			Source:   source,
		}
	}

	if authFile := DiscoverHostAuthFile(); authFile != "" {
		if _, err := readOAuthFile(authFile); err == nil {
			chatGPTBase := strings.TrimSpace(os.Getenv("AXV_VM_CODEX_CHATGPT_BASE_URL"))
			if chatGPTBase == "" {
				chatGPTBase = DefaultChatGPTBaseURL
			}
			tokenURL := strings.TrimSpace(os.Getenv("AXV_VM_CODEX_OAUTH_TOKEN_URL"))
			if tokenURL == "" {
				tokenURL = DefaultOAuthTokenURL
			}
			return Config{
				Mode:           ModeOAuth,
				AuthFile:       authFile,
				ChatGPTBaseURL: chatGPTBase,
				OAuthTokenURL:  tokenURL,
				ProxyURL:       proxyURL,
				Source:         "host_oauth",
			}
		}
	}

	return Config{Source: "none"}
}

func (c Config) effectiveMode() string {
	if c.Mode != "" {
		return c.Mode
	}
	if strings.TrimSpace(c.APIKey) != "" {
		return ModeAPIKey
	}
	if strings.TrimSpace(c.AuthFile) != "" {
		return ModeOAuth
	}
	return ""
}

func (c Config) Enabled() bool {
	switch c.effectiveMode() {
	case ModeAPIKey:
		return strings.TrimSpace(c.APIKey) != ""
	case ModeOAuth:
		return strings.TrimSpace(c.AuthFile) != ""
	default:
		return false
	}
}

func (c Config) Status() Status {
	mode := c.effectiveMode()
	if !c.Enabled() {
		return Status{Enabled: false, Source: "none"}
	}
	base := strings.TrimSpace(c.BaseURL)
	if mode == ModeOAuth {
		base = strings.TrimSpace(c.ChatGPTBaseURL)
		if base == "" {
			base = DefaultChatGPTBaseURL
		}
	} else if base == "" {
		base = DefaultBaseURL
	}
	parsed, err := url.Parse(base)
	redacted := ""
	if err == nil && parsed.Scheme != "" && parsed.Host != "" {
		redacted = (&url.URL{Scheme: parsed.Scheme, Host: parsed.Host, Path: strings.TrimRight(parsed.Path, "/")}).String()
	}
	source := c.Source
	if source == "" {
		if mode == ModeOAuth {
			source = "host_oauth"
		} else {
			source = "environment"
		}
	}
	return Status{Enabled: true, Mode: mode, BaseURL: redacted, Source: source}
}

func validateUpstream(raw, fallback string, allowLoopback bool) (*url.URL, error) {
	if strings.TrimSpace(raw) == "" {
		raw = fallback
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Host == "" {
		return nil, fmt.Errorf("invalid VM Codex upstream base URL")
	}
	if parsed.User != nil {
		return nil, fmt.Errorf("VM Codex upstream base URL must not contain embedded credentials")
	}
	host := parsed.Hostname()
	ip := net.ParseIP(host)
	loopback := strings.EqualFold(host, "localhost") || (ip != nil && ip.IsLoopback())
	if parsed.Scheme != "https" && !(allowLoopback && parsed.Scheme == "http" && loopback) {
		return nil, fmt.Errorf("VM Codex upstream base URL must use https")
	}
	if !allowLoopback && (loopback || (ip != nil && (ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast()))) {
		return nil, fmt.Errorf("VM Codex upstream base URL must target a public endpoint")
	}
	return parsed, nil
}

func buildTransport(proxyRaw string) (*http.Transport, error) {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = netproxy.ProxyFunc("")
	if strings.TrimSpace(proxyRaw) != "" {
		parsed, err := url.Parse(strings.TrimSpace(proxyRaw))
		if err != nil || parsed.Host == "" {
			return nil, fmt.Errorf("invalid VM Codex outbound proxy URL")
		}
		transport.Proxy = http.ProxyURL(parsed)
	}
	return transport, nil
}

func writeProxyJSON(w http.ResponseWriter, status int, value any) {
	httpx.WriteJSON(w, status, value)
}

func writeProxyError(w http.ResponseWriter, status int, message string) {
	writeProxyJSON(w, status, map[string]any{"error": map[string]string{"message": message}})
}

// NewHandler creates an HTTP handler that verifies the guest placeholder token,
// strips guest auth/cookies, injects host credentials (API key or OAuth),
// and streams HTTP/SSE and WebSocket responses.
func NewHandler(cfg Config) (http.Handler, error) {
	if !cfg.Enabled() {
		return nil, errors.New("VM Codex API proxy is not configured")
	}
	transport, err := buildTransport(cfg.ProxyURL)
	if err != nil {
		return nil, err
	}
	mode := cfg.effectiveMode()
	if mode == ModeOAuth {
		return newOAuthHandler(cfg, transport)
	}
	return newAPIKeyHandler(cfg, transport)
}

func newAPIKeyHandler(cfg Config, transport *http.Transport) (http.Handler, error) {
	upstream, err := validateUpstream(cfg.BaseURL, DefaultBaseURL, cfg.AllowLoopbackUpstream)
	if err != nil {
		return nil, err
	}
	basePath := strings.TrimRight(upstream.Path, "/")
	proxy := &httputil.ReverseProxy{
		Transport:     transport,
		FlushInterval: -1,
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.Out.URL.Scheme = upstream.Scheme
			pr.Out.URL.Host = upstream.Host
			pr.Out.Host = upstream.Host
			inPath := pr.In.URL.Path
			if basePath != "" && strings.HasPrefix(inPath, "/v1/") && strings.HasSuffix(basePath, "/v1") {
				inPath = strings.TrimPrefix(inPath, "/v1")
			}
			pr.Out.URL.Path = basePath + inPath
			pr.Out.URL.RawPath = ""
			pr.Out.Header.Del("Cookie")
			pr.Out.Header.Del("X-Forwarded-For")
			pr.Out.Header.Set("Authorization", "Bearer "+cfg.APIKey)
		},
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) {
			writeProxyError(w, http.StatusBadGateway, "Host API proxy could not reach the configured model upstream.")
		},
	}
	expectedAuth := []byte("Bearer " + ProxyToken)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if r.URL.Path == "/healthz" && r.Method == http.MethodGet {
			writeProxyJSON(w, http.StatusOK, HealthInfo{OK: true, Mode: ModeAPIKey})
			return
		}
		if subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), expectedAuth) != 1 {
			writeProxyError(w, http.StatusForbidden, "Guest API proxy authentication failed.")
			return
		}
		proxy.ServeHTTP(w, r)
	}), nil
}

type oauthCredsCtxKey struct{}

func isAccountsCheckPath(path string) bool {
	return path == "/backend-api/wham/accounts/check" || path == "/backend-api/codex/accounts/check"
}

func extractPlanTypeForAccount(raw []byte, accountID, fallback string) string {
	var parsed struct {
		Accounts []struct {
			ID       string `json:"id"`
			PlanType string `json:"plan_type"`
		} `json:"accounts"`
	}
	if json.Unmarshal(raw, &parsed) == nil {
		for _, acct := range parsed.Accounts {
			if (acct.ID == accountID || accountID == "") && strings.TrimSpace(acct.PlanType) != "" {
				return strings.TrimSpace(acct.PlanType)
			}
		}
		if len(parsed.Accounts) > 0 && strings.TrimSpace(parsed.Accounts[0].PlanType) != "" {
			return strings.TrimSpace(parsed.Accounts[0].PlanType)
		}
	}
	if strings.TrimSpace(fallback) != "" {
		return strings.TrimSpace(fallback)
	}
	return "plus"
}

// handleSanitizedAccountsCheck queries upstream workspace routing with real
// host credentials (preserving token validation, 401 refresh, and plan_type),
// then returns a zero-secret synthetic account record matching OAuthProxyAccountID
// so guest Codex passes workspace routing discovery without ever receiving real
// host account IDs, user IDs, emails, or workspace names.
func handleSanitizedAccountsCheck(w http.ResponseWriter, r *http.Request, upstream *url.URL, basePath string, store *oauthStore, client *http.Client) {
	doCheck := func(creds OAuthCredentials) (int, []byte, error) {
		inPath := r.URL.Path
		if basePath != "" && strings.HasPrefix(inPath, basePath+"/") {
			inPath = strings.TrimPrefix(inPath, basePath)
		}
		target := *upstream
		target.Path = basePath + inPath
		target.RawQuery = r.URL.RawQuery
		req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, target.String(), nil)
		if err != nil {
			return 0, nil, err
		}
		req.Header.Set("Authorization", "Bearer "+creds.AccessToken)
		if creds.AccountID != "" {
			req.Header.Set("ChatGPT-Account-Id", creds.AccountID)
		}
		req.Header.Set("Accept", "application/json")
		req.Header.Set("Accept-Encoding", "identity")
		if ua := r.Header.Get("User-Agent"); ua != "" {
			req.Header.Set("User-Agent", ua)
		}
		resp, err := client.Do(req)
		if err != nil {
			return 0, nil, err
		}
		defer resp.Body.Close()
		body, err := io.ReadAll(io.LimitReader(resp.Body, 512<<10))
		if err != nil {
			return resp.StatusCode, nil, err
		}
		return resp.StatusCode, body, nil
	}

	creds, err := store.Credentials(r.Context(), false)
	if err != nil {
		writeProxyError(w, http.StatusBadGateway, "Host Codex OAuth credentials are unavailable or expired. Sign in again on the host.")
		return
	}
	status, raw, err := doCheck(creds)
	if err == nil && status == http.StatusUnauthorized {
		if refreshed, rerr := store.Credentials(r.Context(), true); rerr == nil {
			creds = refreshed
			status, raw, err = doCheck(creds)
		}
	}
	if err != nil {
		writeProxyError(w, http.StatusBadGateway, "Host OAuth proxy could not reach ChatGPT backend upstream.")
		return
	}
	if status < 200 || status >= 300 {
		msg := fmt.Sprintf("Upstream workspace routing check returned HTTP %d.", status)
		if status == http.StatusUnauthorized {
			msg = "Host Codex OAuth credentials are unavailable or expired. Sign in again on the host."
		}
		writeProxyJSON(w, status, map[string]any{"error": map[string]string{"message": msg}})
		return
	}

	plan := extractPlanTypeForAccount(raw, creds.AccountID, store.PlanType())
	writeProxyJSON(w, http.StatusOK, map[string]any{
		"accounts": []map[string]any{
			{
				"id":                             OAuthProxyAccountID,
				"account_user_role":              "account-owner",
				"structure":                      "personal",
				"plan_type":                      plan,
				"is_zdr":                         false,
				"is_openai_internal":             false,
				"can_access_with_session":        true,
				"enable_account_switching":       false,
				"is_deactivated":                 false,
				"is_fedramp_compliant_workspace": false,
				"workspace_backend_origin":       "NO_CONSTRAINT",
				"account_routing_override":       "NO_CONSTRAINT",
			},
		},
		"default_account_id": OAuthProxyAccountID,
		"account_ordering":   []string{OAuthProxyAccountID},
	})
}

func newOAuthHandler(cfg Config, transport *http.Transport) (http.Handler, error) {
	upstream, err := validateUpstream(cfg.ChatGPTBaseURL, DefaultChatGPTBaseURL, cfg.AllowLoopbackUpstream)
	if err != nil {
		return nil, err
	}
	tokenURL, err := validateUpstream(cfg.OAuthTokenURL, DefaultOAuthTokenURL, cfg.AllowLoopbackUpstream)
	if err != nil {
		return nil, err
	}
	if _, err := readOAuthFile(cfg.AuthFile); err != nil {
		return nil, fmt.Errorf("read host Codex OAuth credentials: %w", err)
	}
	store := newOAuthStore(cfg.AuthFile, tokenURL.String(), &http.Client{
		Transport: transport,
		Timeout:   20 * time.Second,
	})
	accountsClient := &http.Client{
		Transport: transport,
		Timeout:   15 * time.Second,
	}
	basePath := strings.TrimRight(upstream.Path, "/")
	proxy := &httputil.ReverseProxy{
		Transport:     transport,
		FlushInterval: -1,
		Rewrite: func(pr *httputil.ProxyRequest) {
			creds, _ := pr.In.Context().Value(oauthCredsCtxKey{}).(OAuthCredentials)
			pr.Out.URL.Scheme = upstream.Scheme
			pr.Out.URL.Host = upstream.Host
			pr.Out.Host = upstream.Host
			inPath := pr.In.URL.Path
			if basePath != "" && strings.HasPrefix(inPath, basePath+"/") {
				inPath = strings.TrimPrefix(inPath, basePath)
			} else if basePath != "" && inPath == basePath {
				inPath = ""
			}
			pr.Out.URL.Path = basePath + inPath
			pr.Out.URL.RawPath = ""
			pr.Out.Header.Del("Cookie")
			pr.Out.Header.Del("X-Forwarded-For")
			pr.Out.Header.Del("ChatGPT-Account-Id")
			pr.Out.Header.Set("Authorization", "Bearer "+creds.AccessToken)
			if creds.AccountID != "" {
				pr.Out.Header.Set("ChatGPT-Account-Id", creds.AccountID)
			}
		},
		ModifyResponse: func(resp *http.Response) error {
			if resp.StatusCode == http.StatusUnauthorized {
				go func() {
					refreshCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
					defer cancel()
					_, _ = store.Credentials(refreshCtx, true)
				}()
			}
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) {
			writeProxyError(w, http.StatusBadGateway, "Host OAuth proxy could not reach ChatGPT backend upstream.")
		},
	}
	expectedOAuth := []byte("Bearer " + OAuthProxyToken)
	expectedLegacy := []byte("Bearer " + ProxyToken)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if r.URL.Path == "/healthz" && r.Method == http.MethodGet {
			writeProxyJSON(w, http.StatusOK, HealthInfo{OK: true, Mode: ModeOAuth, PlanType: store.PlanType()})
			return
		}
		authHeader := []byte(r.Header.Get("Authorization"))
		if subtle.ConstantTimeCompare(authHeader, expectedOAuth) != 1 &&
			subtle.ConstantTimeCompare(authHeader, expectedLegacy) != 1 {
			writeProxyError(w, http.StatusForbidden, "Guest OAuth proxy authentication failed.")
			return
		}
		if r.Method == http.MethodGet && isAccountsCheckPath(r.URL.Path) {
			handleSanitizedAccountsCheck(w, r, upstream, basePath, store, accountsClient)
			return
		}
		creds, err := store.Credentials(r.Context(), false)
		if err != nil {
			writeProxyError(w, http.StatusBadGateway, "Host Codex OAuth credentials are unavailable or expired. Sign in again on the host.")
			return
		}
		ctx := context.WithValue(r.Context(), oauthCredsCtxKey{}, creds)
		proxy.ServeHTTP(w, r.WithContext(ctx))
	}), nil
}

// ServeUnix listens on a private Unix socket (mode 0600) until ctx is cancelled.
func ServeUnix(ctx context.Context, socketPath string, handler http.Handler) (func(), error) {
	_ = os.Remove(socketPath)
	listener, err := net.Listen("unix", socketPath)
	if err != nil {
		return nil, err
	}
	if err := os.Chmod(socketPath, 0600); err != nil {
		_ = listener.Close()
		_ = os.Remove(socketPath)
		return nil, err
	}
	server := &http.Server{
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	go func() {
		_ = server.Serve(listener)
	}()
	stop := func() {
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = server.Shutdown(shutdownCtx)
		_ = listener.Close()
		_ = os.Remove(socketPath)
	}
	go func() {
		<-ctx.Done()
		stop()
	}()
	return stop, nil
}
