package server

import (
	"context"
	"net/http"

	"github.com/cofy-x/axv/apps/server/internal/cloudflare/desktop"
	"github.com/cofy-x/axv/apps/server/internal/cloudflare/management"
	"github.com/cofy-x/axv/apps/server/internal/cloudflare/policy"
	"github.com/cofy-x/axv/apps/server/internal/platform/diagnostics"
	"github.com/cofy-x/axv/apps/server/internal/profile"
)

type cloudflareService interface {
	Status() desktop.Status
	Close() error
}

type cloudflareStarter func(context.Context, policy.Configuration) (cloudflareService, error)

// cloudflareController owns one authenticated ingress, not the external tunnel
// process. Transitions preserve shared services and close the old entrypoint
// completely before starting a replacement.
type cloudflareController struct {
	*transportLifecycle[cloudflareService, desktop.Status, policy.Configuration]
	start       cloudflareStarter
	boundOrigin *boundOriginCell
	configured  bool
}

func newCloudflareController(ctx context.Context, home string, handler http.Handler, validateOrigin func(string) error, boundOrigin *boundOriginCell) *cloudflareController {
	return newCloudflareControllerWithOrigin(ctx, home, func(ctx context.Context, settings policy.Configuration) (cloudflareService, error) {
		return desktop.Start(ctx, desktop.Options{
			Listen: settings.Listen, Origin: settings.Origin, Issuer: settings.Issuer,
			Audience: settings.Audience, OwnerSubject: settings.OwnerSubject, Handler: handler,
			AllowRoute: remoteRoute, LocalOnlyRoute: remoteLocalOnlyRoute,
		})
	}, validateOrigin, boundOrigin)
}

func newCloudflareControllerWithStarter(ctx context.Context, home string, start cloudflareStarter) *cloudflareController {
	return newCloudflareControllerGuarded(ctx, home, start, nil)
}

func newCloudflareControllerGuarded(ctx context.Context, home string, start cloudflareStarter, validateOrigin func(string) error) *cloudflareController {
	return newCloudflareControllerWithOrigin(ctx, home, start, validateOrigin, &boundOriginCell{})
}

func newCloudflareControllerWithOrigin(ctx context.Context, home string, start cloudflareStarter, validateOrigin func(string) error, boundOrigin *boundOriginCell) *cloudflareController {
	if boundOrigin == nil {
		boundOrigin = &boundOriginCell{}
	}
	c := &cloudflareController{start: start, boundOrigin: boundOrigin}
	c.transportLifecycle = newTransportLifecycle(ctx, home, desktop.Status{State: "disabled"}, transportHooks[cloudflareService, desktop.Status, policy.Configuration]{
		name:             "cloudflare",
		saveEnabled:      profile.SaveCloudflareEnabled,
		startFailedEvent: "cloudflare.start_failed",
		start: func(ctx context.Context, settings policy.Configuration) (cloudflareService, error) {
			if validateOrigin != nil {
				if err := validateOrigin(settings.Origin); err != nil {
					return nil, err
				}
			}
			return c.start(ctx, settings)
		},
		isHealthy: func(status desktop.Status) bool {
			return status.State != "error" && status.State != "stopped"
		},
		startingStatus: func(settings policy.Configuration) desktop.Status {
			return desktop.Status{State: "starting", Listen: settings.Listen}
		},
		startErrorStatus: func(settings policy.Configuration, err error) desktop.Status {
			return desktop.Status{State: "error", Listen: settings.Listen, Error: "Cloudflare ingress: " + err.Error()}
		},
		stoppedStatus: func(settings policy.Configuration) desktop.Status {
			return desktop.Status{State: "stopped", Listen: settings.Listen}
		},
		disabledStatus: func(settings policy.Configuration) desktop.Status {
			return desktop.Status{State: "disabled", Listen: settings.Listen}
		},
		closeErrorStatus: func(settings policy.Configuration) desktop.Status {
			return desktop.Status{State: "error", Listen: settings.Listen, Error: "The previous Cloudflare ingress could not close cleanly. Restart AXV before enabling it again."}
		},
		onCloseFallback: func(fallback *desktop.Status) {
			fallback.State, fallback.URL = "stopped", ""
		},
		onBeforeStart: func(settings policy.Configuration) {
			c.boundOrigin.Set(settings.Origin)
		},
		onSaved: func(settings policy.Configuration) {
			c.configured = configuredCloudflare(settings)
		},
		onCleared: func() {
			c.boundOrigin.Set("")
		},
		stoppingErr: func() error {
			return &management.Problem{Code: "cloudflare_stopping", Message: "AXV is stopping. Reopen AXV before changing Cloudflare access."}
		},
		closeFailedErr: func() error {
			return &management.Problem{Code: "cloudflare_close_failed", Message: "The previous Cloudflare ingress could not close cleanly. Restart AXV before changing access."}
		},
		configBusyErr: func() error {
			return &management.Problem{Code: "cloudflare_config_busy", Message: "The AXV profile could not be locked. Retry after other configuration changes finish."}
		},
		configFailedErr: func() error {
			return &management.Problem{Code: "cloudflare_config_failed", Message: "Could not save Cloudflare access settings. Check the local configuration; the connection was not changed."}
		},
	})
	settings, err := profile.ReadCloudflare(home)
	c.enabled = settings.Enabled
	if err != nil {
		c.fallback = desktop.Status{State: "error", Error: "Cloudflare configuration: " + err.Error()}
		diagnostics.FromContext(ctx).Error("cloudflare.config_failed", err)
		return c
	}
	c.configured = configuredCloudflare(settings)
	c.fallback.Listen = settings.Listen
	if settings.Enabled {
		c.startService(settings)
	}
	return c
}

