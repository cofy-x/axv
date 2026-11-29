package vmproxy

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	// ModeAPIKey injects a host OpenAI API key against an OpenAI-compatible base URL.
	ModeAPIKey = "api_key"
	// ModeOAuth injects host ChatGPT OAuth credentials against the ChatGPT backend API.
	ModeOAuth = "oauth"

	// DefaultChatGPTBaseURL is the official ChatGPT backend API base used by Codex OAuth.
	DefaultChatGPTBaseURL = "https://chatgpt.com/backend-api"
	// DefaultOAuthTokenURL is the official OpenAI OAuth token refresh endpoint.
	DefaultOAuthTokenURL = "https://auth.openai.com/oauth/token"
	// DefaultOAuthClientID is the official Codex CLI OAuth client identifier.
	DefaultOAuthClientID = "app_EMoamEEZ73f0CkXaXp7hrann"

	// OAuthProxyToken is the deterministic, non-secret placeholder JWT used inside
	// guest VMs so Codex never receives real OAuth tokens or attempts in-VM refresh.
	// Header: {"alg":"none","typ":"JWT"}, Payload: {"sub":"axv-vm-proxy","exp":4102444800}
	OAuthProxyToken = "eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJzdWIiOiJheHYtdm0tcHJveHkiLCJleHAiOjQxMDI0NDQ4MDB9.axv"
	// OAuthProxyAccountID is the non-secret placeholder ChatGPT account identifier.
	OAuthProxyAccountID = "axv-vm-proxy-account"
	// OAuthProxyRefreshToken is the non-secret placeholder refresh token written into guest auth.json.
	OAuthProxyRefreshToken = "axv-vm-proxy-refresh"
)

// HealthInfo is the non-sensitive JSON status returned by GET /healthz.
type HealthInfo struct {
	OK       bool   `json:"ok"`
	Mode     string `json:"mode"`
	PlanType string `json:"planType,omitempty"`
}

// OAuthCredentials holds active host-side OAuth headers for one upstream request.
type OAuthCredentials struct {
	AccessToken  string
	RefreshToken string
	AccountID    string
	PlanType     string
	ExpiresAt    time.Time
}

type authFilePayload struct {
	AuthMode     string  `json:"auth_mode,omitempty"`
	OpenAIAPIKey *string `json:"OPENAI_API_KEY,omitempty"`
	Tokens       *struct {
		IDToken      string `json:"id_token,omitempty"`
		AccessToken  string `json:"access_token,omitempty"`
		RefreshToken string `json:"refresh_token,omitempty"`
		AccountID    string `json:"account_id,omitempty"`
	} `json:"tokens,omitempty"`
	LastRefresh string `json:"last_refresh,omitempty"`
}

func encodeUnsignedJWT(claims map[string]any) (string, error) {
	headerBytes, err := json.Marshal(map[string]string{"alg": "none", "typ": "JWT"})
	if err != nil {
		return "", err
	}
	payloadBytes, err := json.Marshal(claims)
	if err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(headerBytes) + "." +
		base64.RawURLEncoding.EncodeToString(payloadBytes) + ".axv", nil
}

// SyntheticAuthJSON builds a zero-secret ChatGPT auth.json for an isolated guest
// CODEX_HOME. Real OAuth tokens, refresh tokens and user/account IDs never enter the VM.
func SyntheticAuthJSON(planType string) ([]byte, error) {
	plan := strings.TrimSpace(planType)
	if plan == "" {
		plan = "plus"
	}
	idToken, err := encodeUnsignedJWT(map[string]any{
		"exp": int64(4102444800),
		"https://api.openai.com/auth": map[string]any{
			"chatgpt_plan_type":  plan,
			"chatgpt_account_id": OAuthProxyAccountID,
		},
	})
	if err != nil {
		return nil, err
	}
	payload := map[string]any{
		"auth_mode":      "chatgpt",
		"OPENAI_API_KEY": nil,
		"tokens": map[string]any{
			"id_token":      idToken,
			"access_token":  OAuthProxyToken,
			"refresh_token": OAuthProxyRefreshToken,
			"account_id":    OAuthProxyAccountID,
		},
		"last_refresh": time.Now().UTC().Format(time.RFC3339),
	}
	data, err := json.MarshalIndent(payload, "", "  ")
	if err != nil {
		return nil, err
	}
	return append(data, '\n'), nil
}

func parseJWTClaims(token string) map[string]any {
	parts := strings.Split(strings.TrimSpace(token), ".")
	if len(parts) < 2 {
		return nil
	}
	decoded, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return nil
	}
	var claims map[string]any
	if err := json.Unmarshal(decoded, &claims); err != nil {
		return nil
	}
	return claims
}

func jwtExpiry(token string) time.Time {
	claims := parseJWTClaims(token)
	if claims == nil {
		return time.Time{}
	}
	if exp, ok := claims["exp"].(float64); ok && exp > 0 {
		return time.Unix(int64(exp), 0).UTC()
	}
	return time.Time{}
}

