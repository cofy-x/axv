package server

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestEvaluateRemoteAccessDefaultsAndBoundaries(t *testing.T) {
	tests := []struct {
		name   string
		method string
		path   string
		want   remoteAccessLevel
	}{
		{name: "desktop index allowed", method: http.MethodGet, path: "/", want: remoteAccessAllowed},
		{name: "desktop post denied", method: http.MethodPost, path: "/unknown", want: remoteAccessDenied},
		{name: "guest v1 private", method: http.MethodGet, path: "/v1/health", want: remoteAccessDenied},
		{name: "unknown api defaults deny", method: http.MethodGet, path: "/api/future/feature", want: remoteAccessDenied},
		{name: "preparation local only overrides compute", method: http.MethodPost, path: "/api/compute/preparation/plan", want: remoteAccessLocalOnly},
		{name: "compute allowed", method: http.MethodGet, path: "/api/compute/machines", want: remoteAccessAllowed},
		{name: "doctor local only", method: http.MethodGet, path: "/api/doctor", want: remoteAccessLocalOnly},
		{name: "remote settings local only", method: http.MethodPut, path: "/api/remote", want: remoteAccessLocalOnly},
		{name: "cloudflare health allowed", method: http.MethodGet, path: "/api/cloudflare/health", want: remoteAccessAllowed},
		{name: "cloudflare health post local only", method: http.MethodPost, path: "/api/cloudflare/health", want: remoteAccessLocalOnly},
		{name: "cloudflare config local only", method: http.MethodGet, path: "/api/cloudflare/config", want: remoteAccessLocalOnly},
		{name: "notification config local only", method: http.MethodPost, path: "/api/notifications/config", want: remoteAccessLocalOnly},
		{name: "notification event id allowed", method: http.MethodGet, path: "/api/notifications/" + strings.Repeat("a", 32), want: remoteAccessAllowed},
		{name: "notification invalid id denied", method: http.MethodGet, path: "/api/notifications/extra", want: remoteAccessDenied},
		{name: "extension install local only", method: http.MethodPost, path: "/api/extensions/install", want: remoteAccessLocalOnly},
		{name: "extension rpc allowed", method: http.MethodPost, path: "/api/extensions/ext1/sessions/sess1/rpc", want: remoteAccessAllowed},
		{name: "github review config local only", method: http.MethodPut, path: "/api/github-review/config", want: remoteAccessLocalOnly},
		{name: "github review inbox allowed", method: http.MethodGet, path: "/api/github-review/inbox", want: remoteAccessAllowed},
		{name: "github review nested comparison denied", method: http.MethodGet, path: "/api/github-review/candidate-comparison/id/extra", want: remoteAccessDenied},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(tc.method, tc.path, nil)
			if got := evaluateRemoteAccess(req); got != tc.want {
				t.Fatalf("evaluateRemoteAccess(%s %s) = %d, want %d", tc.method, tc.path, got, tc.want)
			}
			if got := remoteLocalOnlyRoute(req); got != (tc.want == remoteAccessLocalOnly) {
				t.Fatalf("remoteLocalOnlyRoute(%s %s) = %v", tc.method, tc.path, got)
			}
			if got := remoteRoute(req); got != (tc.want == remoteAccessAllowed) {
				t.Fatalf("remoteRoute(%s %s) = %v", tc.method, tc.path, got)
			}
		})
	}
}
