package server

import (
	"context"
	"net/http"
	"path/filepath"

	"github.com/cofy-x/axv/apps/server/internal/platform/diagnostics"
	"github.com/cofy-x/axv/apps/server/internal/profile"
	"github.com/cofy-x/axv/apps/server/internal/tailnet"
	"github.com/cofy-x/axv/apps/server/internal/tailnet/access"
	tailnethttp "github.com/cofy-x/axv/apps/server/internal/tailnet/httpapi"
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
	return tailnethttp.StatusHandler(instanceID, status)
}

func remoteSettingsHandler(controller tailnethttp.Controller) http.Handler {
	return tailnethttp.SettingsHandler(controller)
}
