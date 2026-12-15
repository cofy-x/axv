package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"

	computehttpapi "github.com/cofy-x/axv/apps/server/internal/compute/httpapi"
	"github.com/cofy-x/axv/apps/server/internal/platform/httpaccess"
	"github.com/cofy-x/axv/apps/server/internal/tailnet/access"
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
		{name: "app install local only", method: http.MethodPost, path: "/api/apps/install", want: remoteAccessLocalOnly},
		{name: "app inspect local only", method: http.MethodPost, path: "/api/apps/inspect", want: remoteAccessLocalOnly},
		{name: "app rpc allowed", method: http.MethodPost, path: "/api/apps/local.demo/sessions/sess1/rpc", want: remoteAccessAllowed},
		{name: "app renew allowed", method: http.MethodPost, path: "/api/apps/local.demo/sessions/sess1/renew", want: remoteAccessAllowed},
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

// Patterns without a method are the private host's method-independent mounts.
var remoteRouteInventory = map[string]remoteAccessLevel{
	"GET /api/compute/environment":                                           remoteAccessAllowed,
	"GET /api/compute/images":                                                remoteAccessAllowed,
	"POST /api/compute/images":                                               remoteAccessAllowed,
	"POST /api/compute/images/import":                                        remoteAccessAllowed,
	"POST /api/compute/images/{id}/delete":                                   remoteAccessAllowed,
	"GET /api/compute/info":                                                  remoteAccessAllowed,
	"GET /api/compute/machines":                                              remoteAccessAllowed,
	"POST /api/compute/machines":                                             remoteAccessAllowed,
	"GET /api/compute/machines/{id}":                                         remoteAccessAllowed,
	"PATCH /api/compute/machines/{id}":                                       remoteAccessAllowed,
	"POST /api/compute/machines/{id}/actions":                                remoteAccessAllowed,
	"/api/compute/machines/{id}/guest/{path...}":                             remoteAccessAllowed,
	"GET /api/compute/machines/{id}/network":                                 remoteAccessAllowed,
	"GET /api/compute/machines/{id}/ssh":                                     remoteAccessLocalOnly,
	"GET /api/compute/machines/{id}/ssh/attach":                              remoteAccessLocalOnly,
	"POST /api/compute/machines/{id}/ssh/clients":                            remoteAccessLocalOnly,
	"GET /api/compute/operations":                                            remoteAccessAllowed,
	"GET /api/compute/operations/by-request/{requestId}":                     remoteAccessAllowed,
	"GET /api/compute/operations/{id}":                                       remoteAccessAllowed,
	"GET /api/compute/preparation/check":                                     remoteAccessLocalOnly,
	"POST /api/compute/preparation/disconnect":                               remoteAccessLocalOnly,
	"GET /api/compute/preparation/guest-versions":                            remoteAccessLocalOnly,
	"POST /api/compute/preparation/jobs":                                     remoteAccessLocalOnly,
	"GET /api/compute/preparation/jobs/{id}":                                 remoteAccessLocalOnly,
	"POST /api/compute/preparation/jobs/{id}/cancel":                         remoteAccessLocalOnly,
	"POST /api/compute/preparation/jobs/{id}/retry":                          remoteAccessLocalOnly,
	"GET /api/compute/preparation/lima-shell":                                remoteAccessLocalOnly,
	"POST /api/compute/preparation/plan":                                     remoteAccessLocalOnly,
	"GET /api/compute/project-backups":                                       remoteAccessAllowed,
	"POST /api/compute/project-backups/{id}/bind":                            remoteAccessAllowed,
	"POST /api/compute/project-backups/{id}/restore":                         remoteAccessAllowed,
	"/api/compute/project-preview":                                           remoteAccessLocalOnly,
	"GET /api/compute/projects":                                              remoteAccessAllowed,
	"POST /api/compute/projects":                                             remoteAccessAllowed,
	"GET /api/compute/projects/{id}":                                         remoteAccessAllowed,
	"POST /api/compute/projects/{id}/backups":                                remoteAccessAllowed,
	"GET /api/compute/projects/{id}/binding":                                 remoteAccessAllowed,
	"POST /api/compute/projects/{id}/delete":                                 remoteAccessAllowed,
	"POST /api/compute/projects/{id}/files/list":                             remoteAccessAllowed,
	"POST /api/compute/projects/{id}/files/mkdir":                            remoteAccessAllowed,
	"POST /api/compute/projects/{id}/files/read":                             remoteAccessAllowed,
	"POST /api/compute/projects/{id}/files/write":                            remoteAccessAllowed,
	"GET /api/compute/projects/{id}/github":                                  remoteAccessAllowed,
	"POST /api/compute/projects/{id}/github/associate":                       remoteAccessAllowed,
	"POST /api/compute/projects/{id}/github/clear":                           remoteAccessAllowed,
	"POST /api/compute/projects/{id}/github/diff":                            remoteAccessAllowed,
	"POST /api/compute/projects/{id}/github/git":                             remoteAccessAllowed,
	"POST /api/compute/projects/{id}/github/refresh":                         remoteAccessAllowed,
	"POST /api/compute/projects/{id}/github/review":                          remoteAccessAllowed,
	"POST /api/compute/projects/{id}/github/workspace":                       remoteAccessAllowed,
	"POST /api/compute/projects/{id}/initializations/{requestId}/finish":     remoteAccessAllowed,
	"POST /api/compute/projects/{id}/initialize":                             remoteAccessAllowed,
	"GET /api/compute/projects/{id}/task-requests/{request}":                 remoteAccessAllowed,
	"GET /api/compute/projects/{id}/tasks":                                   remoteAccessAllowed,
	"POST /api/compute/projects/{id}/tasks":                                  remoteAccessAllowed,
	"GET /api/compute/projects/{id}/tasks/{task}":                            remoteAccessAllowed,
	"POST /api/compute/projects/{id}/tasks/{task}/attempts/{attempt}/cancel": remoteAccessAllowed,
	"GET /api/compute/projects/{id}/tasks/{task}/attempts/{attempt}/logs":    remoteAccessAllowed,
	"GET /api/compute/projects/{id}/tasks/{task}/attempts/{attempt}/status":  remoteAccessAllowed,
	"POST /api/compute/projects/{id}/tasks/{task}/retry":                     remoteAccessAllowed,
	"GET /api/compute/runtime":                                               remoteAccessAllowed,
	"GET /api/compute/task-events":                                           remoteAccessAllowed,
	"GET /api/compute/volumes":                                               remoteAccessAllowed,
	"POST /api/compute/volumes":                                              remoteAccessAllowed,
	"POST /api/compute/volumes/{id}/actions":                                 remoteAccessAllowed,
	"POST /api/compute/volumes/{id}/delete":                                  remoteAccessAllowed,
	"GET /api/github-review":                                                 remoteAccessAllowed,
	"POST /api/github-review/approve-comparison-scenario":                    remoteAccessLocalOnly,
	"POST /api/github-review/candidate":                                      remoteAccessAllowed,
	"POST /api/github-review/candidate-comparison":                           remoteAccessAllowed,
	"GET /api/github-review/candidate-comparison/{id}":                       remoteAccessAllowed,
	"POST /api/github-review/candidate-draft":                                remoteAccessAllowed,
	"POST /api/github-review/candidate-draft-reviewed":                       remoteAccessAllowed,
	"POST /api/github-review/candidate-followup":                             remoteAccessAllowed,
	"PUT /api/github-review/config":                                          remoteAccessLocalOnly,
	"POST /api/github-review/confirm-test-recommendation":                    remoteAccessAllowed,
	"POST /api/github-review/connect/codex":                                  remoteAccessLocalOnly,
	"POST /api/github-review/connect/github":                                 remoteAccessLocalOnly,
	"POST /api/github-review/disconnect/codex":                               remoteAccessLocalOnly,
	"POST /api/github-review/disconnect/github":                              remoteAccessLocalOnly,
	"GET /api/github-review/inbox":                                           remoteAccessAllowed,
	"GET /api/github-review/job":                                             remoteAccessAllowed,
	"POST /api/github-review/refresh-checks":                                 remoteAccessAllowed,
	"POST /api/github-review/retry":                                          remoteAccessAllowed,
	"POST /api/github-review/retry-test":                                     remoteAccessAllowed,
	"POST /api/github-review/review-latest":                                  remoteAccessAllowed,
	"POST /api/github-review/review-pr":                                      remoteAccessAllowed,
	"POST /api/github-review/run":                                            remoteAccessAllowed,
	"GET /api/github-review/vm-readiness":                                    remoteAccessAllowed,
	"GET /api/apps":                                                          remoteAccessAllowed,
	"GET /api/apps/events":                                                   remoteAccessAllowed,
	"POST /api/apps/inspect":                                                 remoteAccessLocalOnly,
	"POST /api/apps/install":                                                 remoteAccessLocalOnly,
	"POST /api/apps/services":                                                remoteAccessLocalOnly,
	"PUT /api/apps/{id}":                                                     remoteAccessLocalOnly,
	"DELETE /api/apps/{id}":                                                  remoteAccessLocalOnly,
	"POST /api/apps/{id}/launch":                                             remoteAccessAllowed,
	"GET /api/apps/{id}/data":                                                remoteAccessAllowed,
	"DELETE /api/apps/{id}/data":                                             remoteAccessLocalOnly,
	"GET /api/apps/{id}/icon/{storeId}/{digest}":                             remoteAccessAllowed,
	"POST /api/apps/{id}/sessions":                                           remoteAccessAllowed,
	"POST /api/apps/{id}/sessions/{session}/renew":                           remoteAccessAllowed,
	"POST /api/apps/{id}/sessions/{session}/rpc":                             remoteAccessAllowed,
	"DELETE /api/apps/{id}/sessions/{session}":                               remoteAccessAllowed,
	"GET /app-bundle/{token}/{path...}":                                      remoteAccessAllowed,
	"HEAD /app-bundle/{token}/{path...}":                                     remoteAccessAllowed,
	"GET /api/cloudflare/config":                                             remoteAccessLocalOnly,
	"PUT /api/cloudflare/config":                                             remoteAccessLocalOnly,
	"PUT /api/cloudflare/token":                                              remoteAccessLocalOnly,
	"POST /api/cloudflare/wizard":                                            remoteAccessLocalOnly,
	"GET /api/cloudflare/health":                                             remoteAccessAllowed,
	"GET /api/cloudflare/traffic":                                            remoteAccessAllowed,
	"GET /api/cloudflare/capabilities":                                       remoteAccessAllowed,
}

