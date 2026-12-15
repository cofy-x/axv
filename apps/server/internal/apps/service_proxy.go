package apps

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

// VMServiceTarget represents a verified, revocable VM project HTTP/WebSocket
// proxy target supplied by the compute gateway.
type VMServiceTarget interface {
	Validate(ctx context.Context) error
	ServeHTTP(w http.ResponseWriter, r *http.Request)
	Close()
}

// VMServiceResolver resolves a VM project ID + guest loopback port into a live
// authenticated proxy target.
type VMServiceResolver func(ctx context.Context, projectID string, port int) (VMServiceTarget, error)

type serviceProxy struct {
	appID         string
	generation    int64
	desktopOrigin string
	origin        string
	host          string
	server        *http.Server
	vmTarget      VMServiceTarget
	mu            sync.Mutex
	conns         map[net.Conn]http.ConnState
	closeOnce     sync.Once
}

type serviceConnKey struct{}

func (p *serviceProxy) close() {
	p.closeOnce.Do(func() {
		_ = p.server.Close()
		p.mu.Lock()
		conns := make([]net.Conn, 0, len(p.conns))
		for c := range p.conns {
			conns = append(conns, c)
		}
		p.mu.Unlock()
		for _, c := range conns {
			_ = c.Close()
		}
		if p.vmTarget != nil {
			p.vmTarget.Close()
		}
	})
}

func randomSubdomain() (string, error) {
	var b [12]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	return "svc-" + hex.EncodeToString(b[:]), nil
}

func sanitizeServiceResponse(desktopOrigin string) func(*http.Response) error {
	return func(resp *http.Response) error {
		cookies := resp.Cookies()
		resp.Header.Del("Set-Cookie")
		for _, c := range cookies {
			c.Domain = ""
			resp.Header.Add("Set-Cookie", c.String())
		}
		resp.Header.Del("Clear-Site-Data")
		resp.Header.Del("X-Frame-Options")
		if existingCSP := resp.Header.Get("Content-Security-Policy"); existingCSP != "" {
			resp.Header.Set("Content-Security-Policy", replaceFrameAncestors(existingCSP, desktopOrigin))
		} else {
			resp.Header.Set("Content-Security-Policy", "frame-ancestors "+desktopOrigin)
		}
		resp.Header.Set("Origin-Agent-Cluster", "?1")
		resp.Header.Set("Referrer-Policy", "no-referrer")
		return nil
	}
}

func replaceFrameAncestors(csp, desktopOrigin string) string {
	parts := strings.Split(csp, ";")
	kept := make([]string, 0, len(parts)+1)
	for _, raw := range parts {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			continue
		}
		if strings.HasPrefix(strings.ToLower(trimmed), "frame-ancestors") {
			continue
		}
		kept = append(kept, trimmed)
	}
	kept = append(kept, "frame-ancestors "+desktopOrigin)
	return strings.Join(kept, "; ")
}

func isLoopbackPeer(remoteAddr string) bool {
	host, _, err := net.SplitHostPort(remoteAddr)
	if err != nil {
		return false
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func startServiceProxy(appID string, generation int64, desktopOrigin string, upstream http.Handler, vmTarget VMServiceTarget) (*serviceProxy, error) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		if vmTarget != nil {
			vmTarget.Close()
		}
		return nil, err
	}
	sub, err := randomSubdomain()
	if err != nil {
		_ = listener.Close()
		if vmTarget != nil {
			vmTarget.Close()
		}
		return nil, err
	}
	port := listener.Addr().(*net.TCPAddr).Port
	host := fmt.Sprintf("%s.localhost:%d", sub, port)
	origin := "http://" + host

	p := &serviceProxy{
		appID:         appID,
		generation:    generation,
		desktopOrigin: desktopOrigin,
		origin:        origin,
		host:          host,
		vmTarget:      vmTarget,
		conns:         map[net.Conn]http.ConnState{},
	}

	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if conn, ok := r.Context().Value(serviceConnKey{}).(net.Conn); ok {
				p.mu.Lock()
				if p.conns[conn] == http.StateHijacked {
					delete(p.conns, conn)
				}
				p.mu.Unlock()
			}
		}()
		if !isLoopbackPeer(r.RemoteAddr) || !strings.EqualFold(r.Host, p.host) {
			http.Error(w, "This request does not belong to this isolated service origin.", http.StatusForbidden)
			return
		}
		if reqOrigin := r.Header.Get("Origin"); reqOrigin != "" && reqOrigin != p.origin && reqOrigin != p.desktopOrigin {
			http.Error(w, "Cross-origin requests to this local service are rejected.", http.StatusForbidden)
			return
		}
		if p.vmTarget != nil {
			if err := p.vmTarget.Validate(r.Context()); err != nil {
				http.Error(w, "The VM service environment is unavailable. Reload to reconnect.", http.StatusConflict)
				return
			}
		}
		w.Header().Set("Origin-Agent-Cluster", "?1")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Content-Security-Policy", "frame-ancestors "+p.desktopOrigin)
		upstream.ServeHTTP(w, r)
	})

	p.server = &http.Server{
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       time.Minute,
		MaxHeaderBytes:    32 << 10,
		ConnContext: func(ctx context.Context, c net.Conn) context.Context {
			return context.WithValue(ctx, serviceConnKey{}, c)
		},
		ConnState: func(c net.Conn, state http.ConnState) {
			p.mu.Lock()
			defer p.mu.Unlock()
			if state == http.StateClosed {
				delete(p.conns, c)
			} else {
				p.conns[c] = state
			}
		},
	}

	go func() {
		_ = p.server.Serve(listener)
	}()
	return p, nil
}

