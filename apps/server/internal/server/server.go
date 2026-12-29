package server

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/apps"
	cfhttpapi "github.com/cofy-x/axv/apps/server/internal/cloudflare/httpapi"
	cfmanagement "github.com/cofy-x/axv/apps/server/internal/cloudflare/management"
	"github.com/cofy-x/axv/apps/server/internal/cloudflare/publish"
	"github.com/cofy-x/axv/apps/server/internal/codex"
	codexhttp "github.com/cofy-x/axv/apps/server/internal/codex/httpapi"
	computeclient "github.com/cofy-x/axv/apps/server/internal/compute/client"
	computegateway "github.com/cofy-x/axv/apps/server/internal/compute/gateway"
	"github.com/cofy-x/axv/apps/server/internal/compute/preview"
	"github.com/cofy-x/axv/apps/server/internal/config"
	"github.com/cofy-x/axv/apps/server/internal/githubreview"
	githubreviewhttp "github.com/cofy-x/axv/apps/server/internal/githubreview/httpapi"
	hostdirhttp "github.com/cofy-x/axv/apps/server/internal/hostdir/httpapi"
	notificationshttp "github.com/cofy-x/axv/apps/server/internal/notifications/httpapi"
	"github.com/cofy-x/axv/apps/server/internal/platform/diagnostics"
	"github.com/cofy-x/axv/apps/server/internal/platform/httpx"
	"github.com/cofy-x/axv/apps/server/internal/platform/netproxy"
	projectfileshttp "github.com/cofy-x/axv/apps/server/internal/projectfiles/httpapi"
	"github.com/cofy-x/axv/apps/server/internal/server/desktopapi"
	"github.com/cofy-x/axv/apps/server/internal/storage"
	"github.com/cofy-x/axv/apps/server/internal/terminal"
	"github.com/cofy-x/axv/apps/server/internal/webui"
	"github.com/cofy-x/axv/apps/server/internal/workflows"
	workflowhttp "github.com/cofy-x/axv/apps/server/internal/workflows/httpapi"
)

type ReviewVMOptions struct {
	ConfigPath string
	HostID     string
	ProjectID  string
	MachineID  string
}

type Options struct {
	LaunchID           string
	RunnerExecutable   string
	PreparationHandler http.Handler
	InstanceID         string
	Version            string
	ReviewVM           ReviewVMOptions
	Ready              func(string) error
}

type closerEntry struct {
	event   string
	wrapErr func(error) error
	close   func() error
}

// lifecycleStack closes registered subsystems in reverse startup order and
// collects close errors without interleaving defer blocks across RunContext.
type lifecycleStack struct {
	entries []closerEntry
}

func (l *lifecycleStack) add(event string, closeFn func() error, wrapErr func(error) error) {
	l.entries = append(l.entries, closerEntry{event: event, close: closeFn, wrapErr: wrapErr})
}

func (l *lifecycleStack) addVoid(closeFn func()) {
	l.entries = append(l.entries, closerEntry{close: func() error { closeFn(); return nil }})
}

func (l *lifecycleStack) closeAll(logger *diagnostics.Logger) error {
	var joined error
	for i := len(l.entries) - 1; i >= 0; i-- {
		entry := l.entries[i]
		if err := entry.close(); err != nil {
			if entry.event != "" && logger != nil {
				logger.Error(entry.event, err)
			}
			if entry.wrapErr != nil {
				joined = errors.Join(joined, entry.wrapErr(err))
			}
		}
	}
	return joined
}

func RunContext(ctx context.Context, settings config.Config, computeGateway *computegateway.Gateway, options Options) (result error) {
	netproxy.SetConfiguredProxy(settings.ProxyURL)
	logger := diagnostics.FromContext(ctx)
	var lifecycle lifecycleStack
	defer func() {
		result = errors.Join(result, lifecycle.closeAll(logger))
	}()
	listener, err := net.Listen("tcp", settings.Addr)
	if err != nil {
		return err
	}
	lifecycle.add("", listener.Close, nil)
	store, appsManager, terminals, codexSessions, codexAPI, err := openCoreServices(settings, options, computeGateway, &lifecycle, logger)
	if err != nil {
		return err
	}
	application := registerDesktopApplications(ctx, settings, computeGateway, options, store, appsManager, codexSessions, &lifecycle, logger)
	handler := newHandler(application, terminals, codexAPI)
	wireRemoteTransports(ctx, settings, options, application, handler, computeGateway, &lifecycle, logger)
	return serveDesktop(ctx, listener, settings, options, handler, terminals, codexSessions, codexAPI)
}