func TestRemoteRouteInventoryTransports(t *testing.T) {
	const tailOrigin = "https://workstation.example.ts.net"
	tailnet, err := access.NewMiddleware(access.MiddlewareOptions{
		Origin: tailOrigin, OwnerUserID: "123",
		WhoIs: func(context.Context, string) (access.Identity, error) {
			return access.Identity{UserID: "123", NodeID: "peer"}, nil
		},
		AllowRoute: remoteRoute, LocalOnlyRoute: remoteLocalOnlyRoute,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer tailnet.Close()
	tailHandler := tailnet.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !httpaccess.AllowRequest(r, true) {
			t.Error("admitted request is missing the remote owner grant")
		}
		w.WriteHeader(http.StatusNoContent)
	}))

	check := func(t *testing.T, method, path string, want remoteAccessLevel) {
		t.Helper()
		req := httptest.NewRequest(method, tailOrigin+path, nil)
		req.RemoteAddr = "100.64.1.2:12345"
		req.Header.Set("Origin", tailOrigin)
		rec := httptest.NewRecorder()
		tailHandler.ServeHTTP(rec, req)
		wantStatus := map[remoteAccessLevel]int{
			remoteAccessDenied: http.StatusNotFound, remoteAccessLocalOnly: http.StatusForbidden, remoteAccessAllowed: http.StatusNoContent,
		}[want]
		if rec.Code != wantStatus {
			t.Errorf("Tailscale %s %s = %d, want %d: %s", method, path, rec.Code, wantStatus, rec.Body)
		}

		// Exercise the callbacks used by the Cloudflare ingress with an owner
		// request on its actual HTTP loopback hop after Access authentication.
		const tunnelOrigin = "https://axv.example.com"
		req = httptest.NewRequest(method, "http://axv.example.com"+path, nil)
		req.RemoteAddr = "127.0.0.1:12345"
		req.Header.Set("Origin", tunnelOrigin)
		req, err := httpaccess.WithAuthenticatedTunnel(req, tunnelOrigin)
		if err != nil {
			t.Fatal(err)
		}
		if remoteLocalOnlyRoute(req) != (want == remoteAccessLocalOnly) || remoteRoute(req) != (want == remoteAccessAllowed) {
			t.Errorf("Cloudflare %s %s = %v, want %v", method, path, evaluateRemoteAccess(req), want)
		}
	}

	param := regexp.MustCompile(`\{[^}]+\}`)
	for pattern, level := range remoteRouteInventory {
		t.Run(pattern, func(t *testing.T) {
			method, path, fixedMethod := strings.Cut(pattern, " ")
			if !fixedMethod {
				path = pattern
			}
			concrete := func(guestPath string) string {
				return param.ReplaceAllString(strings.ReplaceAll(path, "{path...}", guestPath), "example")
			}
			if fixedMethod {
				check(t, method, concrete(""), level)
			} else {
				check(t, http.MethodGet, concrete("health"), level)
				check(t, http.MethodPost, concrete("exec"), level)
			}
		})
	}
	for _, path := range []string{"/api/future", "/v1/future", "/v1/machines", "/api/compute/future", "/api/compute/prepare/plan", "/api/github-review/future"} {
		check(t, http.MethodGet, path, remoteAccessDenied)
		check(t, http.MethodPost, path, remoteAccessDenied)
	}
	check(t, http.MethodPost, "/api/compute/environment", remoteAccessDenied)
	check(t, http.MethodDelete, "/api/compute/machines", remoteAccessDenied)
	check(t, http.MethodGet, "/api/compute/projects/example/files/write", remoteAccessDenied)
}