func probeLocalPort(ctx context.Context, port int) bool {
	dialer := &net.Dialer{Timeout: 800 * time.Millisecond}
	conn, err := dialer.DialContext(ctx, "tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
	if err != nil {
		return false
	}
	_ = conn.Close()
	return true
}

func (m *Manager) getOrStartLocalProxy(app Record, desktopOrigin string) (*serviceProxy, error) {
	m.mu.Lock()
	existing := m.serviceProxies[app.ID]
	if existing != nil && existing.generation == app.Generation && existing.desktopOrigin == desktopOrigin {
		m.mu.Unlock()
		return existing, nil
	}
	m.mu.Unlock()

	targetURL, _ := url.Parse(fmt.Sprintf("http://127.0.0.1:%d", app.Service.Port))
	rp := httputil.NewSingleHostReverseProxy(targetURL)
	rp.ModifyResponse = sanitizeServiceResponse(desktopOrigin)
	rp.ErrorHandler = func(w http.ResponseWriter, _ *http.Request, _ error) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.WriteHeader(http.StatusBadGateway)
		_, _ = fmt.Fprintf(w, "<!doctype html><body style=\"font:13px sans-serif;padding:16px\"><h3>Local service unavailable</h3><p>Nothing is listening on <code>127.0.0.1:%d</code>. Start the service and reload this window.</p></body>", app.Service.Port)
	}

	next, err := startServiceProxy(app.ID, app.Generation, desktopOrigin, rp, nil)
	if err != nil {
		return nil, err
	}

	m.mu.Lock()
	prev := m.serviceProxies[app.ID]
	if m.closed {
		m.mu.Unlock()
		next.close()
		return nil, failure("app_unavailable", "Application manager is shutting down.")
	}
	m.serviceProxies[app.ID] = next
	m.mu.Unlock()
	if prev != nil {
		prev.close()
	}
	return next, nil
}

func (m *Manager) getOrStartVMProxy(ctx context.Context, app Record, desktopOrigin string) (*serviceProxy, error) {
	m.mu.Lock()
	existing := m.serviceProxies[app.ID]
	m.mu.Unlock()
	if existing != nil && existing.generation == app.Generation && existing.desktopOrigin == desktopOrigin && existing.vmTarget != nil {
		if err := existing.vmTarget.Validate(ctx); err == nil {
			return existing, nil
		}
	}

	if m.vmResolver == nil {
		return nil, failure("app_service_unavailable", "VM compute service is not configured on this workstation.")
	}
	vmTarget, err := m.vmResolver(ctx, app.Service.ProjectID, app.Service.Port)
	if err != nil {
		return nil, failure("app_service_unavailable", err.Error())
	}

	// Wrap VM target to preserve response header framing hygiene.
	upstream := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		vmTarget.ServeHTTP(&frameHeaderWriter{ResponseWriter: w, desktopOrigin: desktopOrigin}, r)
	})

	next, err := startServiceProxy(app.ID, app.Generation, desktopOrigin, upstream, vmTarget)
	if err != nil {
		return nil, err
	}

	m.mu.Lock()
	prev := m.serviceProxies[app.ID]
	if m.closed {
		m.mu.Unlock()
		next.close()
		return nil, failure("app_unavailable", "Application manager is shutting down.")
	}
	m.serviceProxies[app.ID] = next
	m.mu.Unlock()
	if prev != nil {
		prev.close()
	}
	return next, nil
}

type frameHeaderWriter struct {
	http.ResponseWriter
	desktopOrigin string
	wroteHeader   bool
}

