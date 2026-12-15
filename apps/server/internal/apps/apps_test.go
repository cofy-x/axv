package apps

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/platform/httpaccess"
)

func buildTestZip(t *testing.T, files map[string]string) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, content := range files {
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

func sampleManifestJSON(id, version string, extra string) string {
	if extra != "" {
		extra = "," + extra
	}
	return `{"schemaVersion":2,"apiVersion":2,"id":"` + id + `","title":"Demo App","version":"` + version + `","icon":"checklist","iconFile":"icon.svg","capabilities":{"storage":true,"notifications":true,"clipboard":true,"http":{"domains":["api.example.com","*.widgets.example.org"]}}` + extra + `}`
}

func sampleZip(t *testing.T, id, version string) []byte {
	t.Helper()
	return buildTestZip(t, map[string]string{
		"demo/axv-app.json": sampleManifestJSON(id, version, `"window":{"mode":"multi","defaultWidth":640,"defaultHeight":500}`),
		"demo/index.html":   `<!doctype html><html><head><link rel="stylesheet" href="./style.css"></head><body><script src="./_axv/sdk.js"></script><script type="module" src="./main.js"></script></body></html>`,
		"demo/main.js":      `export const ok = true;`,
		"demo/style.css":    `body { color: var(--ns-text); }`,
		"demo/icon.svg":     `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16"/></svg>`,
	})
}

func openTestManager(t *testing.T) (*Store, *Manager, *http.ServeMux) {
	t.Helper()
	dir := t.TempDir()
	store, err := Open(filepath.Join(dir, "apps.sqlite"), filepath.Join(dir, "data"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	mgr := New(store)
	mux := http.NewServeMux()
	mgr.Register(mux)
	return store, mgr, mux
}

func appReq(t *testing.T, mux *http.ServeMux, storeID, method, path, contentType string, body []byte, remote bool) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(method, "http://localhost:3001"+path, bytes.NewReader(body))
	r.RemoteAddr = "127.0.0.1:43210"
	if contentType != "" {
		r.Header.Set("Content-Type", contentType)
	}
	if storeID != "" {
		r.Header.Set(StoreHeader, storeID)
	}
	if remote {
		r.Host = "axv.example.com"
		r.Header.Set("Origin", "https://axv.example.com")
		var err error
		r, err = httpaccess.WithAuthenticatedTunnel(r, "https://axv.example.com")
		if err != nil {
			t.Fatal(err)
		}
	} else {
		r.Header.Set("Origin", "http://localhost:3001")
	}
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	return w
}

func TestParseZipBundleValidation(t *testing.T) {
	b, err := ParseZipBundle(sampleZip(t, "local.demo", "1.0.0"))
	if err != nil {
		t.Fatalf("unexpected parse error: %v", err)
	}
	if b.Manifest.ID != "local.demo" || b.Manifest.Entry != "index.html" || b.Manifest.Window.Mode != WindowModeMulti {
		t.Fatalf("unexpected manifest: %+v", b.Manifest)
	}
	if _, ok := b.Files["main.js"]; !ok {
		t.Fatal("expected single root folder to be stripped")
	}

	// Reject reserved _axv path.
	badReserved := buildTestZip(t, map[string]string{
		"axv-app.json": sampleManifestJSON("local.bad", "1.0.0", ""),
		"index.html":   "<html></html>",
		"icon.svg":     "<svg/>",
		"_axv/sdk.js":  "evil",
	})
	if _, err := ParseZipBundle(badReserved); err == nil {
		t.Fatal("expected _axv path to be rejected")
	}

	// Reject private/localhost HTTP domain.
	badDomain := buildTestZip(t, map[string]string{
		"axv-app.json": `{"schemaVersion":2,"apiVersion":2,"id":"local.bad","title":"Bad","version":"1.0.0","capabilities":{"http":{"domains":["localhost"]}}}`,
		"index.html":   "<html></html>",
	})
	if _, err := ParseZipBundle(badDomain); err == nil {
		t.Fatal("expected localhost domain to be rejected")
	}
}

func TestLifecycleBundleAssetsKVBlobsAndGC(t *testing.T) {
	store, mgr, mux := openTestManager(t)
	now := time.Date(2026, 12, 15, 0, 0, 0, 0, time.UTC)
	mgr.now = func() time.Time { return now }

	zipV1 := sampleZip(t, "local.demo", "1.0.0")
	// Inspect bundle before install.
	w := appReq(t, mux, store.ID(), http.MethodPost, "/api/apps/inspect", "application/zip", zipV1, false)
	if w.Code != http.StatusOK {
		t.Fatalf("inspect failed: %d %s", w.Code, w.Body.String())
	}

	// Install v1 with subset of grants (storage + notifications only, omit http).
	installReq := httptest.NewRequest(http.MethodPost, "http://localhost:3001/api/apps/install", bytes.NewReader(zipV1))
	installReq.RemoteAddr = "127.0.0.1:43210"
	installReq.Header.Set("Origin", "http://localhost:3001")
	installReq.Header.Set("Content-Type", "application/zip")
	installReq.Header.Set(StoreHeader, store.ID())
	installReq.Header.Set(GrantsHeader, `{"storage":true,"notifications":true}`)
	w = httptest.NewRecorder()
	mux.ServeHTTP(w, installReq)
	if w.Code != http.StatusCreated {
		t.Fatalf("install failed: %d %s", w.Code, w.Body.String())
	}
	var installed struct {
		App Record `json:"app"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &installed); err != nil {
		t.Fatal(err)
	}
	if !installed.App.Grants.Storage || !installed.App.Grants.Notifications || installed.App.Grants.HTTP != nil {
		t.Fatalf("unexpected grants: %+v", installed.App.Grants)
	}
	if installed.App.IconURL == "" {
		t.Fatal("expected custom iconUrl")
	}

	// Icon endpoint serves SVG with sandbox CSP.
	w = appReq(t, mux, "", http.MethodGet, installed.App.IconURL, "", nil, false)
	if w.Code != http.StatusOK || !strings.Contains(w.Header().Get("Content-Security-Policy"), "sandbox") {
		t.Fatalf("icon endpoint failed: %d csp=%q", w.Code, w.Header().Get("Content-Security-Policy"))
	}

	// Create runtime session.
	sessionBody, _ := json.Marshal(SessionInput{
		Digest:     installed.App.Digest,
		Generation: installed.App.Generation,
		ClientID:   "client-1",
		WindowID:   "win-1",
	})
	w = appReq(t, mux, store.ID(), http.MethodPost, "/api/apps/local.demo/sessions", "application/json", sessionBody, false)
	if w.Code != http.StatusCreated {
		t.Fatalf("create session failed: %d %s", w.Code, w.Body.String())
	}
	var sess SessionResponse
	if err := json.Unmarshal(w.Body.Bytes(), &sess); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(sess.BundleURL, sess.SessionID) {
		t.Fatal("bundleUrl must never expose RPC sessionId")
	}

	// Fetch HTML + SDK + ESM module from /app-bundle/{token}/ as opaque iframe (Origin: null).
	htmlReq := httptest.NewRequest(http.MethodGet, "http://localhost:3001"+sess.BundleURL, nil)
	htmlReq.RemoteAddr = "127.0.0.1:43210"
	htmlW := httptest.NewRecorder()
	mux.ServeHTTP(htmlW, htmlReq)
	if htmlW.Code != http.StatusOK {
		t.Fatalf("bundle HTML failed: %d %s", htmlW.Code, htmlW.Body.String())
	}
	csp := htmlW.Header().Get("Content-Security-Policy")
	if strings.Contains(csp, "script-src") && strings.Contains(strings.Split(csp, ";")[2], "'unsafe-inline'") {
		t.Fatalf("script-src must not allow unsafe-inline: %q", csp)
	}

	basePrefix := strings.TrimSuffix(sess.BundleURL, "index.html")
	for _, asset := range []string{"_axv/sdk.js", "main.js", "style.css"} {
		r := httptest.NewRequest(http.MethodGet, "http://localhost:3001"+basePrefix+asset, nil)
		r.RemoteAddr = "127.0.0.1:43210"
		r.Header.Set("Origin", "null")
		r.Header.Set("Sec-Fetch-Site", "cross-site")
		aw := httptest.NewRecorder()
		mux.ServeHTTP(aw, r)
		if aw.Code != http.StatusOK || aw.Header().Get("Access-Control-Allow-Origin") != "*" {
			t.Fatalf("asset %s failed: %d acao=%q body=%s", asset, aw.Code, aw.Header().Get("Access-Control-Allow-Origin"), aw.Body.String())
		}
	}

	// KV set, revision check, list, delete.
	rpc := func(method string, params any) *httptest.ResponseRecorder {
		payload, _ := json.Marshal(map[string]any{"method": method, "params": params})
		return appReq(t, mux, store.ID(), http.MethodPost, "/api/apps/local.demo/sessions/"+sess.SessionID+"/rpc", "application/json", payload, false)
	}

	w = rpc("kv.set", map[string]any{"key": "notes/1", "value": map[string]any{"text": "hello"}, "expectedRevision": 0})
	if w.Code != http.StatusOK {
		t.Fatalf("kv.set failed: %d %s", w.Code, w.Body.String())
	}
	// Stale revision fails with 409.
	w = rpc("kv.set", map[string]any{"key": "notes/1", "value": map[string]any{"text": "stale"}, "expectedRevision": 0})
	if w.Code != http.StatusConflict {
		t.Fatalf("expected conflict on stale kv revision, got %d", w.Code)
	}
	w = rpc("kv.list", map[string]any{"prefix": "notes/", "includeValues": true})
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"hello"`) {
		t.Fatalf("kv.list failed: %d %s", w.Code, w.Body.String())
	}

	// Blob put/get/delete.
	b64 := base64.StdEncoding.EncodeToString([]byte{0x01, 0x02, 0x03, 0x04})
	w = rpc("blob.put", map[string]any{"key": "bin/a", "contentType": "application/octet-stream", "dataBase64": b64})
	if w.Code != http.StatusOK {
		t.Fatalf("blob.put failed: %d %s", w.Code, w.Body.String())
	}
	w = rpc("blob.get", map[string]any{"key": "bin/a"})
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), b64) {
		t.Fatalf("blob.get failed: %d %s", w.Code, w.Body.String())
	}

	// Denied capabilities fail cleanly.
	w = rpc("http.fetch", map[string]any{"url": "https://api.example.com/ping"})
	if w.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for ungranted http, got %d", w.Code)
	}
	w = rpc("clipboard.authorize", map[string]any{})
	if w.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for ungranted clipboard, got %d", w.Code)
	}
	w = rpc("notifications.authorize", map[string]any{})
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200 for granted notifications, got %d %s", w.Code, w.Body.String())
	}

	// Session sliding renewal keeps session alive beyond original 30m TTL.
	now = now.Add(25 * time.Minute)
	w = appReq(t, mux, store.ID(), http.MethodPost, "/api/apps/local.demo/sessions/"+sess.SessionID+"/renew", "application/json", []byte(`{}`), false)
	if w.Code != http.StatusOK {
		t.Fatalf("renew failed: %d %s", w.Code, w.Body.String())
	}
	now = now.Add(20 * time.Minute) // 45m total since creation, 20m since renew
	w = rpc("kv.get", map[string]any{"key": "notes/1"})
	if w.Code != http.StatusOK {
		t.Fatalf("expected renewed session to stay alive, got %d %s", w.Code, w.Body.String())
	}

	// Upgrade to v2 revokes old session and GCs old bundle directory.
	oldDigest := installed.App.Digest
	zipV2 := sampleZip(t, "local.demo", "2.0.0")
	upReq := httptest.NewRequest(http.MethodPost, "http://localhost:3001/api/apps/install", bytes.NewReader(zipV2))
	upReq.RemoteAddr = "127.0.0.1:43210"
	upReq.Header.Set("Origin", "http://localhost:3001")
	upReq.Header.Set("Content-Type", "application/zip")
	upReq.Header.Set(StoreHeader, store.ID())
	upReq.Header.Set(ExpectedGenerationHeader, "1")
	w = httptest.NewRecorder()
	mux.ServeHTTP(w, upReq)
	if w.Code != http.StatusOK {
		t.Fatalf("upgrade failed: %d %s", w.Code, w.Body.String())
	}
	if _, err := os.Stat(filepath.Join(store.bundlesDir(), oldDigest)); !os.IsNotExist(err) {
		t.Fatalf("expected old bundle directory to be GC'd, stat err=%v", err)
	}
	// Old session is revoked.
	w = rpc("kv.get", map[string]any{"key": "notes/1"})
	if w.Code != http.StatusConflict {
		t.Fatalf("expected revoked session to fail with 409, got %d", w.Code)
	}

	// Export data, uninstall, and purge data.
	w = appReq(t, mux, store.ID(), http.MethodGet, "/api/apps/local.demo/data", "", nil, false)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"notes/1"`) || !strings.Contains(w.Body.String(), `"bin/a"`) {
		t.Fatalf("export data failed: %d %s", w.Code, w.Body.String())
	}
	w = appReq(t, mux, store.ID(), http.MethodDelete, "/api/apps/local.demo?generation=2", "", nil, false)
	if w.Code != http.StatusOK {
		t.Fatalf("uninstall failed: %d %s", w.Code, w.Body.String())
	}
	w = appReq(t, mux, store.ID(), http.MethodDelete, "/api/apps/local.demo/data?generation=3", "", nil, false)
	if w.Code != http.StatusOK {
		t.Fatalf("purge data failed: %d %s", w.Code, w.Body.String())
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestHTTPProxyAllowlistAndSSRFGuards(t *testing.T) {
	if isSafePublicIP(net.ParseIP("127.0.0.1")) || isSafePublicIP(net.ParseIP("10.0.0.1")) || isSafePublicIP(net.ParseIP("100.64.0.1")) || isSafePublicIP(net.ParseIP("::1")) {
		t.Fatal("private/loopback/CGNAT IPs must be rejected")
	}
	if !isSafePublicIP(net.ParseIP("93.184.216.34")) {
		t.Fatal("public IPv4 should be accepted")
	}
	if !matchesAllowedDomains("sub.widgets.example.org", []string{"*.widgets.example.org"}) {
		t.Fatal("wildcard subdomain should match")
	}
	if matchesAllowedDomains("widgets.example.org", []string{"*.widgets.example.org"}) {
		t.Fatal("wildcard subdomain must not match apex")
	}

	store, mgr, mux := openTestManager(t)
	mgr.httpTransport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.Header.Get("Cookie") != "" {
			t.Fatal("Cookie header must be stripped")
		}
		return &http.Response{
			StatusCode: http.StatusOK,
			Status:     "200 OK",
			Header:     http.Header{"Content-Type": {"application/json"}, "Set-Cookie": {"secret=1"}},
			Body:       io.NopCloser(strings.NewReader(`{"ok":true}`)),
			Request:    r,
		}, nil
	})
	bundle, err := ParseZipBundle(sampleZip(t, "local.net", "1.0.0"))
	if err != nil {
		t.Fatal(err)
	}
	app, _, err := store.InstallBundle(context.Background(), bundle, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	sess, err := mgr.createSession(context.Background(), app.ID, SessionInput{
		Digest: app.Digest, Generation: app.Generation, ClientID: "c", WindowID: "w",
	})
	if err != nil {
		t.Fatal(err)
	}

	payload, _ := json.Marshal(map[string]any{
		"method": "http.fetch",
		"params": map[string]any{
			"url":     "https://api.example.com/v1/items",
			"headers": map[string]string{"Cookie": "bad=1", "Accept": "application/json"},
		},
	})
	w := appReq(t, mux, store.ID(), http.MethodPost, "/api/apps/local.net/sessions/"+sess.SessionID+"/rpc", "application/json", payload, false)
	var fetchResp HTTPFetchResponse
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &fetchResp) != nil || fetchResp.Body != `{"ok":true}` || fetchResp.Headers["set-cookie"] != "" {
		t.Fatalf("http.fetch failed: %d %s", w.Code, w.Body.String())
	}

	// Non-granted domain is blocked.
	badPayload, _ := json.Marshal(map[string]any{
		"method": "http.fetch",
		"params": map[string]any{"url": "https://evil.example.net/steal"},
	})
	w = appReq(t, mux, store.ID(), http.MethodPost, "/api/apps/local.net/sessions/"+sess.SessionID+"/rpc", "application/json", badPayload, false)
	if w.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for ungranted domain, got %d", w.Code)
	}
}

func TestRemoteAccessBoundaries(t *testing.T) {
	store, _, mux := openTestManager(t)
	zipV1 := sampleZip(t, "local.demo", "1.0.0")
	// Remote install must be forbidden.
	w := appReq(t, mux, store.ID(), http.MethodPost, "/api/apps/install", "application/zip", zipV1, true)
	if w.Code != http.StatusForbidden {
		t.Fatalf("expected remote install 403, got %d", w.Code)
	}
	// Remote catalog read is allowed.
	w = appReq(t, mux, "", http.MethodGet, "/api/apps", "", nil, true)
	if w.Code != http.StatusOK {
		t.Fatalf("expected remote catalog 200, got %d %s", w.Code, w.Body.String())
	}
}
