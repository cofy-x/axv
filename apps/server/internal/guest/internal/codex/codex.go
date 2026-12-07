package codex

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/codex"
	codexhttp "github.com/cofy-x/axv/apps/server/internal/codex/httpapi"
	"github.com/cofy-x/axv/apps/server/internal/codex/runtimepkg"
	notificationevent "github.com/cofy-x/axv/apps/server/internal/notifications/event"
	"github.com/cofy-x/axv/apps/server/internal/platform/httpx"
	"github.com/cofy-x/axv/apps/server/internal/storage"
)

type Host interface {
	Context() context.Context
	ProjectRoot() string
	Directory(rel string) (string, error)
}

type InstallStatus struct {
	State     string `json:"state"`
	Message   string `json:"message,omitempty"`
	UpdatedAt string `json:"updatedAt,omitempty"`
}

type Info struct {
	codex.Info
	AuthMode           string        `json:"authMode"`
	HostProxyAvailable bool          `json:"hostProxyAvailable"`
	HostProxyMode      string        `json:"hostProxyMode,omitempty"`
	CodexSHA256        string        `json:"codexSha256,omitempty"`
	CodexSource        string        `json:"codexSource,omitempty"`
	PackageSHA         string        `json:"packageSha256"`
	FullAutoDefault    bool          `json:"fullAutoDefault"`
	Install            InstallStatus `json:"install"`
}

type Manager struct {
	host    Host
	mu      sync.Mutex
	store   *storage.Store
	manager *codex.Manager
	handler *codexhttp.Handler
	mux     *http.ServeMux
	proxy   guestProxyBridge

	installMu sync.Mutex
	install   InstallStatus
}

func New(host Host) *Manager {
	return &Manager{
		host:    host,
		install: InstallStatus{State: "idle"},
	}
}

func (m *Manager) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /v1/codex/info", m.handleInfo)
	mux.HandleFunc("GET /v1/codex/install", m.handleInstallStatus)
	mux.HandleFunc("POST /v1/codex/install", m.handleInstallStart)
	mux.HandleFunc("HEAD /v1/codex/package", m.handlePackageStatus)
	mux.HandleFunc("PUT /v1/codex/package", m.handlePackage)
	mux.HandleFunc("PUT /v1/codex/binary", m.handlePushBinary)
	mux.HandleFunc("POST /v1/codex/sessions", m.handleCreateSession)
	mux.HandleFunc("GET /v1/codex/notifications", m.handleNotifications)
	mux.HandleFunc("POST /v1/codex/notifications/resolve", m.handleResolveNotification)
	mux.HandleFunc("/v1/codex/", m.handleProxy)
}

func (m *Manager) Close() {
	m.mu.Lock()
	handler := m.handler
	manager := m.manager
	store := m.store
	m.handler, m.manager, m.store, m.mux = nil, nil, nil, nil
	m.mu.Unlock()
	m.proxy.close()
	if handler != nil {
		handler.Close()
	}
	if manager != nil {
		manager.Close()
	}
	if store != nil {
		_ = store.Close()
	}
}

func (m *Manager) Ensure() error {
	_, _, err := m.ensure()
	return err
}

func (m *Manager) SetMuxForTest(mux *http.ServeMux) {
	m.mu.Lock()
	m.mux = mux
	m.mu.Unlock()
}

func (m *Manager) ProxySessionSettingsForTest(ctx context.Context, profileHome string) ProxySessionSettings {
	return m.proxy.sessionSettings(ctx, profileHome)
}

func respond(w http.ResponseWriter, status int, value any) {
	httpx.WriteJSON(w, status, value)
}

func fail(w http.ResponseWriter, status int, code string, err error) {
	httpx.WriteError(w, status, code, err.Error())
}

