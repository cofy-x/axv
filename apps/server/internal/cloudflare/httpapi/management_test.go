package httpapi

import (
	"crypto/tls"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/cofy-x/axv/apps/server/internal/platform/httpaccess"
)

func localCloudflareReq(method, target, body string) *http.Request {
	req := httptest.NewRequest(method, target, strings.NewReader(body))
	req.RemoteAddr = "127.0.0.1:43210"
	req.Host = "127.0.0.1:8080"
	if method != http.MethodGet {
		req.Header.Set("Origin", "http://127.0.0.1:8080")
		req.Header.Set("Content-Type", "application/json")
	}
	return req
}

func remoteCloudflareReq(t *testing.T, method, target, body string) *http.Request {
	t.Helper()
	req := httptest.NewRequest(method, target, strings.NewReader(body))
	req.RemoteAddr = "100.64.0.9:51000"
	req.Host = "desk.tail.ts.net"
	req.TLS = &tls.ConnectionState{}
	req.Header.Set("Origin", "https://desk.tail.ts.net")
	if method != http.MethodGet {
		req.Header.Set("Content-Type", "application/json")
	}
	authed, err := httpaccess.WithAuthenticatedRemote(req, "https://desk.tail.ts.net")
	if err != nil {
		t.Fatalf("authenticate remote request: %v", err)
	}
	return authed
}

func TestCapabilitiesAndLocalOnlyGates(t *testing.T) {
	mux := http.NewServeMux()
	New(nil).Register(mux)

	// Unauthenticated remote caller is denied on capabilities.
	unauth := httptest.NewRequest(http.MethodGet, "/api/cloudflare/capabilities", nil)
	unauth.RemoteAddr = "203.0.113.10:50000"
	unauth.Host = "example.com"
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, unauth)
	if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), `"cloudflare_forbidden"`) {
		t.Fatalf("expected 403 cloudflare_forbidden, got %d %s", rec.Code, rec.Body.String())
	}

	// Authenticated remote caller gets configure=false, publish/health/traffic=true.
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, remoteCloudflareReq(t, http.MethodGet, "/api/cloudflare/capabilities", ""))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 capabilities, got %d", rec.Code)
	}
	var caps map[string]bool
	if err := json.Unmarshal(rec.Body.Bytes(), &caps); err != nil {
		t.Fatalf("decode capabilities: %v", err)
	}
	if caps["configure"] || !caps["publish"] || !caps["health"] || !caps["traffic"] {
		t.Fatalf("unexpected remote capabilities: %+v", caps)
	}

	// Local-only management routes reject remote callers with cloudflare_local_only.
	for _, tc := range []struct {
		method string
		path   string
	}{
		{http.MethodGet, "/api/cloudflare/config"},
		{http.MethodPut, "/api/cloudflare/config"},
		{http.MethodPut, "/api/cloudflare/token"},
		{http.MethodPost, "/api/cloudflare/wizard"},
	} {
		rec = httptest.NewRecorder()
		mux.ServeHTTP(rec, remoteCloudflareReq(t, tc.method, tc.path, `{}`))
		if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), `"cloudflare_local_only"`) {
			t.Fatalf("%s %s: expected 403 cloudflare_local_only, got %d %s", tc.method, tc.path, rec.Code, rec.Body.String())
		}
	}
}

func TestRequestValidationBeforeServiceInvocation(t *testing.T) {
	mux := http.NewServeMux()
	New(nil).Register(mux)

	for _, target := range []string{
		"/api/cloudflare/health?force=false",
		"/api/cloudflare/health?extra=1",
		"/api/cloudflare/traffic?hours=abc",
		"/api/cloudflare/traffic?hours=24&extra=1",
		"/api/cloudflare/traffic?hours=",
	} {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, localCloudflareReq(http.MethodGet, target, ""))
		if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), `"invalid_cloudflare_request"`) {
			t.Fatalf("GET %s: expected 400 invalid_cloudflare_request, got %d %s", target, rec.Code, rec.Body.String())
		}
	}

	// Mutation with query parameters or wrong content type is rejected before touching service.
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, localCloudflareReq(http.MethodPut, "/api/cloudflare/config?bad=1", `{}`))
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), `"invalid_cloudflare_request"`) {
		t.Fatalf("expected 400 for query on PUT config, got %d %s", rec.Code, rec.Body.String())
	}

	badCT := localCloudflareReq(http.MethodPut, "/api/cloudflare/config", `{}`)
	badCT.Header.Set("Content-Type", "text/plain")
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, badCT)
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), `"invalid_cloudflare_request"`) {
		t.Fatalf("expected 400 for bad Content-Type, got %d %s", rec.Code, rec.Body.String())
	}
}

func TestProblemStatusMapping(t *testing.T) {
	cases := map[string]int{
		"invalid_cloudflare_request":      http.StatusBadRequest,
		"cloudflare_domain_isolation":     http.StatusBadRequest,
		"cloudflare_publications_active":  http.StatusConflict,
		"cloudflare_desktop_site_reserved": http.StatusConflict,
		"cloudflare_config_failed":        http.StatusInternalServerError,
		"cloudflare_stopping":             http.StatusServiceUnavailable,
		"unknown_future_code":             http.StatusServiceUnavailable,
	}
	for code, want := range cases {
		if got := problemStatus(code); got != want {
			t.Errorf("problemStatus(%q) = %d, want %d", code, got, want)
		}
	}
}
