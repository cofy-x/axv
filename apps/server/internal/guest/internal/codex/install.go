package codex

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/codex/runtimepkg"
	"github.com/cofy-x/axv/apps/server/internal/platform/httpaccess"
)

const maxPushedCodexBytes = 1 << 30

// handlePushBinary receives a verified static Linux Codex binary streamed by
// the AXV host over vsock/guest transport and installs it atomically into
// ~/.local/bin/codex without requiring VM outbound internet access.
func (m *Manager) handlePushBinary(w http.ResponseWriter, r *http.Request) {
	expectedSHA := strings.ToLower(strings.TrimSpace(r.Header.Get(httpaccess.CodexSHA256Header)))
	if len(expectedSHA) != 64 {
		fail(w, http.StatusBadRequest, "invalid_digest", fmt.Errorf("missing or invalid %s header", httpaccess.CodexSHA256Header))
		return
	}
	if _, err := hex.DecodeString(expectedSHA); err != nil {
		fail(w, http.StatusBadRequest, "invalid_digest", fmt.Errorf("invalid %s hex digest", httpaccess.CodexSHA256Header))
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
	w.Header().Set(httpaccess.CodexPackageHeader, "1")
	if digest := runtimepkg.InstalledDigest(home, filepath.Join(home, ".local", "bin", "codex")); digest != "" {
		w.Header().Set(httpaccess.CodexSHA256Header, digest)
	}
	w.WriteHeader(http.StatusNoContent)
}

func (m *Manager) handlePackage(w http.ResponseWriter, r *http.Request) {
	home, err := os.UserHomeDir()
	if err == nil {
		err = runtimepkg.Receive(r.Context(), home, runtime.GOARCH, r.Header.Get(httpaccess.CodexSHA256Header), r.Body)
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