func (w *frameHeaderWriter) WriteHeader(code int) {
	if !w.wroteHeader {
		w.wroteHeader = true
		w.Header().Del("X-Frame-Options")
		if csp := w.Header().Get("Content-Security-Policy"); csp != "" {
			w.Header().Set("Content-Security-Policy", replaceFrameAncestors(csp, w.desktopOrigin))
		} else {
			w.Header().Set("Content-Security-Policy", "frame-ancestors "+w.desktopOrigin)
		}
		w.Header().Set("Origin-Agent-Cluster", "?1")
		w.Header().Set("Referrer-Policy", "no-referrer")
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *frameHeaderWriter) Write(p []byte) (int, error) {
	if !w.wroteHeader {
		w.WriteHeader(http.StatusOK)
	}
	return w.ResponseWriter.Write(p)
}

func (w *frameHeaderWriter) Unwrap() http.ResponseWriter {
	return w.ResponseWriter
}

func (m *Manager) stopServiceProxy(appID string) {
	m.mu.Lock()
	p := m.serviceProxies[appID]
	delete(m.serviceProxies, appID)
	m.mu.Unlock()
	if p != nil {
		p.close()
	}
}

func (m *Manager) launchService(ctx context.Context, id string, isLocal bool, desktopOrigin string) (LaunchResult, error) {
	app, err := m.store.Get(ctx, id)
	if err != nil {
		return LaunchResult{}, err
	}
	if !app.Installed || !app.Enabled {
		return LaunchResult{}, failure("app_conflict", "Enable this application in Application Manager before opening it.")
	}
	if app.Kind != KindService || app.Service == nil {
		return LaunchResult{}, failure("invalid_app_request", "Launch endpoint applies only to service applications.")
	}

	svc := app.Service
	switch svc.TargetType {
	case ServiceTargetURL:
		return LaunchResult{
			Mode:        "embed",
			EmbedURL:    svc.URL,
			ExternalURL: svc.URL,
			Reachable:   true,
		}, nil

	case ServiceTargetLocal:
		localURL := fmt.Sprintf("http://127.0.0.1:%d%s", svc.Port, svc.Path)
		if !isLocal {
			if svc.RemoteURL != "" {
				return LaunchResult{
					Mode:        "remote-fallback",
					EmbedURL:    svc.RemoteURL,
					ExternalURL: svc.RemoteURL,
					Reachable:   true,
					Note:        "Opened via configured remote HTTPS URL.",
				}, nil
			}
			return LaunchResult{
				Mode:      "local-only",
				Reachable: false,
				Note:      fmt.Sprintf("This local service (127.0.0.1:%d) is available only on the local workstation. Configure a remote HTTPS URL or publish it via Cloudflare to open it remotely.", svc.Port),
			}, nil
		}
		reachable := probeLocalPort(ctx, svc.Port)
		proxy, err := m.getOrStartLocalProxy(app, desktopOrigin)
		if err != nil {
			return LaunchResult{}, err
		}
		return LaunchResult{
			Mode:        "embed",
			EmbedURL:    proxy.origin + svc.Path,
			ExternalURL: localURL,
			LocalURL:    localURL,
			Reachable:   reachable,
			Note:        serviceReachabilityNote(reachable, svc.Port),
		}, nil

	case ServiceTargetVM:
		if !isLocal {
			if svc.RemoteURL != "" {
				return LaunchResult{
					Mode:        "remote-fallback",
					EmbedURL:    svc.RemoteURL,
					ExternalURL: svc.RemoteURL,
					Reachable:   true,
					Note:        "Opened via configured published HTTPS URL.",
				}, nil
			}
			return LaunchResult{
				Mode:      "local-only",
				Reachable: false,
				Note:      "VM project services run on isolated local origins. Publish this service via Cloudflare and set its Remote URL to access it remotely.",
			}, nil
		}
		proxy, err := m.getOrStartVMProxy(ctx, app, desktopOrigin)
		if err != nil {
			return LaunchResult{
				Mode:      "unavailable",
				Reachable: false,
				Error:     err.Error(),
			}, nil
		}
		embedURL := proxy.origin + svc.Path
		return LaunchResult{
			Mode:        "embed",
			EmbedURL:    embedURL,
			ExternalURL: embedURL,
			Reachable:   true,
		}, nil

	default:
		return LaunchResult{}, failure("invalid_service_config", "Unsupported service target type.")
	}
}

func serviceReachabilityNote(reachable bool, port int) string {
	if reachable {
		return ""
	}
	return fmt.Sprintf("Nothing is currently listening on 127.0.0.1:%d. Start your local service and reload.", port)
}