func openCoreServices(settings config.Config, options Options, computeGateway *computegateway.Gateway, lifecycle *lifecycleStack, logger *diagnostics.Logger) (*storage.Store, *apps.Manager, *terminal.Manager, *codex.Manager, *codexhttp.Handler, error) {
	if err := os.MkdirAll(settings.DataDir, 0700); err != nil {
		return nil, nil, nil, nil, nil, err
	}
	store, err := storage.Open(filepath.Join(settings.DataDir, "axv.sqlite"))
	if err != nil {
		return nil, nil, nil, nil, nil, err
	}
	lifecycle.add("", store.Close, nil)
	appsStore, err := apps.OpenShared(store.DB(), filepath.Join(settings.DataDir, "apps"))
	if err != nil {
		return nil, nil, nil, nil, nil, err
	}
	lifecycle.add("", appsStore.Close, nil)
	appsManager := apps.New(appsStore)
	appsManager.SetVMResolver(func(ctx context.Context, projectID string, port int) (apps.VMServiceTarget, error) {
		target, err := computeGateway.ResolveProjectPreview(ctx, projectID, port, computeclient.PreviewPolicy{
			ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) {
				http.Error(w, "The VM service is currently unavailable.", http.StatusServiceUnavailable)
			},
		})
		if err != nil {
			return nil, err
		}
		return vmPreviewTargetAdapter{target: target}, nil
	})
	lifecycle.addVoid(appsManager.Close)
	terminals := terminal.New()
	lifecycle.addVoid(terminals.Close)
	lifecycle.addVoid(computeGateway.Close)
	codexSessions, err := codex.New(store, codex.Options{
		DataDir:          settings.DataDir,
		ProfileHome:      settings.Home,
		ConfigPath:       settings.ConfigPath,
		WorkspaceDir:     settings.WorkspaceDir,
		ProxyURL:         settings.ProxyURL,
		TmuxSocket:       settings.TmuxSocket,
		RunnerExecutable: options.RunnerExecutable,
		Logger:           logger.With("component", "codex"),
	})
	if err != nil {
		return nil, nil, nil, nil, nil, err
	}
	codexAPI := codexhttp.New(codexSessions)
	lifecycle.addVoid(func() {
		codexSessions.Close()
		codexAPI.Close()
	})
	return store, appsManager, terminals, codexSessions, codexAPI, nil
}

