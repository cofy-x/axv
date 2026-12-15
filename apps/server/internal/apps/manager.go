package apps

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strings"
	"sync"
	"time"
	"unicode"
)

const (
	sessionTTL  = 30 * time.Minute
	maxSessions = 256
)

type session struct {
	storeID     string
	app         string
	digest      string
	entry       string
	client      string
	window      string
	bundleToken string
	generation  int64
	expires     time.Time
}

// Manager holds host-owned runtime sessions and separate read-only bundle tokens.
// RPC session IDs are never passed into app iframes or persisted across restarts.
type Manager struct {
	store          *Store
	mu             sync.Mutex
	sessions       map[string]session
	bundleTokens   map[string]string
	serviceProxies map[string]*serviceProxy
	subscribers    map[chan CatalogEvent]struct{}
	closed         bool
	now            func() time.Time
	safeTransport  *http.Transport
	httpTransport  http.RoundTripper // optional test override
	vmResolver     VMServiceResolver
}

func New(store *Store) *Manager {
	return &Manager{
		store:          store,
		sessions:       map[string]session{},
		bundleTokens:   map[string]string{},
		serviceProxies: map[string]*serviceProxy{},
		subscribers:    map[chan CatalogEvent]struct{}{},
		now:            time.Now,
		safeTransport:  newSafeHTTPTransport(),
	}
}

func (m *Manager) SetVMResolver(resolver VMServiceResolver) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.vmResolver = resolver
}

func (m *Manager) Close() {
	m.mu.Lock()
	m.closed = true
	proxies := make([]*serviceProxy, 0, len(m.serviceProxies))
	for id, p := range m.serviceProxies {
		proxies = append(proxies, p)
		delete(m.serviceProxies, id)
	}
	for ch := range m.subscribers {
		delete(m.subscribers, ch)
		close(ch)
	}
	m.mu.Unlock()
	for _, p := range proxies {
		p.close()
	}
}

func expired() error {
	return failure("app_session_expired", "The application session expired. Reload the window to reconnect.")
}

func storeChanged() error {
	return failure("app_store_changed", "The application store changed. Refresh the desktop before continuing.")
}

func validClient(value string) bool {
	return len(value) > 0 && len(value) <= 128 && strings.TrimSpace(value) == value && strings.IndexFunc(value, unicode.IsControl) < 0
}

type SessionInput struct {
	Digest     string `json:"digest"`
	Generation int64  `json:"generation"`
	ClientID   string `json:"clientId"`
	WindowID   string `json:"windowId"`
}

type SessionResponse struct {
	SessionID string `json:"sessionId"`
	BundleURL string `json:"bundleUrl"`
	ExpiresAt string `json:"expiresAt"`
}

func randomToken() (string, error) {
	var raw [32]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(raw[:]), nil
}

func (m *Manager) deleteSessionLocked(sessionID string) {
	if s, ok := m.sessions[sessionID]; ok {
		delete(m.bundleTokens, s.bundleToken)
		delete(m.sessions, sessionID)
	}
}

func (m *Manager) pruneExpiredLocked(now time.Time) {
	for key, s := range m.sessions {
		if !s.expires.After(now) {
			m.deleteSessionLocked(key)
		}
	}
}