func (m *Manager) ensure() (*codex.Manager, *http.ServeMux, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.manager != nil && m.mux != nil {
		return m.manager, m.mux, nil
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return nil, nil, fmt.Errorf("guest home directory is unavailable")
	}
	profileHome := filepath.Join(home, ".local", "share", "axv", "codex")
	dataDir := filepath.Join(profileHome, "data")
	if err := os.MkdirAll(filepath.Join(profileHome, "run", "codex"), 0700); err != nil {
		return nil, nil, err
	}
	if err := os.MkdirAll(dataDir, 0700); err != nil {
		return nil, nil, err
	}
	store, err := storage.Open(filepath.Join(dataDir, "codex.sqlite"))
	if err != nil {
		return nil, nil, err
	}
	exe, err := os.Executable()
	if err != nil {
		_ = store.Close()
		return nil, nil, err
	}
	proxySettings := func() ProxySessionSettings {
		if detectLocalCodexAuth() != "none" {
			return ProxySessionSettings{}
		}
		return m.proxy.sessionSettings(m.host.Context(), profileHome)
	}
	manager, err := codex.New(store, codex.Options{
		DataDir:          dataDir,
		ProfileHome:      profileHome,
		WorkspaceDir:     m.host.ProjectRoot(),
		RunnerExecutable: exe,
		RunnerSubcommand: "codex-runner",
		DefaultFullAuto:  true,
		ExtraEnv: func() []string {
			return proxySettings().Env
		},
		ExtraConfig: func() []string {
			return proxySettings().Config
		},
		HistoryHome: func() string {
			return proxySettings().HistoryHome
		},
	})
	if err != nil {
		_ = store.Close()
		return nil, nil, err
	}
	handler := codexhttp.NewGuest(manager)
	mux := http.NewServeMux()
	handler.RegisterAt(mux, "/v1/codex")
	m.store, m.manager, m.handler, m.mux = store, manager, handler, mux
	return manager, mux, nil
}

func detectLocalCodexAuth() string {
	if strings.TrimSpace(os.Getenv("OPENAI_API_KEY")) != "" {
		return "api_key"
	}
	codexHome := strings.TrimSpace(os.Getenv("CODEX_HOME"))
	if codexHome == "" {
		if home, err := os.UserHomeDir(); err == nil && home != "" {
			codexHome = filepath.Join(home, ".codex")
		}
	}
	if codexHome != "" {
		if info, err := os.Stat(filepath.Join(codexHome, "auth.json")); err == nil && !info.IsDir() && info.Size() > 2 {
			return "oauth"
		}
	}
	return "none"
}

func codexBinaryMetadata(codexPath string) (shaHex, source string) {
	if strings.TrimSpace(codexPath) == "" {
		return "", ""
	}
	clean := filepath.Clean(codexPath)
	switch {
	case strings.HasPrefix(clean, "/opt/axv-tools/"):
		source = "tools_disk"
	case strings.Contains(clean, string(filepath.Separator)+".local"+string(filepath.Separator)+"bin"+string(filepath.Separator)):
		source = "local_bin"
	default:
		source = "system"
	}
	file, err := os.Open(clean)
	if err != nil {
		return "", source
	}
	defer file.Close()
	hasher := sha256.New()
	if _, err := io.Copy(hasher, io.LimitReader(file, maxPushedCodexBytes)); err != nil {
		return "", source
	}
	return hex.EncodeToString(hasher.Sum(nil)), source
}

func (m *Manager) handleInfo(w http.ResponseWriter, r *http.Request) {
	manager, _, err := m.ensure()
	if err != nil {
		fail(w, http.StatusServiceUnavailable, "codex_unavailable", err)
		return
	}
	info, err := manager.Info(r.Context())
	if err != nil {
		fail(w, http.StatusServiceUnavailable, "codex_unavailable", err)
		return
	}
	proxyHealth, hostProxy := m.proxy.probeInfo(r.Context())
	authMode := detectLocalCodexAuth()
	if authMode == "none" && hostProxy {
		authMode = "proxy"
	}
	codexSHA, codexSource := codexBinaryMetadata(info.CodexPath)
	home, _ := os.UserHomeDir()
	packageSHA := runtimepkg.InstalledDigest(home, info.CodexPath)
	m.installMu.Lock()
	install := m.install
	m.installMu.Unlock()
	respond(w, http.StatusOK, Info{
		Info:               info,
		PackageSHA:         packageSHA,
		AuthMode:           authMode,
		HostProxyAvailable: hostProxy,
		HostProxyMode:      proxyHealth.Mode,
		CodexSHA256:        codexSHA,
		CodexSource:        codexSource,
		FullAutoDefault:    true,
		Install:            install,
	})
}

const maxPushedCodexBytes = 1 << 30

