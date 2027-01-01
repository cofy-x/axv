package httpapi

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/cofy-x/axv/apps/server/internal/platform/httpaccess"
	"github.com/cofy-x/axv/apps/server/internal/tailnet"
)

type stubController struct {
	snapshot Snapshot
	setErr   error
	gotValue *bool
}

func (s *stubController) Status() Snapshot { return s.snapshot }

func (s *stubController) SetEnabled(_ context.Context, enabled bool) error {
	s.gotValue = &enabled
	if s.setErr != nil {
		return s.setErr
	}
	s.snapshot.Enabled = enabled
	return nil
}

func localReq(method, target, body string) *http.Request {
	req := httptest.NewRequest(method, target, strings.NewReader(body))
	req.RemoteAddr = "127.0.0.1:43210"
	req.Host = "127.0.0.1:8080"
	if method != http.MethodGet {
		req.Header.Set("Origin", "http://127.0.0.1:8080")
		req.Header.Set("Content-Type", "application/json")
	}
	return req
}

func remoteReq(t *testing.T, method, target, body string) *http.Request {
	t.Helper()
	req := httptest.NewRequest(method, target, strings.NewReader(body))
	req.RemoteAddr = "100.64.0.2:50000"
	req.Host = "box.tail.ts.net"
	req.TLS = &tls.ConnectionState{}
	req.Header.Set("Origin", "https://box.tail.ts.net")
	if method != http.MethodGet {
		req.Header.Set("Content-Type", "application/json")
	}
	authed, err := httpaccess.WithAuthenticatedRemote(req, "https://box.tail.ts.net")
	if err != nil {
		t.Fatalf("authenticate remote request: %v", err)
	}
	return authed
}

func TestConnectionSanitizesStatesAndURL(t *testing.T) {
	valid := Connection(Snapshot{
		Enabled:   true,
		Supported: true,
		Status:    tailnet.Status{State: tailnet.StateReady, URL: "https://workstation.tail.ts.net"},
	})
	if valid.State != tailnet.StateReady || valid.URL != "https://workstation.tail.ts.net" || valid.Message != "" {
		t.Fatalf("unexpected ready connection: %+v", valid)
	}

	readyWithError := Connection(Snapshot{
		Enabled:   true,
		Supported: true,
		Status:    tailnet.Status{State: tailnet.StateReady, URL: "https://workstation.tail.ts.net", Error: "raw internal detail"},
	})
	if strings.Contains(readyWithError.Message, "raw internal") || readyWithError.Message == "" {
		t.Fatalf("expected sanitized warning message, got %+v", readyWithError)
	}

	untrusted := Connection(Snapshot{
		Enabled:   true,
		Supported: true,
		Status:    tailnet.Status{State: tailnet.StateReady, URL: "https://evil.example.com"},
	})
	if untrusted.State != tailnet.StateError || untrusted.URL != "" {
		t.Fatalf("expected untrusted URL rejection, got %+v", untrusted)
	}
}

func TestStatusHandlerEnforcesLocalBoundary(t *testing.T) {
	h := StatusHandler("inst-1", func() Snapshot {
		return Snapshot{Enabled: true, Supported: true, Hostname: "axv-box", Status: tailnet.Status{State: tailnet.StateDisabled}}
	})

	remoteRec := httptest.NewRecorder()
	h.ServeHTTP(remoteRec, remoteReq(t, http.MethodGet, "/api/remote/status", ""))
	if remoteRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for remote status read, got %d", remoteRec.Code)
	}

	localRec := httptest.NewRecorder()
	h.ServeHTTP(localRec, localReq(http.MethodGet, "/api/remote/status", ""))
	if localRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for local status read, got %d", localRec.Code)
	}
	var payload map[string]any
	if err := json.Unmarshal(localRec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if payload["instanceId"] != "inst-1" || payload["hostname"] != "axv-box" {
		t.Fatalf("unexpected payload: %+v", payload)
	}

	emptyHostname := StatusHandler("inst-1", func() Snapshot {
		return Snapshot{Enabled: true, Supported: true, Status: tailnet.Status{State: tailnet.StateDisabled}}
	})
	omittedRec := httptest.NewRecorder()
	emptyHostname.ServeHTTP(omittedRec, localReq(http.MethodGet, "/api/remote/status", ""))
	var omitted map[string]any
	if err := json.Unmarshal(omittedRec.Body.Bytes(), &omitted); err != nil {
		t.Fatalf("decode omitted hostname response: %v", err)
	}
	if _, exists := omitted["hostname"]; exists {
		t.Fatalf("expected empty hostname to be omitted, got %+v", omitted)
	}
}

func TestSettingsHandlerValidationAndErrorMapping(t *testing.T) {
	ctrl := &stubController{
		snapshot: Snapshot{Supported: true, Status: tailnet.Status{State: tailnet.StateStarting}},
	}
	h := SettingsHandler(ctrl)

	// Remote requests must be denied with remote_local_only.
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, remoteReq(t, http.MethodPut, "/api/remote", `{"enabled":true}`))
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for remote mutation, got %d", rec.Code)
	}

	// Missing enabled field returns 400 invalid_remote_request.
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, localReq(http.MethodPut, "/api/remote", `{}`))
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), `"invalid_remote_request"`) {
		t.Fatalf("expected 400 invalid_remote_request, got %d %s", rec.Code, rec.Body.String())
	}

	// Structured ControlError propagates status and code.
	ctrl.setErr = &ControlError{Status: http.StatusConflict, Code: "remote_config_busy", Message: "Busy"}
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, localReq(http.MethodPut, "/api/remote", `{"enabled":true}`))
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), `"remote_config_busy"`) {
		t.Fatalf("expected 409 remote_config_busy, got %d %s", rec.Code, rec.Body.String())
	}

	// Unstructured errors map to 503 remote_stopping without leaking details.
	ctrl.setErr = errors.New("secret filesystem path")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, localReq(http.MethodPut, "/api/remote", `{"enabled":false}`))
	if rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), `"remote_stopping"`) || strings.Contains(rec.Body.String(), "secret") {
		t.Fatalf("expected sanitized 503 remote_stopping, got %d %s", rec.Code, rec.Body.String())
	}

	// Valid toggle succeeds and returns sanitized ConnectionStatus.
	ctrl.setErr = nil
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, localReq(http.MethodPut, "/api/remote", `{"enabled":true}`))
	if rec.Code != http.StatusOK || ctrl.gotValue == nil || !*ctrl.gotValue {
		t.Fatalf("expected 200 enabled=true, got %d body=%s", rec.Code, rec.Body.String())
	}
}
