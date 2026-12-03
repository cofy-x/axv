package publish

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/cloudflare/access"
	cfclient "github.com/cofy-x/axv/apps/server/internal/cloudflare/client"
	"github.com/cofy-x/axv/apps/server/internal/cloudflare/policy"
	"github.com/cofy-x/axv/apps/server/internal/profile"
)

type Manager struct {
	ctx           context.Context
	cancel        context.CancelFunc
	options       Options
	mu            sync.Mutex
	op            sync.Mutex
	cloudOp       sync.Mutex
	state         journal
	path          string
	lock          *os.File
	closed        bool
	workers       map[string]bool
	withdrawn     map[string]bool
	runtimeErrors map[string]string
	storageErr    error
	closeErr      error
	live          map[string]*runtimeEntry
	retiring      map[string]*runtimeEntry
	surface       *surface
	wg            sync.WaitGroup
	now           func() time.Time
	isolationKey  [32]byte
	isolationUsed map[string]int64
}

type runtimeEntry struct {
	manager     *Manager
	id          string
	hostname    string
	generation  string
	ctx         context.Context
	cancel      context.CancelFunc
	target      Target
	verifier    *access.Verifier
	settings    Settings
	visibility  string
	closed      bool
	connections map[net.Conn]int
	wg          sync.WaitGroup
	once        sync.Once
	closeErr    error
}

func New(parent context.Context, options Options) (*Manager, error) {
	if parent == nil || options.Home == "" || options.Settings == nil {
		return nil, errors.New("Cloudflare publishing requires a lifetime, profile home and settings reader")
	}
	if options.Capture == nil {
		options.Capture = gatewayCapture(options.Gateway)
	}
	if options.Resolve == nil {
		options.Resolve = resolveCaptured
	}
	if options.Client == nil {
		options.Client = func(s Settings) (*cfclient.Client, error) {
			return cfclient.New(cfclient.Options{Token: s.APIToken})
		}
	}
	ctx, cancel := context.WithCancel(parent)
	m := &Manager{ctx: ctx, cancel: cancel, options: options, path: filepath.Join(options.Home, "cloudflare", "publications.json"), now: time.Now, workers: map[string]bool{}, withdrawn: map[string]bool{}, runtimeErrors: map[string]string{}, live: map[string]*runtimeEntry{}, retiring: map[string]*runtimeEntry{}, state: journal{Version: 2, InstanceID: "publications-" + rand.Text(), Records: map[string]record{}}}
	if _, err := rand.Read(m.isolationKey[:]); err != nil {
		cancel()
		return nil, errors.New("Cloudflare browser isolation could not initialize")
	}
	if err := m.load(); err != nil {
		cancel()
		if m.lock != nil {
			_ = m.lock.Close()
		}
		return nil, err
	}
	if len(m.state.Records) > 0 {
		settings, err := options.Settings()
		if err == nil {
			err = m.ValidateDesktopOrigin(settings.DesktopOrigin)
		}
		if err != nil {
			cancel()
			if m.lock != nil {
				_ = m.lock.Close()
			}
			return nil, err
		}
	}
	var cleanup []string
	var suspend []string
	for id, item := range m.state.Records {
		if item.Remove && item.Publication.State != "removed" {
			cleanup = append(cleanup, id)
		} else if item.Publication.State == "published" || item.Publication.State == "provisioning" {
			suspend = append(suspend, id)
		}
	}
	for _, id := range suspend {
		if err := m.update(id, func(r *record) {
			r.Publication.State = "unavailable"
			r.Publication.Phase = "restart-required"
			r.Publication.Error = "AXV restarted. Review and resume this original publication to reopen its exact target."
		}); err != nil {
			cancel()
			if m.lock != nil {
				_ = m.lock.Close()
			}
			return nil, err
		}
	}
	for _, id := range cleanup {
		m.schedule(id)
	}
	m.wg.Add(1)
	go m.monitor()
	return m, nil
}