func configuredCloudflare(settings policy.Configuration) bool {
	settings.Enabled = true
	return policy.Validate(settings) == nil
}

func (c *cloudflareController) Status() desktop.Snapshot {
	c.mu.Lock()
	status := c.fallback
	enabled, configured := c.enabled, c.configured
	if c.hasSvc && !c.closing && c.closeErr == nil && !c.closed {
		status = c.service.Status()
	}
	refresh := !c.hasSvc && !c.closing && !c.closed
	projectDisabled := !enabled && c.closeErr == nil
	c.mu.Unlock()
	// An operator can complete a disabled ingress configuration while AXV is
	// running. Refresh its eligibility without starting networking or replacing
	// the identity of an already running ingress.
	if refresh {
		settings, err := profile.ReadCloudflare(c.home)
		configured = err == nil && configuredCloudflare(settings)
		if err != nil {
			status = desktop.Status{State: "error", Error: "Cloudflare configuration: " + err.Error()}
		} else if projectDisabled {
			status = desktop.Status{State: "disabled", Listen: settings.Listen}
		} else {
			status.Listen = settings.Listen
		}
	}
	return desktop.Snapshot{Enabled: enabled, Configured: configured, Status: status}
}

// BoundOrigin tracks the identity captured by the actual entrypoint, including
// a listener whose close failed. Reading a newer profile is not a rebind.
func (c *cloudflareController) BoundOrigin() string {
	return c.boundOrigin.Get()
}

// ChangeConfiguration holds the same operation boundary as enable, disable and
// shutdown through the complete profile read/check/save transaction.
func (c *cloudflareController) ChangeConfiguration(ctx context.Context, change func(management.DesktopState) error) error {
	return c.withOpLock(ctx, func(active, stopping bool) error {
		return change(management.DesktopState{Active: active, Stopping: stopping})
	})
}

func (c *cloudflareController) SetEnabled(ctx context.Context, enabled bool) error {
	return c.setEnabled(ctx, enabled)
}

// Close withdraws only this ingress and its clients. It preserves the durable
// enabled setting and never stops shared feature managers or cloudflared.
func (c *cloudflareController) Close() error {
	return c.close()
}