func registerDesktopApplications(ctx context.Context, settings config.Config, computeGateway *computegateway.Gateway, options Options, store *storage.Store, appsManager *apps.Manager, codexSessions *codex.Manager, lifecycle *lifecycleStack, logger *diagnostics.Logger) *http.ServeMux {
	application := http.NewServeMux()
	reviewVMTargets, registryErr := githubreview.LoadReviewVMConfig(options.ReviewVM.ConfigPath)
	reviewErr := registryErr
	var reviews *githubreview.Service
	if reviewErr == nil {
		reviews, reviewErr = githubreview.Open(ctx, githubreview.Options{
			Directory: filepath.Join(settings.DataDir, "github-review"), ProxyURL: settings.ProxyURL,
			VMTests: githubreview.ComputeVMTests{Gateway: computeGateway,
				HostID: options.ReviewVM.HostID, ProjectID: options.ReviewVM.ProjectID,
				MachineID: options.ReviewVM.MachineID, RepositoryTargets: reviewVMTargets,
			},
		})
	}
	if reviewErr != nil {
		logger.Error("github_review.unavailable", reviewErr)
		githubreviewhttp.RegisterUnavailable(application, registryErr != nil)
	} else {
		githubreviewhttp.New(reviews).Register(application)
		lifecycle.add("github_review.close_failed", reviews.Close, func(error) error {
			return errors.New("close GitHub Review failed")
		})
	}
	workflowDir := filepath.Join(settings.DataDir, "workflows")
	flows, flowErr := workflows.Open(ctx, workflowDir, store, workflows.NewExecutor(filepath.Join(workflowDir, "executions"), settings.ProxyURL))
	if flowErr != nil {
		logger.Error("workflows.unavailable", flowErr)
	} else {
		lifecycle.add("workflows.close_failed", flows.Close, nil)
	}
	workflowhttp.Register(application, store, flows)
	workNotifications, notificationErr := workstationNotifications(ctx, settings.Home, codexSessions, computeGateway, reviews, flows)
	if notificationErr != nil {
		notificationshttp.RegisterUnavailable(application)
	} else {
		lifecycle.add("notifications.close_failed", workNotifications.Close, func(error) error {
			return errors.New("close notification delivery failed")
		})
		notificationshttp.New(workNotifications).Register(application)
	}
	previews := preview.New(ctx, preview.GatewayResolver(computeGateway))
	lifecycle.addVoid(previews.Close)
	previews.Register(application)
	appsManager.Register(application)
	projectfileshttp.Register(application, store)
	if options.InstanceID != "" {
		application.HandleFunc("GET /api/runtime", func(w http.ResponseWriter, r *http.Request) {
			runtimeInfo := map[string]string{"instanceId": options.InstanceID, "launchId": options.LaunchID}
			if options.Version != "" {
				runtimeInfo["version"] = options.Version
			}
			httpx.WriteJSON(w, http.StatusOK, runtimeInfo)
		})
	}
	if options.PreparationHandler != nil {
		application.Handle("/api/compute/preparation/", options.PreparationHandler)
	}
	application.Handle("/api/compute/", computeGateway)
	application.Handle("/", desktopapi.New(store, webui.Handler(), options.Version))
	return application
}

func wireRemoteTransports(ctx context.Context, settings config.Config, options Options, application *http.ServeMux, handler http.Handler, computeGateway *computegateway.Gateway, lifecycle *lifecycleStack, logger *diagnostics.Logger) {
	remote := newRemoteController(ctx, settings.Home, handler)
	lifecycle.add("remote.close_failed", remote.Close, func(err error) error {
		return fmt.Errorf("close remote access: %w", err)
	})
	application.Handle("GET /api/remote/status", remoteStatusHandler(options.InstanceID, remote.Status))
	application.Handle("PUT /api/remote", remoteSettingsHandler(remote))
	application.Handle("GET /api/doctor", doctorHandler(options.InstanceID, settings.Home, options.Version))
	application.Handle("POST /api/gc", gcHandler(options.InstanceID, settings.Home))
	boundOrigin := &boundOriginCell{}
	publications, publishErr := publish.New(ctx, publish.Options{Home: settings.Home, Gateway: computeGateway, Settings: func() (publish.Settings, error) {
		return cloudflarePublicationSettings(settings.Home, boundOrigin.Get())
	}})
	busy := func() bool { return true }
	validateDesktopOrigin := func(string) error {
		return errors.New("Publication isolation records are unavailable. Inspect the local profile before enabling Cloudflare desktop access.")
	}
	if publishErr != nil {
		logger.Error("cloudflare.publishing_unavailable", publishErr)
		application.HandleFunc("/api/cloudflare-publications", func(w http.ResponseWriter, r *http.Request) {
			cfhttpapi.WriteError(w, 503, "cloudflare_publishing_unavailable", "Cloudflare publication records could not be opened. Inspect the local profile; existing records were preserved.")
		})
		application.HandleFunc("/api/cloudflare-publications/", func(w http.ResponseWriter, r *http.Request) {
			cfhttpapi.WriteError(w, 503, "cloudflare_publishing_unavailable", "Cloudflare publication records could not be opened. Inspect the local profile; existing records were preserved.")
		})
	} else {
		lifecycle.add("cloudflare.publishing_close_failed", publications.Close, func(err error) error {
			return fmt.Errorf("close Cloudflare publishing: %w", err)
		})
		publications.Register(application)
		busy = publications.Busy
		validateDesktopOrigin = publications.ValidateDesktopOrigin
	}
	cloudflare := newCloudflareController(ctx, settings.Home, handler, validateDesktopOrigin, boundOrigin)
	lifecycle.add("cloudflare.close_failed", cloudflare.Close, func(err error) error {
		return fmt.Errorf("close Cloudflare access: %w", err)
	})
	application.Handle("GET /api/cloudflare/status", cfhttpapi.DesktopStatus(options.InstanceID, cloudflare.Status))
	application.Handle("PUT /api/cloudflare", cfhttpapi.DesktopSettings(cloudflare))
	cloudflareManagement := cfmanagement.New(ctx, cfmanagement.Options{Home: settings.Home, InstanceID: options.InstanceID, Desktop: cloudflare, Busy: busy, ValidateDesktopOrigin: validateDesktopOrigin})
	lifecycle.addVoid(cloudflareManagement.Close)
	cfhttpapi.New(cloudflareManagement).Register(application)
	application.Handle("GET /api/connection", connectionHandler(remote.Status, cloudflare.Status))
}