func jwtPlanType(tokens ...string) string {
	for _, token := range tokens {
		claims := parseJWTClaims(token)
		if claims == nil {
			continue
		}
		if authClaim, ok := claims["https://api.openai.com/auth"].(map[string]any); ok {
			if plan, ok := authClaim["chatgpt_plan_type"].(string); ok && strings.TrimSpace(plan) != "" {
				return strings.TrimSpace(plan)
			}
		}
	}
	return "plus"
}

func jwtAccountID(tokens ...string) string {
	for _, token := range tokens {
		claims := parseJWTClaims(token)
		if claims == nil {
			continue
		}
		if authClaim, ok := claims["https://api.openai.com/auth"].(map[string]any); ok {
			if id, ok := authClaim["chatgpt_account_id"].(string); ok && strings.TrimSpace(id) != "" {
				return strings.TrimSpace(id)
			}
		}
	}
	return ""
}

// DiscoverHostAuthFile locates an existing host Codex auth.json when present.
func DiscoverHostAuthFile() string {
	if explicit := strings.TrimSpace(os.Getenv("AXV_VM_CODEX_AUTH_FILE")); explicit != "" {
		if info, err := os.Stat(explicit); err == nil && !info.IsDir() && info.Size() > 2 {
			return explicit
		}
		return ""
	}
	candidates := []string{}
	if codexHome := strings.TrimSpace(os.Getenv("CODEX_HOME")); codexHome != "" {
		candidates = append(candidates, filepath.Join(codexHome, "auth.json"))
	}
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		candidates = append(candidates, filepath.Join(home, ".codex", "auth.json"))
	}
	for _, path := range candidates {
		if info, err := os.Stat(path); err == nil && !info.IsDir() && info.Size() > 2 {
			return path
		}
	}
	return ""
}

func readOAuthFile(path string) (OAuthCredentials, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return OAuthCredentials{}, err
	}
	var parsed authFilePayload
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return OAuthCredentials{}, fmt.Errorf("parse Codex auth file: %w", err)
	}
	if parsed.Tokens == nil {
		return OAuthCredentials{}, errors.New("Codex auth file does not contain OAuth tokens")
	}
	access := strings.TrimSpace(parsed.Tokens.AccessToken)
	refresh := strings.TrimSpace(parsed.Tokens.RefreshToken)
	if access == "" && refresh == "" {
		return OAuthCredentials{}, errors.New("Codex auth file has empty OAuth tokens")
	}
	accountID := strings.TrimSpace(parsed.Tokens.AccountID)
	if accountID == "" {
		accountID = jwtAccountID(parsed.Tokens.IDToken, access)
	}
	planType := jwtPlanType(parsed.Tokens.IDToken, access)
	return OAuthCredentials{
		AccessToken:  access,
		RefreshToken: refresh,
		AccountID:    accountID,
		PlanType:     planType,
		ExpiresAt:    jwtExpiry(access),
	}, nil
}

type oauthStore struct {
	authFile      string
	tokenURL      string
	clientID      string
	httpClient    *http.Client
	now           func() time.Time
	refreshMargin time.Duration

	mu          sync.Mutex
	cached      OAuthCredentials
	cachedMod   time.Time
	cachedSize  int64
	hasCached   bool
	lastRefresh time.Time
}

func newOAuthStore(authFile, tokenURL string, client *http.Client) *oauthStore {
	if strings.TrimSpace(tokenURL) == "" {
		tokenURL = DefaultOAuthTokenURL
	}
	if client == nil {
		client = &http.Client{Timeout: 20 * time.Second}
	}
	return &oauthStore{
		authFile:      authFile,
		tokenURL:      tokenURL,
		clientID:      DefaultOAuthClientID,
		httpClient:    client,
		now:           time.Now,
		refreshMargin: 2 * time.Minute,
	}
}

func (s *oauthStore) loadLocked(forceDisk bool) (OAuthCredentials, error) {
	info, err := os.Stat(s.authFile)
	if err != nil {
		return OAuthCredentials{}, err
	}
	if !forceDisk && s.hasCached && info.ModTime().Equal(s.cachedMod) && info.Size() == s.cachedSize {
		return s.cached, nil
	}
	creds, err := readOAuthFile(s.authFile)
	if err != nil {
		return OAuthCredentials{}, err
	}
	s.cached = creds
	s.cachedMod = info.ModTime()
	s.cachedSize = info.Size()
	s.hasCached = true
	return creds, nil
}

func (s *oauthStore) PlanType() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	creds, err := s.loadLocked(false)
	if err != nil || creds.PlanType == "" {
		return "plus"
	}
	return creds.PlanType
}

func (s *oauthStore) needsRefresh(creds OAuthCredentials) bool {
	if creds.AccessToken == "" {
		return true
	}
	if creds.ExpiresAt.IsZero() {
		return false
	}
	return !s.now().Add(s.refreshMargin).Before(creds.ExpiresAt)
}