// handlePushBinary receives a verified static Linux Codex binary streamed by
// the AXV host over vsock/guest transport and installs it atomically into
// ~/.local/bin/codex without requiring VM outbound internet access.
func (m *Manager) handlePushBinary(w http.ResponseWriter, r *http.Request) {
	expectedSHA := strings.ToLower(strings.TrimSpace(r.Header.Get("X-AXV-Codex-SHA256")))
	if len(expectedSHA) != 64 {
		fail(w, http.StatusBadRequest, "invalid_digest", fmt.Errorf("missing or invalid X-AXV-Codex-SHA256 header"))
		return
	}
	if _, err := hex.DecodeString(expectedSHA); err != nil {
		fail(w, http.StatusBadRequest, "invalid_digest", fmt.Errorf("invalid X-AXV-Codex-SHA256 hex digest"))
		return
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		fail(w, http.StatusServiceUnavailable, "home_unavailable", fmt.Errorf("guest home directory is unavailable"))
		return
	}
	binDir := filepath.Join(home, ".local", "bin")
	if err := os.MkdirAll(binDir, 0755); err != nil {
		fail(w, http.StatusInternalServerError, "install_failed", err)
		return
	}

	tmp, err := os.CreateTemp(binDir, ".codex-push-*.tmp")
	if err != nil {
		fail(w, http.StatusInternalServerError, "install_failed", err)
		return
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()

	reader := http.MaxBytesReader(w, r.Body, maxPushedCodexBytes)
	hasher := sha256.New()
	var magic [4]byte
	var magicRead int
	buf := make([]byte, 64<<10)
	var total int64
	for {
		n, readErr := reader.Read(buf)
		if n > 0 {
			chunk := buf[:n]
			if magicRead < 4 {
				copied := copy(magic[magicRead:], chunk)
				magicRead += copied
			}
			if _, werr := tmp.Write(chunk); werr != nil {
				_ = tmp.Close()
				fail(w, http.StatusInternalServerError, "install_failed", werr)
				return
			}
			_, _ = hasher.Write(chunk)
			total += int64(n)
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			_ = tmp.Close()
			fail(w, http.StatusBadRequest, "invalid_binary", fmt.Errorf("read Codex binary stream: %w", readErr))
			return
		}
	}
	if total < 64 || magic != [4]byte{0x7f, 'E', 'L', 'F'} {
		_ = tmp.Close()
		fail(w, http.StatusBadRequest, "invalid_binary", fmt.Errorf("pushed Codex payload is not an ELF executable"))
		return
	}
	actualSHA := hex.EncodeToString(hasher.Sum(nil))
	if actualSHA != expectedSHA {
		_ = tmp.Close()
		fail(w, http.StatusBadRequest, "digest_mismatch", fmt.Errorf("Codex binary SHA-256 mismatch"))
		return
	}
	if err := tmp.Chmod(0755); err != nil {
		_ = tmp.Close()
		fail(w, http.StatusInternalServerError, "install_failed", err)
		return
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		fail(w, http.StatusInternalServerError, "install_failed", err)
		return
	}
	if err := tmp.Close(); err != nil {
		fail(w, http.StatusInternalServerError, "install_failed", err)
		return
	}
	target := filepath.Join(binDir, "codex")
	if err := os.Rename(tmpPath, target); err != nil {
		fail(w, http.StatusInternalServerError, "install_failed", err)
		return
	}
	cleanup = false

	status := InstallStatus{
		State:     "succeeded",
		Message:   "Codex CLI synced from host cache to ~/.local/bin/codex.",
		UpdatedAt: time.Now().UTC().Format(time.RFC3339),
	}
	m.installMu.Lock()
	m.install = status
	m.installMu.Unlock()
	respond(w, http.StatusOK, map[string]any{
		"state":   status.State,
		"message": status.Message,
		"path":    target,
		"sha256":  actualSHA,
		"size":    total,
	})
}

func (m *Manager) handlePackageStatus(w http.ResponseWriter, r *http.Request) {
	home, err := os.UserHomeDir()
	if err != nil {
		fail(w, http.StatusInternalServerError, "home_unavailable", err)
		return
	}
	w.Header().Set("X-AXV-Codex-Package", "1")
	if digest := runtimepkg.InstalledDigest(home, filepath.Join(home, ".local", "bin", "codex")); digest != "" {
		w.Header().Set("X-AXV-Codex-SHA256", digest)
	}
	w.WriteHeader(http.StatusNoContent)
}

func (m *Manager) handlePackage(w http.ResponseWriter, r *http.Request) {
	home, err := os.UserHomeDir()
	if err == nil {
		err = runtimepkg.Receive(r.Context(), home, runtime.GOARCH, r.Header.Get("X-AXV-Codex-SHA256"), r.Body)
	}
	if err != nil {
		fail(w, http.StatusBadRequest, "codex_package_failed", err)
		return
	}
	respond(w, http.StatusOK, map[string]string{"state": "succeeded", "source": "host_package"})
}

func (m *Manager) handleInstallStatus(w http.ResponseWriter, _ *http.Request) {
	m.installMu.Lock()
	status := m.install
	m.installMu.Unlock()
	respond(w, http.StatusOK, status)
}

func (m *Manager) handleInstallStart(w http.ResponseWriter, _ *http.Request) {
	m.installMu.Lock()
	if m.install.State == "running" {
		status := m.install
		m.installMu.Unlock()
		respond(w, http.StatusAccepted, status)
		return
	}
	now := time.Now().UTC().Format(time.RFC3339)
	m.install = InstallStatus{
		State:     "running",
		Message:   "Installing official Codex CLI into VM root disk (~/.local/bin/codex)…",
		UpdatedAt: now,
	}
	status := m.install
	m.installMu.Unlock()

	go m.runInstall()
	respond(w, http.StatusAccepted, status)
}

func (m *Manager) runInstall() {
	finish := func(state, message string) {
		m.installMu.Lock()
		m.install = InstallStatus{
			State:     state,
			Message:   message,
			UpdatedAt: time.Now().UTC().Format(time.RFC3339),
		}
		m.installMu.Unlock()
	}

	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		finish("failed", "Guest home directory is unavailable.")
		return
	}
	ctx, cancel := context.WithTimeout(m.host.Context(), 10*time.Minute)
	defer cancel()
	err = runtimepkg.InstallCached(ctx, home, runtime.GOARCH)
	if err != nil {
		finish("failed", err.Error())
		return
	}
	finish("succeeded", "Official Codex CLI installed in ~/.local/bin/codex.")
}

