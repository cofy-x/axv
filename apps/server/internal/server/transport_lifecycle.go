package server

import (
	"context"
	"errors"
	"sync"

	"github.com/cofy-x/axv/apps/server/internal/platform/diagnostics"
	"github.com/cofy-x/axv/apps/server/internal/profile"
)

// boundOriginCell holds the active Cloudflare desktop origin shared between
// publication isolation checks and the ingress controller without back-patching.
type boundOriginCell struct {
	mu     sync.Mutex
	origin string
}

func (c *boundOriginCell) Get() string {
	if c == nil {
		return ""
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.origin
}

func (c *boundOriginCell) Set(origin string) {
	if c == nil {
		return
	}
	c.mu.Lock()
	c.origin = origin
	c.mu.Unlock()
}

type managedTransport[Status any] interface {
	Status() Status
	Close() error
}

type transportHooks[Service managedTransport[Status], Status any, Settings any] struct {
	name             string
	start            func(context.Context, Settings) (Service, error)
	saveEnabled      func(home string, enabled bool) (Settings, error)
	isHealthy        func(Status) bool
	startingStatus   func(Settings) Status
	startErrorStatus func(Settings, error) Status
	stoppedStatus    func(Settings) Status
	disabledStatus   func(Settings) Status
	closeErrorStatus func(Settings) Status
	onCloseFallback  func(*Status)
	onBeforeStart    func(Settings)
	onSaved          func(Settings)
	onCleared        func()
	startFailedEvent string
	stoppingErr      func() error
	closeFailedErr   func() error
	configBusyErr    func() error
	configFailedErr  func() error
	preSaveCheck     func(enabled bool) error
}

// transportLifecycle serializes enable, disable, config-change and close
// transitions for an optional desktop remote transport without touching shared
// workstation managers.
type transportLifecycle[Service managedTransport[Status], Status any, Settings any] struct {
	ctx      context.Context
	home     string
	hooks    transportHooks[Service, Status, Settings]
	op       sync.Mutex
	mu       sync.Mutex
	enabled  bool
	closed   bool
	closing  bool
	closeErr error
	service  Service
	hasSvc   bool
	fallback Status
}

func newTransportLifecycle[Service managedTransport[Status], Status any, Settings any](
	ctx context.Context,
	home string,
	initialFallback Status,
	hooks transportHooks[Service, Status, Settings],
) *transportLifecycle[Service, Status, Settings] {
	return &transportLifecycle[Service, Status, Settings]{
		ctx:      ctx,
		home:     home,
		hooks:    hooks,
		fallback: initialFallback,
	}
}

func (l *transportLifecycle[Service, Status, Settings]) currentStatus() (enabled bool, status Status, hasSvc, closing, closed bool, closeErr error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	status = l.fallback
	if l.hasSvc && !l.closing && l.closeErr == nil && !l.closed {
		status = l.service.Status()
	}
	return l.enabled, status, l.hasSvc, l.closing, l.closed, l.closeErr
}

func (l *transportLifecycle[Service, Status, Settings]) startService(settings Settings) {
	l.mu.Lock()
	if l.hooks.onBeforeStart != nil {
		l.hooks.onBeforeStart(settings)
	}
	l.fallback = l.hooks.startingStatus(settings)
	l.mu.Unlock()
	svc, err := l.hooks.start(l.ctx, settings)
	l.mu.Lock()
	defer l.mu.Unlock()
	if err != nil {
		l.fallback = l.hooks.startErrorStatus(settings, err)
		diagnostics.FromContext(l.ctx).Error(l.hooks.startFailedEvent, err)
		return
	}
	l.service = svc
	l.hasSvc = true
}

func (l *transportLifecycle[Service, Status, Settings]) withOpLock(ctx context.Context, fn func(active, stopping bool) error) error {
	l.op.Lock()
	defer l.op.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	l.mu.Lock()
	active := l.enabled || l.hasSvc || l.closing || l.closeErr != nil
	stopping := l.closed || l.ctx.Err() != nil
	l.mu.Unlock()
	return fn(active, stopping)
}

func (l *transportLifecycle[Service, Status, Settings]) setEnabled(ctx context.Context, enabled bool) error {
	l.op.Lock()
	defer l.op.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	l.mu.Lock()
	closed, closeErr := l.closed || l.ctx.Err() != nil, l.closeErr
	l.mu.Unlock()
	if closed {
		return l.hooks.stoppingErr()
	}
	if l.hooks.preSaveCheck != nil {
		if err := l.hooks.preSaveCheck(enabled); err != nil {
			return err
		}
	}
	if closeErr != nil {
		return l.hooks.closeFailedErr()
	}
	lock, err := profile.Lock(l.home)
	if err != nil {
		return l.hooks.configBusyErr()
	}
	settings, err := l.hooks.saveEnabled(l.home, enabled)
	lockErr := lock.Close()
	if err != nil {
		diagnostics.FromContext(l.ctx).Error(l.hooks.name+".config_failed", err)
		return l.hooks.configFailedErr()
	}
	if lockErr != nil {
		diagnostics.FromContext(l.ctx).Error(l.hooks.name+".config_unlock_failed", lockErr)
	}
	// Once the setting is committed, finish the transition even if the browser
	// disconnects. The transport belongs to AXV's lifecycle, never the HTTP request.
	l.mu.Lock()
	l.enabled = enabled
	if l.hooks.onSaved != nil {
		l.hooks.onSaved(settings)
	}
	svc, hasSvc := l.service, l.hasSvc
	if enabled && hasSvc && l.hooks.isHealthy(svc.Status()) {
		l.mu.Unlock()
		return nil
	}
	l.closing = hasSvc
	l.fallback = l.hooks.stoppedStatus(settings)
	l.mu.Unlock()
	if hasSvc {
		if err := svc.Close(); err != nil {
			l.mu.Lock()
			l.closeErr = err
			l.fallback = l.hooks.closeErrorStatus(settings)
			l.mu.Unlock()
			diagnostics.FromContext(l.ctx).Error(l.hooks.name+".close_failed", err)
			return l.hooks.closeFailedErr()
		}
	}
	l.mu.Lock()
	var zero Service
	l.service, l.hasSvc, l.closing = zero, false, false
	if l.hooks.onCleared != nil {
		l.hooks.onCleared()
	}
	l.fallback = l.hooks.disabledStatus(settings)
	l.mu.Unlock()
	if enabled {
		l.startService(settings)
	}
	return nil
}

func (l *transportLifecycle[Service, Status, Settings]) close() error {
	l.op.Lock()
	defer l.op.Unlock()
	l.mu.Lock()
	if l.closed {
		err := l.closeErr
		l.mu.Unlock()
		return err
	}
	l.closed, l.closing = true, true
	l.hooks.onCloseFallback(&l.fallback)
	svc, hasSvc, previous := l.service, l.hasSvc, l.closeErr
	l.mu.Unlock()
	var err error
	if hasSvc && previous == nil {
		err = svc.Close()
	}
	l.mu.Lock()
	l.closeErr = errors.Join(previous, err)
	if l.closeErr == nil && l.hooks.onCleared != nil {
		l.hooks.onCleared()
	}
	l.mu.Unlock()
	return errors.Join(previous, err)
}