func (s *oauthStore) Credentials(ctx context.Context, forceRefresh bool) (OAuthCredentials, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	previousToken := s.cached.AccessToken
	creds, err := s.loadLocked(forceRefresh)
	if err != nil {
		return OAuthCredentials{}, err
	}
	if forceRefresh && creds.AccessToken != "" && creds.AccessToken != previousToken && !s.needsRefresh(creds) {
		// Host Codex already refreshed auth.json on disk.
		return creds, nil
	}
	if !forceRefresh && !s.needsRefresh(creds) {
		return creds, nil
	}
	if creds.RefreshToken == "" {
		if creds.AccessToken != "" && !forceRefresh {
			return creds, nil
		}
		return OAuthCredentials{}, errors.New("host Codex OAuth access token expired and no refresh token is available")
	}
	// Avoid stampeding refresh requests within 5 seconds on repeated 401s.
	if forceRefresh && !s.lastRefresh.IsZero() && s.now().Sub(s.lastRefresh) < 5*time.Second && creds.AccessToken != "" {
		return creds, nil
	}
	refreshed, err := s.refreshLocked(ctx, creds)
	if err != nil {
		if !forceRefresh && creds.AccessToken != "" {
			return creds, nil
		}
		return OAuthCredentials{}, err
	}
	return refreshed, nil
}

func (s *oauthStore) refreshLocked(ctx context.Context, current OAuthCredentials) (OAuthCredentials, error) {
	reqBody, err := json.Marshal(map[string]string{
		"grant_type":    "refresh_token",
		"client_id":     s.clientID,
		"refresh_token": current.RefreshToken,
	})
	if err != nil {
		return OAuthCredentials{}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.tokenURL, bytes.NewReader(reqBody))
	if err != nil {
		return OAuthCredentials{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")

	resp, err := s.httpClient.Do(req)
	if err != nil {
		return OAuthCredentials{}, fmt.Errorf("refresh host Codex OAuth token: %w", err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	if err != nil {
		return OAuthCredentials{}, fmt.Errorf("read OAuth refresh response: %w", err)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return OAuthCredentials{}, fmt.Errorf("host Codex OAuth refresh returned HTTP %d", resp.StatusCode)
	}
	var tokenResp struct {
		AccessToken  string `json:"access_token"`
		IDToken      string `json:"id_token"`
		RefreshToken string `json:"refresh_token"`
	}
	if err := json.Unmarshal(body, &tokenResp); err != nil {
		return OAuthCredentials{}, fmt.Errorf("decode OAuth refresh response: %w", err)
	}
	if strings.TrimSpace(tokenResp.AccessToken) == "" {
		return OAuthCredentials{}, errors.New("OAuth refresh response did not contain an access_token")
	}

	nextRefresh := current.RefreshToken
	if strings.TrimSpace(tokenResp.RefreshToken) != "" {
		nextRefresh = strings.TrimSpace(tokenResp.RefreshToken)
	}
	nextAccess := strings.TrimSpace(tokenResp.AccessToken)
	nextID := strings.TrimSpace(tokenResp.IDToken)

	if err := persistRefreshedAuthFile(s.authFile, nextAccess, nextID, nextRefresh, s.now()); err != nil {
		// Still use the refreshed in-memory token even if disk persistence fails.
		_ = err
	}
	s.lastRefresh = s.now()
	nextCreds := OAuthCredentials{
		AccessToken:  nextAccess,
		RefreshToken: nextRefresh,
		AccountID:    current.AccountID,
		PlanType:     jwtPlanType(nextID, nextAccess),
		ExpiresAt:    jwtExpiry(nextAccess),
	}
	if nextCreds.AccountID == "" {
		nextCreds.AccountID = jwtAccountID(nextID, nextAccess)
	}
	if info, err := os.Stat(s.authFile); err == nil {
		s.cachedMod = info.ModTime()
		s.cachedSize = info.Size()
	}
	s.cached = nextCreds
	s.hasCached = true
	return nextCreds, nil
}

func persistRefreshedAuthFile(path, accessToken, idToken, refreshToken string, now time.Time) error {
	raw, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	var root map[string]any
	if err := json.Unmarshal(raw, &root); err != nil {
		return err
	}
	tokens, _ := root["tokens"].(map[string]any)
	if tokens == nil {
		tokens = map[string]any{}
		root["tokens"] = tokens
	}
	tokens["access_token"] = accessToken
	if idToken != "" {
		tokens["id_token"] = idToken
	}
	if refreshToken != "" {
		tokens["refresh_token"] = refreshToken
	}
	root["last_refresh"] = now.UTC().Format(time.RFC3339)

	encoded, err := json.MarshalIndent(root, "", "  ")
	if err != nil {
		return err
	}
	encoded = append(encoded, '\n')
	dir := filepath.Dir(path)
	tmp, err := os.CreateTemp(dir, ".axv-auth-*.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()
	if err := tmp.Chmod(0600); err != nil {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.Write(encoded); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, path); err != nil {
		return err
	}
	cleanup = false
	return nil
}
