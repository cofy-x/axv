package server

import (
	"context"
	"net/http"
	"runtime"

	"github.com/cofy-x/axv/apps/server/internal/platform/diagnostics"
	"github.com/cofy-x/axv/apps/server/internal/profile"
	"github.com/cofy-x/axv/apps/server/internal/tailnet"
	tailnethttp "github.com/cofy-x/axv/apps/server/internal/tailnet/httpapi"
)

type remoteService interface {
	Status() tailnet.Status
	Close() error
}

type remoteStarter func(context.Context, profile.Remote) (remoteService, error)

type remoteSnapshot = tailnethttp.Snapshot

type remoteControlError = tailnethttp.ControlError

// remoteController owns mutable profile settings and one optional transport.
// Serial transitions finish closing the previous node before starting another;
// the shared workstation services retain their own independent lifetimes.
type remoteController struct {
	*transportLifecycle[remoteService, tailnet.Status, profile.Remote]
	supported bool
	hostname  string
	start     remoteStarter
}

func newRemoteController(ctx context.Context, home string, handler http.Handler) *remoteController {
	return newRemoteControllerWithStarter(ctx, home, runtime.GOOS == "linux" || runtime.GOOS == "darwin", func(ctx context.Context, settings profile.Remote) (remoteService, error) {
		return startRemote(ctx, home, settings, handler)
	})
}

func newRemoteControllerWithStarter(ctx context.Context, home string, supported bool, start remoteStarter) *remoteController {
	c := &remoteController{supported: supported, start: start}
	c.transportLifecycle = newTransportLifecycle(ctx, home, tailnet.Status{State: tailnet.StateDisabled}, transportHooks[remoteService, tailnet.Status, profile.Remote]{
		name: "remote",
		start: func(ctx context.Context, settings profile.Remote) (remoteService, error) {
			return c.start(ctx, settings)
		},
		saveEnabled:      profile.SaveRemoteEnabled,
		startFailedEvent: "remote.unavailable",
		onSaved: func(settings profile.Remote) {
			c.hostname = settings.Hostname
		},
		isHealthy: func(status tailnet.Status) bool {
			return status.State != tailnet.StateError && status.State != tailnet.StateStopped
		},
		startingStatus: func(profile.Remote) tailnet.Status {
			return tailnet.Status{State: tailnet.StateStarting}
		},
		startErrorStatus: func(_ profile.Remote, err error) tailnet.Status {
			return tailnet.Status{State: tailnet.StateError, Error: err.Error()}
		},
		stoppedStatus: func(profile.Remote) tailnet.Status {
			return tailnet.Status{State: tailnet.StateStopped}
		},
		disabledStatus: func(profile.Remote) tailnet.Status {
			return tailnet.Status{State: tailnet.StateDisabled}
		},
		closeErrorStatus: func(profile.Remote) tailnet.Status {
			return tailnet.Status{State: tailnet.StateError, Error: "The previous remote node could not close cleanly. Restart AXV before enabling it again."}
		},
		onCloseFallback: func(fallback *tailnet.Status) {
			*fallback = tailnet.Status{State: tailnet.StateStopped}
		},
		stoppingErr: func() error {
			return &remoteControlError{Status: http.StatusServiceUnavailable, Code: "remote_stopping", Message: "AXV is stopping. Reopen AXV before changing remote access."}
		},
		closeFailedErr: func() error {
			return &remoteControlError{Status: http.StatusConflict, Code: "remote_close_failed", Message: "The previous remote node could not close cleanly. Restart AXV before changing remote access."}
		},
		configBusyErr: func() error {
			return &remoteControlError{Status: http.StatusConflict, Code: "remote_config_busy", Message: "The AXV profile could not be locked. Retry after other configuration changes finish."}
		},
		configFailedErr: func() error {
			return &remoteControlError{Status: http.StatusInternalServerError, Code: "remote_config_failed", Message: "Could not save AXV remote access settings. The connection was not changed."}
		},
		preSaveCheck: func(enabled bool) error {
			if enabled && !c.supported {
				return &remoteControlError{Status: http.StatusNotImplemented, Code: "remote_unsupported", Message: "AXV remote access currently requires macOS or Linux."}
			}
			return nil
		},
	})
	settings, err := profile.ReadRemote(home)
	c.enabled = settings.Enabled
	if err != nil {
		c.fallback = tailnet.Status{State: tailnet.StateError, Error: "The AXV remote configuration could not be read. Correct the profile and retry."}
		diagnostics.FromContext(ctx).Error("remote.config_failed", err)
	} else {
		c.hostname = settings.Hostname
		if settings.Enabled {
			if supported {
				c.startService(settings)
			} else {
				c.fallback = tailnet.Status{State: tailnet.StateError, Error: "AXV remote access currently requires macOS or Linux."}
			}
		}
	}
	return c
}

func (c *remoteController) Status() remoteSnapshot {
	enabled, status, _, _, _, _ := c.currentStatus()
	c.mu.Lock()
	hostname := c.hostname
	c.mu.Unlock()
	return remoteSnapshot{Enabled: enabled, Supported: c.supported, Hostname: hostname, Status: status}
}

func (c *remoteController) SetEnabled(ctx context.Context, enabled bool) error {
	return c.setEnabled(ctx, enabled)
}

// Close preserves the durable enabled choice and credentials for AXV's next
// service launch. It never stops shared managers or writes profile settings.
func (c *remoteController) Close() error {
	return c.close()
}
