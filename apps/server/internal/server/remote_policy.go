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
	"/api/compute",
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
