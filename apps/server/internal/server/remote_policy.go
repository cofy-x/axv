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
	{prefix: "/api/doctor", evaluate: alwaysLocalOnly},
	{prefix: "/api/github-review", evaluate: evaluateGitHubReviewPolicy},
	{prefix: "/api/notifications", evaluate: evaluateNotificationPolicy},
	{prefix: "/api/extensions", evaluate: evaluateExtensionPolicy},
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

func evaluateComputePolicy(r *http.Request) remoteAccessLevel {
	handler, _ := computeRemoteRoutes.Handler(r)
	if level, ok := handler.(remoteAccessLevel); ok {
		return level
	}
	return remoteAccessDenied
}

func evaluateCloudflarePolicy(r *http.Request) remoteAccessLevel {
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		switch r.URL.Path {
		case "/api/cloudflare/health", "/api/cloudflare/traffic", "/api/cloudflare/capabilities":
			return remoteAccessAllowed
		}
	}
	return remoteAccessLocalOnly
}

func evaluateExtensionPolicy(r *http.Request) remoteAccessLevel {
	parts := strings.Split(strings.TrimPrefix(r.URL.Path, "/api/extensions"), "/")
	if r.URL.Path == "/api/extensions/install" ||
		(len(parts) == 2 && (r.Method == http.MethodPut || r.Method == http.MethodDelete)) ||
		(len(parts) == 3 && parts[2] == "data" && r.Method == http.MethodDelete) {
		return remoteAccessLocalOnly
	}
	if r.URL.Path == "/api/extensions" {
		if r.Method == http.MethodGet || r.Method == http.MethodHead {
			return remoteAccessAllowed
		}
		return remoteAccessDenied
	}
	if len(parts) < 3 || parts[0] != "" || parts[1] == "" {
		return remoteAccessDenied
	}
	switch {
	case len(parts) == 3 && parts[2] == "data":
		if r.Method == http.MethodGet || r.Method == http.MethodHead {
			return remoteAccessAllowed
		}
	case len(parts) == 5 && parts[2] == "content" && parts[3] != "" && parts[4] != "":
		if r.Method == http.MethodGet || r.Method == http.MethodHead {
			return remoteAccessAllowed
		}
	case len(parts) == 3 && parts[2] == "sessions":
		if r.Method == http.MethodPost {
			return remoteAccessAllowed
		}
	case len(parts) == 4 && parts[2] == "sessions" && parts[3] != "":
		if r.Method == http.MethodDelete {
			return remoteAccessAllowed
		}
	case len(parts) == 5 && parts[2] == "sessions" && parts[3] != "" && parts[4] == "rpc":
		if r.Method == http.MethodPost {
			return remoteAccessAllowed
		}
	}
	return remoteAccessDenied
}

func evaluateNotificationPolicy(r *http.Request) remoteAccessLevel {
	path := strings.TrimPrefix(r.URL.Path, "/api/notifications")
	if r.Method == http.MethodPost {
		switch path {
		case "/config", "/test", "/disable", "/push/rotate":
			return remoteAccessLocalOnly
		case "/push/prepare", "/push/subscribe", "/push/test", "/push/disable", "/push/unsubscribe":
			return remoteAccessAllowed
		}
		return remoteAccessDenied
	}
	if r.Method != http.MethodGet {
		return remoteAccessDenied
	}
	if path == "" || path == "/push" {
		return remoteAccessAllowed
	}
	// Only opaque event IDs are admitted, not future API subfamilies.
	id := strings.TrimPrefix(path, "/")
	if len(id) != 32 || path != "/"+id {
		return remoteAccessDenied
	}
	for _, c := range id {
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f') {
			return remoteAccessDenied
		}
	}
	return remoteAccessAllowed
}

func evaluateGitHubReviewPolicy(r *http.Request) remoteAccessLevel {
	path := strings.TrimPrefix(r.URL.Path, "/api/github-review")
	switch {
	case r.Method == http.MethodPut && path == "/config":
		return remoteAccessLocalOnly
	case r.Method == http.MethodPost && (strings.HasPrefix(path, "/connect/") || strings.HasPrefix(path, "/disconnect/") || path == "/approve-comparison-scenario"):
		return remoteAccessLocalOnly
	}
	if r.Method == http.MethodGet {
		switch {
		case path == "", path == "/inbox", path == "/job", path == "/vm-readiness":
			return remoteAccessAllowed
		case strings.HasPrefix(path, "/candidate-comparison/") && len(path) > len("/candidate-comparison/"):
			if !strings.Contains(strings.TrimPrefix(path, "/candidate-comparison/"), "/") {
				return remoteAccessAllowed
			}
		}
		return remoteAccessDenied
	}
	if r.Method == http.MethodPost {
		switch path {
		case "/run", "/review-pr", "/review-latest", "/retry", "/refresh-checks",
			"/retry-test", "/confirm-test-recommendation",
			"/candidate", "/candidate-followup", "/candidate-draft", "/candidate-draft-reviewed",
			"/candidate-comparison":
			return remoteAccessAllowed
		}
	}
	return remoteAccessDenied
}

func pathWithin(path, prefix string) bool {
	return path == prefix || strings.HasPrefix(path, prefix+"/")
}
