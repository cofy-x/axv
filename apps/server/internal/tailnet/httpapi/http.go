// Package httpapi adapts Tailscale remote desktop controls to HTTP endpoints.
package httpapi

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"

	"github.com/cofy-x/axv/apps/server/internal/platform/httpaccess"
	"github.com/cofy-x/axv/apps/server/internal/platform/httpx"
	"github.com/cofy-x/axv/apps/server/internal/tailnet"
)

// Snapshot describes the local Tailscale remote access configuration and status.
type Snapshot struct {
	Enabled   bool   `json:"enabled"`
	Supported bool   `json:"supported"`
	Hostname  string `json:"hostname,omitempty"`
	tailnet.Status
}

// ConnectionStatus is the sanitized Tailscale summary returned on /api/connection and PUT /api/remote.
type ConnectionStatus struct {
	Enabled   bool          `json:"enabled"`
	Supported bool          `json:"supported"`
	State     tailnet.State `json:"state"`
	URL       string        `json:"url,omitempty"`
	Message   string        `json:"message,omitempty"`
}

// ControlError maps a remote transport lifecycle failure to an HTTP status and code.
type ControlError struct {
	Status  int
	Code    string
	Message string
}

func (e *ControlError) Error() string { return e.Message }

// Controller keeps Tailscale listener lifecycle ownership outside the HTTP adapter.
type Controller interface {
	Status() Snapshot
	SetEnabled(context.Context, bool) error
}

// Connection projects a local Snapshot into the browser-safe connection summary.
func Connection(status Snapshot) ConnectionStatus {
	result := ConnectionStatus{Enabled: status.Enabled, Supported: status.Supported, State: status.State}
	switch status.State {
	case tailnet.StateDisabled:
		result.Message = "AXV remote access is disabled in this profile."
	case tailnet.StateStarting:
		result.Message = "AXV remote access is starting."
	case tailnet.StateNeedsLogin:
		result.Message = "Complete Tailscale enrollment on the computer running AXV."
	case tailnet.StateNeedsHTTPS:
		result.Message = "AXV is waiting for tailnet HTTPS availability. Check Tailscale HTTPS settings."
	case tailnet.StateReady:
		if parsed, err := url.Parse(status.URL); err == nil && parsed.Scheme == "https" && parsed.User == nil && parsed.Port() == "" && strings.HasSuffix(parsed.Hostname(), ".ts.net") && parsed.RawQuery == "" && !parsed.ForceQuery && parsed.Fragment == "" && parsed.RawFragment == "" && parsed.Opaque == "" && parsed.Path == "" && parsed.RawPath == "" && parsed.Host == parsed.Hostname() && parsed.String() == status.URL {
			result.URL = parsed.String()
			if status.Error != "" {
				result.Message = "AXV remote access is available but needs attention. Check remote status locally."
			}
		} else {
			result.State = tailnet.StateError
			result.Message = "The AXV remote address could not be verified. Check remote status locally."
		}
	case tailnet.StateStopped:
		result.Message = "AXV remote access is stopped."
	case tailnet.StateError:
		result.Message = "AXV remote access needs attention. Check remote status locally."
	default:
		result.State = tailnet.StateError
		result.Message = "AXV remote status is unavailable."
	}
	return result
}

// StatusHandler serves GET /api/remote/status on the local desktop boundary.
func StatusHandler(instanceID string, status func() Snapshot) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !httpaccess.LocalRequest(r, false) {
			httpx.WriteError(w, http.StatusForbidden, "remote_local_only", "Check remote access on the computer running AXV.")
			return
		}
		httpx.WriteJSON(w, http.StatusOK, struct {
			InstanceID string `json:"instanceId"`
			Snapshot
		}{InstanceID: instanceID, Snapshot: status()})
	})
}

// SettingsHandler serves PUT /api/remote on the local desktop boundary.
func SettingsHandler(controller Controller) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !httpaccess.LocalRequest(r, true) {
			httpx.WriteError(w, http.StatusForbidden, "remote_local_only", "Change remote access on the computer running AXV.")
			return
		}
		var input struct {
			Enabled *bool `json:"enabled"`
		}
		if err := httpx.DecodeJSON(w, r, &input, httpx.DecodeOptions{MaxBytes: 4096}); err != nil || input.Enabled == nil {
			httpx.WriteError(w, http.StatusBadRequest, "invalid_remote_request", "Provide only an enabled boolean to change remote access.")
			return
		}
		if err := controller.SetEnabled(r.Context(), *input.Enabled); err != nil {
			var failure *ControlError
			if errors.As(err, &failure) {
				httpx.WriteError(w, failure.Status, failure.Code, failure.Message)
			} else {
				httpx.WriteError(w, http.StatusServiceUnavailable, "remote_stopping", "The remote access change could not complete. Refresh its status.")
			}
			return
		}
		httpx.WriteJSON(w, http.StatusOK, Connection(controller.Status()))
	})
}