func serveDesktop(ctx context.Context, listener net.Listener, settings config.Config, options Options, handler http.Handler, terminals *terminal.Manager, codexSessions *codex.Manager, codexAPI *codexhttp.Handler) error {
	server := &http.Server{
		Addr:              settings.Addr,
		Handler:           localDesktopHandler(handler),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       60 * time.Second,
		WriteTimeout:      60 * time.Second,
		IdleTimeout:       120 * time.Second,
	}
	done := make(chan error, 1)
	go func() {
		done <- server.Serve(listener)
	}()
	// Launchers use the address of this bound listener, never another process's
	// health endpoint. Port zero lets development and tests allocate safely.
	address := listener.Addr().(*net.TCPAddr)
	advertised := address.IP
	if advertised.IsUnspecified() {
		if advertised.To4() != nil {
			advertised = net.ParseIP("127.0.0.1")
		} else {
			advertised = net.IPv6loopback
		}
	}
	actualURL := "http://" + net.JoinHostPort(advertised.String(), fmt.Sprint(address.Port))
	if options.Ready != nil {
		if err := options.Ready(actualURL); err != nil {
			_ = server.Close()
			return err
		}
	}
	fmt.Printf("DESKTOP_READY %s\n", actualURL)
	log.Printf("axv desktop: %s (data: %s)", actualURL, settings.DataDir)
	select {
	case err := <-done:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	case <-ctx.Done():
	}
	shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	// HTTP Shutdown excludes hijacked connections; close shells explicitly first.
	terminals.Close()
	codexSessions.Close()
	codexAPI.Close()
	return server.Shutdown(shutdown)
}

func newHandler(application http.Handler, terminals *terminal.Manager, codexAPI *codexhttp.Handler) http.Handler {
	mux := http.NewServeMux()
	codexAPI.Register(mux)
	hostdirhttp.Register(mux)
	mux.HandleFunc("GET /api/terminal/info", terminals.Info)
	mux.HandleFunc("GET /api/terminal", terminals.Connect)
	mux.Handle("/", application)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Origin-Agent-Cluster", "?1")
		w.Header().Set("Content-Security-Policy", "frame-ancestors 'none'; frame-src 'self' http://*.localhost:* https:")
		// Sandboxed extensions and independent preview ports have no direct
		// API authority. Browser GETs may omit Origin, so reject both cross-site
		// and same-site cross-origin Fetch Metadata before any API handler.
		fetchSite := r.Header.Get("Sec-Fetch-Site")
		if pathWithin(r.URL.Path, "/api") && (r.Header.Get("Origin") == "null" || fetchSite == "cross-site" || fetchSite == "same-site") {
			httpx.WriteError(w, http.StatusForbidden, "sandbox_request_forbidden", "Open this operation from the AXV desktop.")
			return
		}
		mux.ServeHTTP(w, r)
	})
}

type vmPreviewTargetAdapter struct {
	target computeclient.PreviewTarget
}

func (a vmPreviewTargetAdapter) Validate(ctx context.Context) error {
	return a.target.Validate(ctx)
}

func (a vmPreviewTargetAdapter) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	a.target.Handler.ServeHTTP(w, r)
}

func (a vmPreviewTargetAdapter) Close() {
	a.target.Close()
}
