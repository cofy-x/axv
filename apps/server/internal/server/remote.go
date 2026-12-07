package server

import (
	"context"
	"errors"
	"net/http"
	"path/filepath"

	"github.com/cofy-x/axv/apps/server/internal/platform/diagnostics"
	"github.com/cofy-x/axv/apps/server/internal/platform/httpaccess"
	"github.com/cofy-x/axv/apps/server/internal/platform/httpx"
	"github.com/cofy-x/axv/apps/server/internal/profile"
	"github.com/cofy-x/axv/apps/server/internal/tailnet"
	"github.com/cofy-x/axv/apps/server/internal/tailnet/access"
)

// startRemote owns a second transport for the same workstation. Its failure
// remains visible through local status without taking down the local desktop.
func startRemote(ctx context.Context, home string, settings profile.Remote, handler http.Handler) (remoteService, error) {
	logger := diagnostics.FromContext(ctx).With("component", "remote")
	service, err := tailnet.Start(ctx, tailnet.Options{
		StateDir:    filepath.Join(home, "tailscale"),
		Hostname:    settings.Hostname,
		OwnerUserID: settings.OwnerUserID,
		Handler: func(endpoint tailnet.Endpoint) (http.Handler, func(), error) {
			middleware, err := access.NewMiddleware(access.MiddlewareOptions{
				Origin:         endpoint.Origin,
				OwnerUserID:    endpoint.OwnerUserID,
				WhoIs:          endpoint.WhoIs,
				AllowRoute:     remoteRoute,
				LocalOnlyRoute: remoteLocalOnlyRoute,
			})
			if err != nil {
				return nil, nil, err
			}
			return middleware.Wrap(handler), func() {
				middleware.Close()
			}, nil
		},
		Update: func(status tailnet.Status) {
			// Enrollment URLs are bearer capabilities. AXV's operational log
			// records only the state; local status provides the enrollment URL.
			logger.Info("remote.state", "state", status.State)
		},
	})
	if err != nil {
		logger.Error("remote.unavailable", err)
		return nil, err
	}
	return service, nil
}

func remoteStatusHandler(instanceID string, status func() remoteSnapshot) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !httpaccess.LocalRequest(r, false) {
			httpx.WriteError(w, http.StatusForbidden, "remote_local_only", "Check remote access on the computer running AXV.")
			return
		}
		httpx.WriteJSON(w, http.StatusOK, struct {
			InstanceID string `json:"instanceId"`
			remoteSnapshot
		}{InstanceID: instanceID, remoteSnapshot: status()})
	})
}

func remoteSettingsHandler(controller *remoteController) http.Handler {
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
			var failure *remoteControlError
			if errors.As(err, &failure) {
				httpx.WriteError(w, failure.status, failure.code, failure.message)
			} else {
				httpx.WriteError(w, http.StatusServiceUnavailable, "remote_stopping", "The remote access change could not complete. Refresh its status.")
			}
			return
		}
		httpx.WriteJSON(w, http.StatusOK, remoteConnection(controller.Status()))
	})
}
