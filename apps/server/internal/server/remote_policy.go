package server

import (
	"net/http"
	"strings"
)

type remoteAccessLevel int

const (
	remoteAccessDenied remoteAccessLevel = iota
	remoteAccessLocalOnly
	remoteAccessAllowed
)

type remotePolicyRule struct {
	prefix   string
	evaluate func(*http.Request) remoteAccessLevel
}

var remoteAllowlistedAPIPrefixes = []string{
	"/api/health",
	"/api/bootstrap",
	"/api/connection",
	"/api/preferences",
	"/api/layout",
	"/api/terminal",
	"/api/projects",
	"/api/host/directories",
	"/api/host/codex",
	"/api/project-previews",
	"/api/cloudflare-publications",
}

// remoteAPIPolicies declares every API family exposed on remote transports.
// Unmatched /api routes default to remoteAccessDenied so new endpoints remain
// private until explicitly opted in. Order matters where prefixes overlap
// (for example /api/compute/preparation before /api/compute).
var remoteAPIPolicies = []remotePolicyRule{
	{prefix: "/api/remote", evaluate: alwaysLocalOnly},
	{prefix: "/api/compute/preparation", evaluate: alwaysLocalOnly},
	{prefix: "/api/compute", evaluate: evaluateComputePolicy},
	{prefix: "/api/workflows", evaluate: alwaysLocalOnly},
	{prefix: "/api/doctor", evaluate: alwaysLocalOnly},
	{prefix: "/api/gc", evaluate: alwaysLocalOnly},
	{prefix: "/api/github-review", evaluate: evaluateGitHubReviewPolicy},
	{prefix: "/api/notifications", evaluate: evaluateNotificationPolicy},
	{prefix: "/api/apps", evaluate: evaluateAppsPolicy},
	{prefix: "/api/cloudflare", evaluate: evaluateCloudflarePolicy},
}

func alwaysLocalOnly(*http.Request) remoteAccessLevel {
	return remoteAccessLocalOnly
}

func remoteLocalOnlyRoute(r *http.Request) bool {
	return evaluateRemoteAccess(r) == remoteAccessLocalOnly
}

// Keep new API families private until their owner explicitly opts them into the
// remote transport. Feature-level identifiers and mutation guards still apply.
func remoteRoute(r *http.Request) bool {
	return evaluateRemoteAccess(r) == remoteAccessAllowed
}

func evaluateRemoteAccess(r *http.Request) remoteAccessLevel {
	if pathWithin(r.URL.Path, "/v1") {
		return remoteAccessDenied
	}
	if !pathWithin(r.URL.Path, "/api") {
		if r.Method == http.MethodGet || r.Method == http.MethodHead {
			return remoteAccessAllowed
		}
		return remoteAccessDenied
	}
	for _, rule := range remoteAPIPolicies {
		if pathWithin(r.URL.Path, rule.prefix) {
			return rule.evaluate(r)
		}
	}
	for _, prefix := range remoteAllowlistedAPIPrefixes {
		if pathWithin(r.URL.Path, prefix) {
			return remoteAccessAllowed
		}
	}
	return remoteAccessDenied
}