func TestComputeRemotePolicyCoversAllRegisteredRoutes(t *testing.T) {
	param := regexp.MustCompile(`\{[^}]+\}`)
	registered := make(map[string]bool)
	for _, raw := range computehttpapi.RegisteredRoutePatterns() {
		mapped := strings.Replace(raw, "/v1/", "/api/compute/", 1)
		registered[mapped] = true

		method, path, fixedMethod := strings.Cut(mapped, " ")
		if !fixedMethod {
			method = http.MethodGet
			path = mapped
		}
		concrete := param.ReplaceAllString(strings.ReplaceAll(path, "{path...}", "health"), "example")
		req := httptest.NewRequest(method, concrete, nil)
		if got := evaluateRemoteAccess(req); got == remoteAccessDenied {
			t.Errorf("registered compute route %q evaluates to remoteAccessDenied; classify it in computeRemoteRoutes", raw)
		}
	}
	// Gateway-owned endpoints not registered in compute/httpapi.
	registered["GET /api/compute/environment"] = true

	for pattern := range remoteRouteInventory {
		if strings.Contains(pattern, "/api/compute/") && !strings.Contains(pattern, "/api/compute/preparation/") {
			if !registered[pattern] {
				t.Errorf("remote policy inventory route %q is not registered by compute/httpapi", pattern)
			}
		}
	}
}
