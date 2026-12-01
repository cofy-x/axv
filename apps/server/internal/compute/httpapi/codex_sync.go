package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/codex/runtimepkg"
	"github.com/cofy-x/axv/apps/server/internal/codex/toolcache"
	"github.com/cofy-x/axv/apps/server/internal/compute"
	"github.com/cofy-x/axv/apps/server/internal/compute/artifacts"
	"github.com/cofy-x/axv/apps/server/internal/compute/control"
)

func hostCodexToolStore(service *control.Service) *toolcache.Store {
	base := service.DataDir()
	if strings.TrimSpace(base) == "" {
		base = os.TempDir()
	}
	return toolcache.New(filepath.Join(base, "codex-tools"))
}

// handleGuestCodexInfo proxies GET /v1/codex/info and enriches it with host
// tool-cache metadata so the UI knows whether instant host-push sync or an
// update is available without requiring VM outbound internet access.
func handleGuestCodexInfo(service *control.Service, access control.GuestAccess, token string, w http.ResponseWriter, r *http.Request) {
	transport := compute.GuestTransport(access.Machine, access.Driver)
	defer transport.CloseIdleConnections()

	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, "http://guest/v1/codex/info", nil)
	if err != nil {
		failure(w, err)
		return
	}
	req.Header.Set("Authorization", "Bearer "+token)

	resp, err := (&http.Client{Transport: transport, Timeout: 15 * time.Second}).Do(req)
	if err != nil {
		service.Logger.Error("guest.transport_failed", err, "machineId", access.Machine.ID)
		write(w, http.StatusServiceUnavailable, map[string]string{
			"code":  "guest_unavailable",
			"error": "The guest connection is unavailable. The machine or terminal was not replaced.",
		})
		return
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 256<<10))
	if err != nil {
		failure(w, err)
		return
	}
	if resp.StatusCode != http.StatusOK {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(resp.StatusCode)
		_, _ = w.Write(body)
		return
	}

	var payload map[string]any
	if err := json.Unmarshal(body, &payload); err != nil {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(body)
		return
	}

	arch := service.MachineArch(r.Context(), access.Machine.Spec.ImageID, access.Machine.Spec.Provider)
	if os.Getenv("AXV_VM_CODEX_BINARY") == "" {
		a, err := artifacts.CodexPackage(arch)
		if err != nil {
			failure(w, err)
			return
		}
		_, supportsPackage := payload["packageSha256"].(string)
		payload["hostBinaryAvailable"] = supportsPackage
		if !supportsPackage && payload["ready"] != true {
			payload["reason"] = "Update the Guest image to install a complete Codex runtime."
		}
		payload["hostCodexVersion"] = artifacts.CodexVersion
		installed, _ := payload["installed"].(bool)
		payload["updateAvailable"] = installed && supportsPackage && payload["packageSha256"] != a.SHA256
		write(w, http.StatusOK, payload)
		return
	}
	store := hostCodexToolStore(service)
	if art, ok := store.Info(r.Context(), arch); ok {
		payload["hostBinaryAvailable"] = true
		if art.Version != "" {
			payload["hostCodexVersion"] = art.Version
		}
		payload["hostCodexSha256"] = art.SHA256
		guestSHA, _ := payload["codexSha256"].(string)
		installed, _ := payload["installed"].(bool)
		payload["updateAvailable"] = installed && guestSHA != "" && !strings.EqualFold(guestSHA, art.SHA256)
	} else {
		payload["hostBinaryAvailable"] = false
		payload["updateAvailable"] = false
	}

	write(w, http.StatusOK, payload)
}

func pushCodexToGuest(ctx context.Context, service *control.Service, access control.GuestAccess, token string) (int, []byte, error) {
	arch := service.MachineArch(ctx, access.Machine.Spec.ImageID, access.Machine.Spec.Provider)
	transport := compute.GuestTransport(access.Machine, access.Driver)
	defer transport.CloseIdleConnections()

	endpoint := "binary"
	var art toolcache.Artifact
	if os.Getenv("AXV_VM_CODEX_BINARY") != "" {
		var err error
		art, err = hostCodexToolStore(service).Resolve(ctx, arch, false)
		if err != nil {
			return 0, nil, err
		}
	} else {
		pkg, err := artifacts.CodexPackage(arch)
		if err != nil {
			return 0, nil, err
		}
		probe, err := http.NewRequestWithContext(ctx, http.MethodHead, "http://guest/v1/codex/package", nil)
		if err != nil {
			return 0, nil, err
		}
		probe.Header.Set("Authorization", "Bearer "+token)
		response, err := (&http.Client{Transport: transport, Timeout: 15 * time.Second}).Do(probe)
		if err != nil {
			return 0, nil, err
		}
		response.Body.Close()
		if response.StatusCode == http.StatusNotFound || response.StatusCode == http.StatusMethodNotAllowed || (response.StatusCode < 300 && response.Header.Get("X-AXV-Codex-Package") != "1") {
			return 0, nil, fmt.Errorf("update the Guest image to install a complete Codex runtime")
		}
		if response.StatusCode != http.StatusNoContent {
			return 0, nil, fmt.Errorf("Guest package availability check returned HTTP %d", response.StatusCode)
		}
		if response.Header.Get("X-AXV-Codex-SHA256") == pkg.SHA256 {
			body, err := json.Marshal(map[string]string{"state": "succeeded", "version": artifacts.CodexVersion, "source": "host_package"})
			return http.StatusOK, body, err
		}
		path, err := runtimepkg.Cached(ctx, pkg)
		if err != nil {
			return 0, nil, err
		}
		art = toolcache.Artifact{Path: path, Size: pkg.Bytes, SHA256: pkg.SHA256, Version: artifacts.CodexVersion, Source: "host_package"}
		endpoint = "package"
	}
	file, err := os.Open(art.Path)
	if err != nil {
		return 0, nil, fmt.Errorf("open cached Codex binary: %w", err)
	}
	defer file.Close()

	req, err := http.NewRequestWithContext(ctx, http.MethodPut, "http://guest/v1/codex/"+endpoint, file)
	if err != nil {
		return 0, nil, err
	}
	req.ContentLength = art.Size
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/octet-stream")
	req.Header.Set("X-AXV-Codex-SHA256", art.SHA256)

	resp, err := (&http.Client{Transport: transport, Timeout: 2 * time.Minute}).Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound && endpoint == "package" {
		return 0, nil, fmt.Errorf("this Guest image requires an update to support complete Codex packages")
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	if err != nil {
		return resp.StatusCode, nil, err
	}
	if resp.StatusCode == http.StatusOK {
		var result map[string]any
		if json.Unmarshal(body, &result) == nil {
			if art.Version != "" {
				result["version"] = art.Version
			}
			result["source"] = art.Source
			if enriched, err := json.Marshal(result); err == nil {
				body = enriched
			}
		}
	}
	return resp.StatusCode, body, nil
}

func handleGuestCodexSync(service *control.Service, access control.GuestAccess, token string, w http.ResponseWriter, r *http.Request) {
	status, body, err := pushCodexToGuest(r.Context(), service, access, token)
	if err != nil {
		service.Logger.Error("guest.codex_sync_failed", err, "machineId", access.Machine.ID)
		write(w, http.StatusBadGateway, map[string]string{
			"code":  "codex_sync_failed",
			"error": err.Error(),
		})
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write(body)
}
