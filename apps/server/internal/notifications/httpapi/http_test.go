package httpapi

import (
	"crypto/tls"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/cofy-x/axv/apps/server/internal/notifications"
	"github.com/cofy-x/axv/apps/server/internal/platform/httpaccess"
)

func localNotifReq(method, target, body string) *http.Request {
	req := httptest.NewRequest(method, target, strings.NewReader(body))
	req.RemoteAddr = "127.0.0.1:43210"
	req.Host = "127.0.0.1:8080"
	if method != http.MethodGet {
		req.Header.Set("Origin", "http://127.0.0.1:8080")
		req.Header.Set("Content-Type", "application/json")
	}
	return req
}

func remoteNotifReq(t *testing.T, method, target, body string) *http.Request {
	t.Helper()
	req := httptest.NewRequest(method, target, strings.NewReader(body))
	req.RemoteAddr = "100.64.0.8:51000"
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

func TestRegisterUnavailableReturns503(t *testing.T) {
	mux := http.NewServeMux()
	RegisterUnavailable(mux)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, localNotifReq(http.MethodGet, "/api/notifications", ""))
	if rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), `"notification_store_unavailable"`) {
		t.Fatalf("expected 503 notification_store_unavailable, got %d %s", rec.Code, rec.Body.String())
	}
}

func TestFailureStatusCodeMapping(t *testing.T) {
	cases := []struct {
		err    error
		status int
		code   string
	}{
		{notifications.ErrPushService, http.StatusBadRequest, "push_service_unsupported"},
		{notifications.ErrConflict, http.StatusConflict, "notification_conflict"},
		{notifications.ErrInput, http.StatusBadRequest, "invalid_notification_request"},
		{notifications.ErrMissing, http.StatusNotFound, "notification_unavailable"},
		{errors.New("boom"), http.StatusServiceUnavailable, "notification_store_unavailable"},
	}
	for _, tc := range cases {
		rec := httptest.NewRecorder()
		failure(rec, tc.err)
		if rec.Code != tc.status || !strings.Contains(rec.Body.String(), `"`+tc.code+`"`) {
			t.Errorf("failure(%v) = %d %s, want %d %s", tc.err, rec.Code, rec.Body.String(), tc.status, tc.code)
		}
	}
}

func TestParseDetailStrictQuery(t *testing.T) {
	if got, err := parseDetail(localNotifReq(http.MethodGet, "/api/notifications/abc?storeId=store-1", "")); err != nil || got != "store-1" {
		t.Fatalf("expected store-1, got %q err=%v", got, err)
	}
	for _, target := range []string{
		"/api/notifications/abc",
		"/api/notifications/abc?storeId=",
		"/api/notifications/abc?storeId=a&storeId=b",
		"/api/notifications/abc?storeId=a&extra=1",
	} {
		if _, err := parseDetail(localNotifReq(http.MethodGet, target, "")); !errors.Is(err, notifications.ErrInput) {
			t.Errorf("parseDetail(%s) err = %v, want ErrInput", target, err)
		}
	}
}

func TestNotificationsHandlerBoundaries(t *testing.T) {
	mgr, err := notifications.Open(t.Context(), notifications.Options{Home: t.TempDir()})
	if err != nil {
		t.Fatalf("new manager: %v", err)
	}
	defer mgr.Close()

	mux := http.NewServeMux()
	New(mgr).Register(mux)

	// Remote read succeeds with CanConfigure=false.
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, remoteNotifReq(t, http.MethodGet, "/api/notifications", ""))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 remote snapshot, got %d %s", rec.Code, rec.Body.String())
	}
	var snap notifications.Snapshot
	if err := json.Unmarshal(rec.Body.Bytes(), &snap); err != nil {
		t.Fatalf("decode snapshot: %v", err)
	}
	if snap.CanConfigure {
		t.Fatalf("expected CanConfigure=false for remote request")
	}

	// Remote mutation to /config is rejected with 403.
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, remoteNotifReq(t, http.MethodPost, "/api/notifications/config", `{}`))
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for remote config POST, got %d", rec.Code)
	}

	// Local read rejects unexpected query parameters with 400.
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, localNotifReq(http.MethodGet, "/api/notifications?foo=1", ""))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for query on snapshot, got %d", rec.Code)
	}
}