func (m *Manager) InstanceID() string { m.mu.Lock(); defer m.mu.Unlock(); return m.state.InstanceID }
func (m *Manager) Busy() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.storageErr != nil {
		return true
	}
	for _, item := range m.state.Records {
		if item.Publication.State != "removed" {
			return true
		}
	}
	return false
}

// Availability checks only local configuration and retained site ownership.
// Cleanup and exact receipt retries remain independent of accepting new sites.
func (m *Manager) Availability() (bool, string) {
	settings, err := m.options.Settings()
	if err != nil || validateManagement(settings) != nil {
		return false, "Complete Cloudflare account and cookie-isolation settings in Setup before publishing."
	}
	if m.ValidateDesktopOrigin(settings.DesktopOrigin) != nil {
		return false, "The desktop cookie site conflicts with a retained publication. Choose an independent desktop domain."
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed || m.storageErr != nil {
		return false, "Publishing storage or shutdown needs attention before accepting another service."
	}
	mode, _ := policy.AllocationMode(settings.Domain)
	if mode == "dedicated-site" {
		for _, item := range m.state.Records {
			if item.CookieSite == settings.Domain {
				return false, "This dedicated domain is permanently assigned. Use a different domain for another publication."
			}
		}
	}
	return true, ""
}

// ValidateDesktopOrigin protects every retained publication site, including
// removed generations whose browsers may still hold cookies or service workers.
func (m *Manager) ValidateDesktopOrigin(origin string) error {
	if origin == "" {
		return nil
	}
	if !policy.ValidOrigin(origin) {
		return problem(400, "publication_desktop_origin", "Provide a canonical public HTTPS desktop origin.")
	}
	u, _ := url.Parse(origin)
	site, err := policy.CookieSite(u.Hostname())
	if err != nil {
		return problem(400, "publication_desktop_site", "The desktop origin needs a known independent cookie site.")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, item := range m.state.Records {
		if item.CookieSite == site {
			return problem(409, "publication_desktop_site_conflict", "This cookie site belongs to a retained application publication. Choose a different desktop site.")
		}
	}
	return nil
}

func (m *Manager) List() []Publication {
	m.mu.Lock()
	defer m.mu.Unlock()
	result := make([]Publication, 0, len(m.state.Records))
	for _, item := range m.state.Records {
		result = append(result, m.projectedLocked(item))
	}
	sort.Slice(result, func(i, j int) bool { return result[i].CreatedAt.After(result[j].CreatedAt) })
	return result
}

func (m *Manager) Publish(ctx context.Context, input Registration) (Publication, error) {
	if input.Visibility == "" {
		input.Visibility = "owner"
	}
	if err := validateRegistration(input); err != nil {
		return Publication{}, err
	}
	m.op.Lock()
	defer m.op.Unlock()
	if err := ctx.Err(); err != nil {
		return Publication{}, err
	}
	m.mu.Lock()
	if m.closed || m.ctx.Err() != nil {
		m.mu.Unlock()
		return Publication{}, problem(503, "publication_stopping", "AXV publishing is stopping.")
	}
	if input.InstanceID != m.state.InstanceID {
		m.mu.Unlock()
		return Publication{}, problem(409, "publication_instance_changed", "The original publishing journal is unavailable. Inspect publications before releasing the original recovery request.")
	}
	for _, item := range m.state.Records {
		if item.Input.RequestID == input.RequestID {
			view := m.projectedLocked(item)
			m.mu.Unlock()
			if item.Input != input {
				return Publication{}, problem(409, "idempotency_conflict", "This request ID belongs to another publication payload.")
			}
			return view, nil
		}
	}
	m.mu.Unlock()
	captureContext, cancel := context.WithTimeout(ctx, 10*time.Second)
	route, err := m.options.Capture(captureContext, input.Binding)
	cancel()
	if err != nil || route.Socket == "" || route.ConfigFingerprint == "" || !filepath.IsAbs(route.Socket) {
		return Publication{}, problem(409, "publication_binding_unavailable", "The reviewed project environment could not be captured. Inspect the original project before publishing.")
	}
	lock, err := profile.Lock(m.options.Home)
	if err != nil {
		return Publication{}, problem(409, "publication_config_busy", "The AXV profile is busy. Retry after configuration changes finish.")
	}
	defer lock.Close()
	settings, err := m.options.Settings()
	if err != nil {
		return Publication{}, problem(409, "publication_not_configured", "Cloudflare publishing settings are unavailable. Check them locally.")
	}
	if err = validateSettings(settings, input); err != nil {
		return Publication{}, err
	}
	if err = m.ValidateDesktopOrigin(settings.DesktopOrigin); err != nil {
		return Publication{}, err
	}
	var generationBytes [16]byte
	if _, err = rand.Read(generationBytes[:]); err != nil {
		return Publication{}, problem(500, "publication_generation_failed", "A unique publication hostname could not be allocated.")
	}
	generation := hex.EncodeToString(generationBytes[:])
	hostname, err := allocatedHostname(input.Name, generation, settings.Domain)
	if err != nil {
		return Publication{}, problem(400, "publication_hostname_invalid", "The configured domain cannot fit a unique publication hostname.")
	}
	site, err := policy.CookieSite(hostname)
	if err != nil {
		return Publication{}, problem(400, "publication_cookie_site", "The publication needs a known independent cookie site.")
	}
	if settings.DesktopOrigin != "" {
		desktopURL, _ := url.Parse(settings.DesktopOrigin)
		desktopSite, _ := policy.CookieSite(desktopURL.Hostname())
		if site == desktopSite {
			return Publication{}, problem(409, "publication_desktop_site_conflict", "Published applications and the desktop require different cookie sites.")
		}
	}
	m.mu.Lock()
	active := 0
	for _, item := range m.state.Records {
		if item.Publication.State != "removed" {
			active++
			if !sameResources(settings, item.Resources) {
				m.mu.Unlock()
				return Publication{}, problem(409, "publication_configuration_changed", "Existing publications still belong to another configuration. Restore it or unpublish them before accepting another target.")
			}
		}
		if item.Publication.Hostname == hostname || item.CookieSite == site {
			m.mu.Unlock()
			return Publication{}, problem(409, "publication_site_retired", "This cookie site is permanently assigned to an original publication and cannot be reused.")
		}
	}
	if active >= 64 || len(m.state.Records) >= 4096 {
		m.mu.Unlock()
		return Publication{}, problem(429, "publication_capacity", "Publication capacity is full. Existing records and recovery identities were preserved.")
	}
	now := m.now()
	id := rand.Text()
	item := record{Input: input, CookieSite: site, Route: route, Resources: resources{AccountID: settings.AccountID, ZoneID: settings.ZoneID, TunnelID: settings.TunnelID, Domain: settings.Domain, Listen: settings.Listen, Issuer: settings.Issuer, Audience: settings.Audience, OwnerSubject: settings.OwnerSubject}, Publication: Publication{ID: id, RequestID: input.RequestID, Name: input.Name, Generation: generation, Domain: settings.Domain, Hostname: hostname, Visibility: input.Visibility, Binding: input.Binding, Port: input.Port, State: "provisioning", Phase: "verify-target", CreatedAt: now, UpdatedAt: now}}
	next := m.copyLocked()
	next.Records[id] = item
	err = m.saveLocked(next)
	m.mu.Unlock()
	if err != nil {
		var failure *Problem
		if errors.As(err, &failure) {
			return Publication{}, failure
		}
		return Publication{}, problem(500, "publication_save_failed", "The publication could not be saved. No cloud resources were changed.")
	}
	m.schedule(id)
	return projected(item), nil
}

func (m *Manager) Unpublish(ctx context.Context, id string) (Publication, error) {
	m.op.Lock()
	defer m.op.Unlock()
	if err := ctx.Err(); err != nil {
		return Publication{}, err
	}
	m.mu.Lock()
	closed := m.closed
	m.mu.Unlock()
	if closed {
		return Publication{}, problem(503, "publication_stopping", "AXV publishing is stopping.")
	}
	item, ok := m.record(id)
	if !ok {
		return Publication{}, problem(404, "publication_not_found", "The original publication was not found.")
	}
	if item.Publication.State == "removed" {
		return projected(item), nil
	}
	// Withdrawal is immediate even if storage cannot acknowledge the intent.
	// The volatile fence also prevents an already queued worker from reopening it.
	m.mu.Lock()
	if m.withdrawn == nil {
		m.withdrawn = map[string]bool{}
	}
	m.withdrawn[id] = true
	m.mu.Unlock()
	m.retire(id)
	if err := m.update(id, func(r *record) {
		r.Remove = true
		r.Publication.State = "removing"
		r.Publication.Phase = "revoke-origin"
		r.Publication.Error = ""
		r.Publication.CleanupPending = true
	}); err != nil {
		m.mu.Lock()
		if m.storageErr == nil {
			m.storageErr = err
		}
		m.runtimeErrors[id] = "Access was withdrawn in this AXV process, but its removal could not be saved. Repair storage and restart AXV, then unpublish the retained record; it will not reopen automatically."
		m.mu.Unlock()
		return Publication{}, err
	}
	m.schedule(id)
	item, _ = m.record(id)
	return projected(item), nil
}

func (m *Manager) Retry(ctx context.Context, id string) (Publication, error) {
	m.op.Lock()
	defer m.op.Unlock()
	if err := ctx.Err(); err != nil {
		return Publication{}, err
	}
	m.mu.Lock()
	closed := m.closed
	storageFailed := m.storageErr != nil
	m.mu.Unlock()
	if closed {
		return Publication{}, problem(503, "publication_stopping", "AXV publishing is stopping.")
	}
	if storageFailed {
		return Publication{}, problem(500, "publication_storage_failed", "Publication storage failed. Repair its filesystem and restart AXV before retrying; original receipts and cloud ownership were preserved.")
	}
	item, ok := m.record(id)
	if !ok {
		return Publication{}, problem(404, "publication_not_found", "The original publication was not found.")
	}
	if item.Publication.State == "removed" || item.Publication.State == "published" {
		m.mu.Lock()
		view := m.projectedLocked(m.state.Records[id])
		m.mu.Unlock()
		return view, nil
	}
	if err := m.update(id, func(r *record) {
		r.Publication.Error = ""
		if r.Remove {
			r.Publication.State = "removing"
		} else {
			r.Publication.State = "provisioning"
		}
		r.Publication.Phase = "retry-original"
	}); err != nil {
		return Publication{}, err
	}
	m.schedule(id)
	item, _ = m.record(id)
	return projected(item), nil
}

func (m *Manager) Close() error {
	m.op.Lock()
	defer m.op.Unlock()
	m.mu.Lock()
	if m.closed {
		err := m.closeErr
		m.mu.Unlock()
		return err
	}
	m.closed = true
	m.cancel()
	entries := make([]*runtimeEntry, 0, len(m.live))
	for _, e := range m.live {
		e.closed = true
		entries = append(entries, e)
	}
	for _, e := range m.retiring {
		entries = append(entries, e)
	}
	m.live = map[string]*runtimeEntry{}
	surface := m.surface
	var result error
	m.mu.Unlock()
	if surface != nil {
		result = errors.Join(result, surface.close())
	}
	for _, e := range entries {
		result = errors.Join(result, e.close())
	}
	m.wg.Wait()
	if m.lock != nil {
		result = errors.Join(result, m.lock.Close())
	}
	m.mu.Lock()
	result = errors.Join(result, m.closeErr)
	m.closeErr = result
	m.mu.Unlock()
	return result
}