// The browser gateway forwards compute requests to /v1 on the private host
// socket. Admit only reviewed registrations, including its guest proxy mount.
var computeRemoteRoutes = func() *http.ServeMux {
	mux := http.NewServeMux()
	for _, pattern := range []string{
		// Remote desktops use the environment summary for Compute and Cloudflare publishing.
		"GET /api/compute/environment",
		"GET /api/compute/images",
		"POST /api/compute/images",
		"POST /api/compute/images/import",
		"POST /api/compute/images/{id}/delete",
		"GET /api/compute/info",
		"GET /api/compute/machines",
		"POST /api/compute/machines",
		"GET /api/compute/machines/{id}",
		"PATCH /api/compute/machines/{id}",
		"POST /api/compute/machines/{id}/actions",
		"/api/compute/machines/{id}/guest/{path...}",
		"GET /api/compute/machines/{id}/network",
		"GET /api/compute/operations",
		"GET /api/compute/operations/by-request/{requestId}",
		"GET /api/compute/operations/{id}",
		"GET /api/compute/project-backups",
		"POST /api/compute/project-backups/{id}/bind",
		"POST /api/compute/project-backups/{id}/restore",
		"GET /api/compute/projects",
		"POST /api/compute/projects",
		"GET /api/compute/projects/{id}",
		"POST /api/compute/projects/{id}/backups",
		"GET /api/compute/projects/{id}/binding",
		"POST /api/compute/projects/{id}/delete",
		"POST /api/compute/projects/{id}/files/list",
		"POST /api/compute/projects/{id}/files/mkdir",
		"POST /api/compute/projects/{id}/files/read",
		"POST /api/compute/projects/{id}/files/write",
		"GET /api/compute/projects/{id}/github",
		"POST /api/compute/projects/{id}/github/associate",
		"POST /api/compute/projects/{id}/github/clear",
		"POST /api/compute/projects/{id}/github/diff",
		"POST /api/compute/projects/{id}/github/git",
		"POST /api/compute/projects/{id}/github/refresh",
		"POST /api/compute/projects/{id}/github/review",
		"POST /api/compute/projects/{id}/github/workspace",
		"POST /api/compute/projects/{id}/initializations/{requestId}/finish",
		"POST /api/compute/projects/{id}/initialize",
		"GET /api/compute/projects/{id}/task-requests/{request}",
		"POST /api/compute/projects/{id}/tasks",
		"GET /api/compute/projects/{id}/tasks",
		"GET /api/compute/projects/{id}/tasks/{task}",
		"POST /api/compute/projects/{id}/tasks/{task}/attempts/{attempt}/cancel",
		"GET /api/compute/projects/{id}/tasks/{task}/attempts/{attempt}/logs",
		"GET /api/compute/projects/{id}/tasks/{task}/attempts/{attempt}/status",
		"POST /api/compute/projects/{id}/tasks/{task}/retry",
		"GET /api/compute/runtime",
		"GET /api/compute/task-events",
		"GET /api/compute/volumes",
		"POST /api/compute/volumes",
		"POST /api/compute/volumes/{id}/actions",
		"POST /api/compute/volumes/{id}/delete",
	} {
		mux.Handle(pattern, remoteAccessAllowed)
	}
	// SSH and raw preview forwarding belong to the private host socket.
	for _, pattern := range []string{
		"/api/compute/project-preview",
		"GET /api/compute/machines/{id}/ssh",
		"GET /api/compute/machines/{id}/ssh/attach",
		"POST /api/compute/machines/{id}/ssh/clients",
	} {
		mux.Handle(pattern, remoteAccessLocalOnly)
	}
	return mux
}()

// The mux is used only for lookup. Redirects and method mismatches have no
// access level and are denied.
func (remoteAccessLevel) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	http.NotFound(w, r)
}

func evaluateMuxPolicy(mux *http.ServeMux, r *http.Request) remoteAccessLevel {
	handler, _ := mux.Handler(r)
	if level, ok := handler.(remoteAccessLevel); ok {
		return level
	}
	return remoteAccessDenied
}

func evaluateComputePolicy(r *http.Request) remoteAccessLevel {
	return evaluateMuxPolicy(computeRemoteRoutes, r)
}

var cloudflareRemoteRoutes = func() *http.ServeMux {
	mux := http.NewServeMux()
	for _, pattern := range []string{
		"GET /api/cloudflare/health",
		"GET /api/cloudflare/traffic",
		"GET /api/cloudflare/capabilities",
	} {
		mux.Handle(pattern, remoteAccessAllowed)
	}
	return mux
}()

func evaluateCloudflarePolicy(r *http.Request) remoteAccessLevel {
	if level := evaluateMuxPolicy(cloudflareRemoteRoutes, r); level != remoteAccessDenied {
		return level
	}
	return remoteAccessLocalOnly
}