func (m *Manager) handleCreateSession(w http.ResponseWriter, r *http.Request) {
	_, mux, err := m.ensure()
	if err != nil {
		fail(w, http.StatusServiceUnavailable, "codex_unavailable", err)
		return
	}
	var payload map[string]any
	err = httpx.DecodeJSON(w, r, &payload, httpx.DecodeOptions{MaxBytes: 16 << 10, RequireObject: true})
	if errors.Is(err, httpx.ErrBodyTooLarge) {
		fail(w, http.StatusBadRequest, "invalid_json", fmt.Errorf("could not read request body"))
		return
	}
	if err != nil || payload == nil {
		fail(w, http.StatusBadRequest, "invalid_json", fmt.Errorf("expected a JSON object"))
		return
	}
	projectPath, _ := payload["projectPath"].(string)
	rel := strings.TrimPrefix(strings.TrimPrefix(projectPath, m.host.ProjectRoot()), "/")
	resolved, err := m.host.Directory(rel)
	if err != nil {
		fail(w, http.StatusBadRequest, "invalid_directory", err)
		return
	}
	payload["projectPath"] = resolved
	rewritten, err := json.Marshal(payload)
	if err != nil {
		fail(w, http.StatusInternalServerError, "internal_error", err)
		return
	}
	clone := r.Clone(r.Context())
	clone.Body = io.NopCloser(bytes.NewReader(rewritten))
	clone.ContentLength = int64(len(rewritten))
	mux.ServeHTTP(w, clone)
}

func (m *Manager) handleNotifications(w http.ResponseWriter, r *http.Request) {
	manager, _, err := m.ensure()
	if err != nil {
		fail(w, http.StatusServiceUnavailable, "codex_unavailable", err)
		return
	}
	batches, err := manager.NotificationSources(r.Context(), map[string]uint64{})
	if err != nil {
		fail(w, http.StatusServiceUnavailable, "notification_activity_unavailable", err)
		return
	}
	respond(w, http.StatusOK, map[string]any{"batches": batches})
}

func (m *Manager) handleResolveNotification(w http.ResponseWriter, r *http.Request) {
	manager, _, err := m.ensure()
	if err != nil {
		fail(w, http.StatusServiceUnavailable, "codex_unavailable", err)
		return
	}
	var target notificationevent.Target
	if err := httpx.DecodeJSON(w, r, &target, httpx.DecodeOptions{MaxBytes: 16 << 10}); err != nil {
		fail(w, http.StatusBadRequest, "invalid_json", err)
		return
	}
	local := target
	local.HostID, local.MachineID, local.MachineName = "", "", ""
	resolution, err := manager.ResolveNotification(r.Context(), local)
	if err != nil {
		fail(w, http.StatusServiceUnavailable, "notification_activity_unavailable", err)
		return
	}
	resolution.Target = target
	respond(w, http.StatusOK, resolution)
}

func (m *Manager) handleProxy(w http.ResponseWriter, r *http.Request) {
	_, mux, err := m.ensure()
	if err != nil {
		fail(w, http.StatusServiceUnavailable, "codex_unavailable", err)
		return
	}
	mux.ServeHTTP(w, r)
}