func (m *Manager) createSession(ctx context.Context, id string, input SessionInput) (SessionResponse, error) {
	if !validClient(input.ClientID) || !validClient(input.WindowID) {
		return SessionResponse{}, failure("invalid_app_session", "Provide a browser client ID and a window ID of at most 128 characters.")
	}
	app, err := m.store.scope(ctx, id, input.Digest, input.Generation)
	if err != nil {
		return SessionResponse{}, err
	}
	if app.Kind != KindBundle {
		return SessionResponse{}, failure("invalid_app_session", "Runtime bundle sessions apply only to bundle applications.")
	}
	sessionID, err := randomToken()
	if err != nil {
		return SessionResponse{}, err
	}
	bundleToken, err := randomToken()
	if err != nil {
		return SessionResponse{}, err
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	now := m.now()
	m.pruneExpiredLocked(now)
	if len(m.sessions) >= maxSessions {
		return SessionResponse{}, failure("app_session_limit", "Too many application sessions are open. Close an app window and try again.")
	}
	expires := now.Add(sessionTTL)
	m.sessions[sessionID] = session{
		storeID:     m.store.ID(),
		app:         id,
		digest:      app.Digest,
		entry:       app.Entry,
		client:      input.ClientID,
		window:      input.WindowID,
		bundleToken: bundleToken,
		generation:  app.Generation,
		expires:     expires,
	}
	m.bundleTokens[bundleToken] = sessionID
	return SessionResponse{
		SessionID: sessionID,
		BundleURL: "/app-bundle/" + bundleToken + "/" + app.Entry,
		ExpiresAt: expires.UTC().Format(time.RFC3339),
	}, nil
}

func (m *Manager) renewSession(ctx context.Context, id, sessionID string) (time.Time, error) {
	m.mu.Lock()
	s, ok := m.sessions[sessionID]
	now := m.now()
	if !ok || s.app != id || !s.expires.After(now) {
		if ok && !s.expires.After(now) {
			m.deleteSessionLocked(sessionID)
		}
		m.mu.Unlock()
		return time.Time{}, expired()
	}
	m.mu.Unlock()

	if _, err := m.store.scope(ctx, s.app, s.digest, s.generation); err != nil {
		m.mu.Lock()
		m.deleteSessionLocked(sessionID)
		m.mu.Unlock()
		return time.Time{}, err
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	cur, ok := m.sessions[sessionID]
	if !ok || cur.app != id {
		return time.Time{}, expired()
	}
	cur.expires = m.now().Add(sessionTTL)
	m.sessions[sessionID] = cur
	return cur.expires, nil
}

func (m *Manager) revokeBefore(id string, generation int64) {
	var oldProxy *serviceProxy
	m.mu.Lock()
	for key, s := range m.sessions {
		if s.app == id && s.generation < generation {
			m.deleteSessionLocked(key)
		}
	}
	if p := m.serviceProxies[id]; p != nil && p.generation < generation {
		oldProxy = p
		delete(m.serviceProxies, id)
	}
	m.mu.Unlock()
	if oldProxy != nil {
		oldProxy.close()
	}
}

func (m *Manager) release(id, sessionID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	s, ok := m.sessions[sessionID]
	if !ok || s.app != id {
		return expired()
	}
	m.deleteSessionLocked(sessionID)
	return nil
}

func (m *Manager) lookupBundleSession(bundleToken string) (session, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	sessionID, ok := m.bundleTokens[bundleToken]
	if !ok {
		return session{}, false
	}
	s, ok := m.sessions[sessionID]
	if !ok || !s.expires.After(m.now()) {
		m.deleteSessionLocked(sessionID)
		return session{}, false
	}
	return s, true
}

func (m *Manager) touchSession(id, sessionID string) (session, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s, ok := m.sessions[sessionID]
	now := m.now()
	if !ok || s.app != id || !s.expires.After(now) {
		if ok && !s.expires.After(now) {
			m.deleteSessionLocked(sessionID)
		}
		return session{}, expired()
	}
	s.expires = now.Add(sessionTTL)
	m.sessions[sessionID] = s
	return s, nil
}

func (m *Manager) rpc(ctx context.Context, id, sessionID, method string, paramsRaw json.RawMessage) (any, error) {
	s, err := m.touchSession(id, sessionID)
	if err != nil {
		return nil, err
	}

	switch method {
	case "kv.get":
		var params struct {
			Key string `json:"key"`
		}
		if err := decodeRPCParams(paramsRaw, &params); err != nil {
			return nil, err
		}
		return m.store.KVGet(ctx, s, params.Key)

	case "kv.set":
		var params struct {
			Key              string          `json:"key"`
			Value            json.RawMessage `json:"value"`
			ExpectedRevision *int64          `json:"expectedRevision,omitempty"`
		}
		if err := decodeRPCParams(paramsRaw, &params); err != nil {
			return nil, err
		}
		return m.store.KVSet(ctx, s, params.Key, params.Value, params.ExpectedRevision)

	case "kv.delete":
		var params struct {
			Key              string `json:"key"`
			ExpectedRevision *int64 `json:"expectedRevision,omitempty"`
		}
		if err := decodeRPCParams(paramsRaw, &params); err != nil {
			return nil, err
		}
		deleted, err := m.store.KVDelete(ctx, s, params.Key, params.ExpectedRevision)
		if err != nil {
			return nil, err
		}
		return map[string]bool{"ok": true, "deleted": deleted}, nil

	case "kv.list":
		var params struct {
			Prefix        string `json:"prefix,omitempty"`
			Limit         int    `json:"limit,omitempty"`
			IncludeValues bool   `json:"includeValues,omitempty"`
		}
		if len(paramsRaw) > 0 && string(paramsRaw) != "null" {
			if err := decodeRPCParams(paramsRaw, &params); err != nil {
				return nil, err
			}
		}
		return m.store.KVList(ctx, s, params.Prefix, params.Limit, params.IncludeValues)

	case "blob.put":
		var params struct {
			Key              string `json:"key"`
			ContentType      string `json:"contentType,omitempty"`
			DataBase64       string `json:"dataBase64"`
			ExpectedRevision *int64 `json:"expectedRevision,omitempty"`
		}
		if err := decodeRPCParams(paramsRaw, &params); err != nil {
			return nil, err
		}
		raw, err := base64.StdEncoding.DecodeString(params.DataBase64)
		if err != nil {
			return nil, failure("invalid_storage_value", "Invalid base64 blob payload.")
		}
		return m.store.BlobPut(ctx, s, params.Key, params.ContentType, raw, params.ExpectedRevision)

	case "blob.get":
		var params struct {
			Key string `json:"key"`
		}
		if err := decodeRPCParams(paramsRaw, &params); err != nil {
			return nil, err
		}
		return m.store.BlobGet(ctx, s, params.Key)

	case "blob.delete":
		var params struct {
			Key              string `json:"key"`
			ExpectedRevision *int64 `json:"expectedRevision,omitempty"`
		}
		if err := decodeRPCParams(paramsRaw, &params); err != nil {
			return nil, err
		}
		deleted, err := m.store.BlobDelete(ctx, s, params.Key, params.ExpectedRevision)
		if err != nil {
			return nil, err
		}
		return map[string]bool{"ok": true, "deleted": deleted}, nil

	case "blob.list":
		var params struct {
			Prefix string `json:"prefix,omitempty"`
			Limit  int    `json:"limit,omitempty"`
		}
		if len(paramsRaw) > 0 && string(paramsRaw) != "null" {
			if err := decodeRPCParams(paramsRaw, &params); err != nil {
				return nil, err
			}
		}
		return m.store.BlobList(ctx, s, params.Prefix, params.Limit)

	case "http.fetch":
		var params HTTPFetchRequest
		if err := decodeRPCParams(paramsRaw, &params); err != nil {
			return nil, err
		}
		app, err := m.store.scope(ctx, s.app, s.digest, s.generation)
		if err != nil {
			return nil, err
		}
		if app.Grants.HTTP == nil || len(app.Grants.HTTP.Domains) == 0 {
			return nil, failure("app_capability_denied", "This application does not have HTTP permission.")
		}
		return m.executeHTTPFetch(ctx, app.Grants.HTTP.Domains, params)

	case "notifications.authorize":
		app, err := m.store.scope(ctx, s.app, s.digest, s.generation)
		if err != nil {
			return nil, err
		}
		if !app.Grants.Notifications {
			return nil, failure("app_capability_denied", "This application does not have notification permission.")
		}
		return map[string]bool{"ok": true}, nil

	case "clipboard.authorize":
		app, err := m.store.scope(ctx, s.app, s.digest, s.generation)
		if err != nil {
			return nil, err
		}
		if !app.Grants.Clipboard {
			return nil, failure("app_capability_denied", "This application does not have clipboard permission.")
		}
		return map[string]bool{"ok": true}, nil

	default:
		return nil, failure("invalid_app_rpc", "This application RPC method is not supported.")
	}
}

func decodeRPCParams(raw json.RawMessage, into any) error {
	if len(raw) == 0 || string(raw) == "null" {
		return failure("invalid_app_rpc", "Missing required RPC parameters.")
	}
	if err := decodeJSON(raw, into); err != nil {
		return failure("invalid_app_rpc", "Provide only documented RPC parameter fields.")
	}
	return nil
}