var appsRemoteRoutes = func() *http.ServeMux {
	mux := http.NewServeMux()
	for _, pattern := range []string{
		"GET /api/apps",
		"GET /api/apps/events",
		"POST /api/apps/{id}/launch",
		"GET /api/apps/{id}/data",
		"GET /api/apps/{id}/icon/{storeId}/{digest}",
		"POST /api/apps/{id}/sessions",
		"POST /api/apps/{id}/sessions/{session}/renew",
		"DELETE /api/apps/{id}/sessions/{session}",
		"POST /api/apps/{id}/sessions/{session}/rpc",
	} {
		mux.Handle(pattern, remoteAccessAllowed)
	}
	for _, pattern := range []string{
		"POST /api/apps/inspect",
		"POST /api/apps/install",
		"POST /api/apps/services",
		"PUT /api/apps/{id}",
		"DELETE /api/apps/{id}",
		"DELETE /api/apps/{id}/data",
	} {
		mux.Handle(pattern, remoteAccessLocalOnly)
	}
	return mux
}()

func evaluateAppsPolicy(r *http.Request) remoteAccessLevel {
	if r.URL.Path == "/api/apps/install" || r.URL.Path == "/api/apps/inspect" || r.URL.Path == "/api/apps/services" {
		return remoteAccessLocalOnly
	}
	return evaluateMuxPolicy(appsRemoteRoutes, r)
}

var notificationRemoteRoutes = func() *http.ServeMux {
	mux := http.NewServeMux()
	for _, pattern := range []string{
		"GET /api/notifications",
		"GET /api/notifications/push",
		"POST /api/notifications/push/prepare",
		"POST /api/notifications/push/subscribe",
		"POST /api/notifications/push/test",
		"POST /api/notifications/push/disable",
		"POST /api/notifications/push/unsubscribe",
	} {
		mux.Handle(pattern, remoteAccessAllowed)
	}
	for _, pattern := range []string{
		"POST /api/notifications/config",
		"POST /api/notifications/test",
		"POST /api/notifications/disable",
		"POST /api/notifications/push/rotate",
	} {
		mux.Handle(pattern, remoteAccessLocalOnly)
	}
	return mux
}()

func evaluateNotificationPolicy(r *http.Request) remoteAccessLevel {
	// Keep HEAD denied on /api/notifications* to match existing handler contract.
	if r.Method == http.MethodHead {
		return remoteAccessDenied
	}
	if level := evaluateMuxPolicy(notificationRemoteRoutes, r); level != remoteAccessDenied {
		return level
	}
	if r.Method != http.MethodGet {
		return remoteAccessDenied
	}
	// Only opaque 32-hex event IDs are admitted, not future API subfamilies.
	id, ok := strings.CutPrefix(r.URL.Path, "/api/notifications/")
	if !ok || len(id) != 32 {
		return remoteAccessDenied
	}
	for _, c := range id {
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f') {
			return remoteAccessDenied
		}
	}
	return remoteAccessAllowed
}

var githubReviewRemoteRoutes = func() *http.ServeMux {
	mux := http.NewServeMux()
	for _, pattern := range []string{
		"GET /api/github-review",
		"GET /api/github-review/inbox",
		"GET /api/github-review/job",
		"GET /api/github-review/vm-readiness",
		"GET /api/github-review/candidate-comparison/{id}",
		"POST /api/github-review/run",
		"POST /api/github-review/review-pr",
		"POST /api/github-review/review-latest",
		"POST /api/github-review/retry",
		"POST /api/github-review/refresh-checks",
		"POST /api/github-review/retry-test",
		"POST /api/github-review/confirm-test-recommendation",
		"POST /api/github-review/candidate",
		"POST /api/github-review/candidate-followup",
		"POST /api/github-review/candidate-draft",
		"POST /api/github-review/candidate-draft-reviewed",
		"POST /api/github-review/candidate-comparison",
	} {
		mux.Handle(pattern, remoteAccessAllowed)
	}
	for _, pattern := range []string{
		"PUT /api/github-review/config",
		"POST /api/github-review/connect/{provider...}",
		"POST /api/github-review/disconnect/{provider...}",
		"POST /api/github-review/approve-comparison-scenario",
	} {
		mux.Handle(pattern, remoteAccessLocalOnly)
	}
	return mux
}()

func evaluateGitHubReviewPolicy(r *http.Request) remoteAccessLevel {
	if r.Method == http.MethodHead {
		return remoteAccessDenied
	}
	return evaluateMuxPolicy(githubReviewRemoteRoutes, r)
}

func pathWithin(path, prefix string) bool {
	return path == prefix || strings.HasPrefix(path, prefix+"/")
}
