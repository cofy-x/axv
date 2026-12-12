package httpapi

import (
	"context"
	"crypto/sha256"
	"debug/elf"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/cofy-x/axv/apps/server/internal/codex/runtimepkg"
	"github.com/cofy-x/axv/apps/server/internal/compute"
	guestproto "github.com/cofy-x/axv/apps/server/internal/guest/protocol"
)

func TestComputeProxiesGuestCodexRoutesWhenCapabilityDeclared(t *testing.T) {
	service, spec := operationService(t)
	created, err := service.Create(context.Background(), compute.CreateRequest{RequestID: "test-codex-proxy", Spec: spec, Start: true})
	if err != nil {
		t.Fatal(err)
	}
	op, found, err := service.Store.Claim(context.Background())
	if err != nil || !found {
		t.Fatalf("claim: %v, %v", found, err)
	}
	if err = service.Store.Finish(context.Background(), op, compute.Observation{Status: "running", Ready: true}, nil); err != nil {
		t.Fatal(err)
	}

	capabilities := []string{"exec", "terminals", "codex"}
	var gotPath, packageDigest string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/health" {
			_ = json.NewEncoder(w).Encode(guestproto.Health{
				Version:      guestproto.Version,
				MachineID:    created.Machine.ID,
				BootID:       "boot-codex",
				Ready:        true,
				Capabilities: capabilities,
			})
			return
		}
		gotPath = r.URL.Path
		if r.Method == http.MethodHead && gotPath == "/v1/codex/package" && packageDigest != "" {
			w.Header().Set("X-AXV-Codex-Package", "1")
			w.Header().Set("X-AXV-Codex-SHA256", packageDigest)
			w.WriteHeader(http.StatusNoContent)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"ready": true, "authMode": "proxy", "fullAutoDefault": true})
	}))
	t.Cleanup(server.Close)
	service.Drivers = map[string]compute.Driver{"lima": accessDriver{address: strings.TrimPrefix(server.URL, "http://")}}
	service.rebuild()

	// Forwarded when "codex" capability is declared.
	req := httptest.NewRequest(http.MethodGet, "/v1/machines/"+created.Machine.ID+"/guest/codex/info", nil)
	req.Header.Set("X-AXV-Host-ID", service.Store.HostID)
	res := httptest.NewRecorder()
	Handler(service.Service).ServeHTTP(res, req)
	if res.Code != http.StatusOK || gotPath != "/v1/codex/info" {
		t.Fatalf("expected 200 and forwarded /v1/codex/info, got %d (path=%q): %s", res.Code, gotPath, res.Body.String())
	}

	// Old guests and already-installed packages are handled before a download.
	t.Setenv("AXV_VM_CODEX_BINARY", "")
	arch := service.MachineArch(t.Context(), created.Machine.Spec.ImageID, created.Machine.Spec.Provider)
	pkg, err := runtimepkg.LinuxArchive(arch)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		digest string
		status int
	}{{"", http.StatusBadGateway}, {pkg.SHA256, http.StatusOK}} {
		packageDigest = tc.digest
		req := httptest.NewRequest(http.MethodPost, "/v1/machines/"+created.Machine.ID+"/guest/codex/sync", nil)
		req.Header.Set("X-AXV-Host-ID", service.Store.HostID)
		res := httptest.NewRecorder()
		Handler(service.Service).ServeHTTP(res, req)
		if res.Code != tc.status || gotPath != "/v1/codex/package" {
			t.Fatalf("package probe: %d %s %s", res.Code, gotPath, res.Body.String())
		}
	}
	// Rejected with 503 unsupported when "codex" capability is absent.
	capabilities = []string{"exec", "terminals"}
	gotPath = ""
	req = httptest.NewRequest(http.MethodGet, "/v1/machines/"+created.Machine.ID+"/guest/codex/info", nil)
	req.Header.Set("X-AXV-Host-ID", service.Store.HostID)
	res = httptest.NewRecorder()
	Handler(service.Service).ServeHTTP(res, req)
	if res.Code != http.StatusServiceUnavailable || !strings.Contains(res.Body.String(), `"code":"unsupported"`) || gotPath != "" {
		t.Fatalf("expected 503 unsupported without forwarding, got %d (path=%q): %s", res.Code, gotPath, res.Body.String())
	}
}

func TestComputeHostPushesCodexBinaryAndEnrichesInfo(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("host static Linux ELF reuse test runs on linux")
	}
	service, spec := operationService(t)
	created, err := service.Create(context.Background(), compute.CreateRequest{RequestID: "test-codex-sync", Spec: spec, Start: true})
	if err != nil {
		t.Fatal(err)
	}
	op, found, err := service.Store.Claim(context.Background())
	if err != nil || !found {
		t.Fatalf("claim: %v, %v", found, err)
	}
	if err = service.Store.Finish(context.Background(), op, compute.Observation{Status: "running", Ready: true}, nil); err != nil {
		t.Fatal(err)
	}

	// Build minimal static Linux ELF matching runtime.GOARCH.
	machine := elf.EM_X86_64
	if runtime.GOARCH == "arm64" {
		machine = elf.EM_AARCH64
	}
	elfBytes := make([]byte, 120)
	copy(elfBytes[0:4], []byte{0x7f, 'E', 'L', 'F'})
	elfBytes[4] = byte(elf.ELFCLASS64)
	elfBytes[5] = byte(elf.ELFDATA2LSB)
	elfBytes[6] = byte(elf.EV_CURRENT)
	binary.LittleEndian.PutUint16(elfBytes[16:18], uint16(elf.ET_DYN))
	binary.LittleEndian.PutUint16(elfBytes[18:20], uint16(machine))
	binary.LittleEndian.PutUint32(elfBytes[20:24], uint32(elf.EV_CURRENT))
	binary.LittleEndian.PutUint64(elfBytes[32:40], 64)
	binary.LittleEndian.PutUint16(elfBytes[52:54], 64)
	binary.LittleEndian.PutUint16(elfBytes[54:56], 56)
	binary.LittleEndian.PutUint16(elfBytes[56:58], 1)
	binary.LittleEndian.PutUint32(elfBytes[64:68], uint32(elf.PT_LOAD))

	hostBin := filepath.Join(t.TempDir(), "codex-static")
	if err := os.WriteFile(hostBin, elfBytes, 0755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("AXV_VM_CODEX_BINARY", hostBin)
	expectedSHA := sha256.Sum256(elfBytes)
	expectedHex := hex.EncodeToString(expectedSHA[:])

	var pushedSHA string
	var pushedBytes []byte
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/health":
			_ = json.NewEncoder(w).Encode(guestproto.Health{
				Version:      guestproto.Version,
				MachineID:    created.Machine.ID,
				BootID:       "boot-sync",
				Ready:        true,
				Capabilities: []string{"exec", "terminals", "codex"},
			})
		case "/v1/codex/info":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"installed":   true,
				"ready":       true,
				"codexSha256": strings.Repeat("0", 64),
			})
		case "/v1/codex/binary":
			pushedSHA = r.Header.Get("X-AXV-Codex-SHA256")
			pushedBytes, _ = io.ReadAll(r.Body)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"state":   "succeeded",
				"message": "synced",
				"sha256":  pushedSHA,
			})
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(server.Close)
	service.Drivers = map[string]compute.Driver{"lima": accessDriver{address: strings.TrimPrefix(server.URL, "http://")}}
	service.rebuild()

	// Enriched /guest/codex/info reports hostBinaryAvailable + updateAvailable.
	req := httptest.NewRequest(http.MethodGet, "/v1/machines/"+created.Machine.ID+"/guest/codex/info", nil)
	req.Header.Set("X-AXV-Host-ID", service.Store.HostID)
	res := httptest.NewRecorder()
	Handler(service.Service).ServeHTTP(res, req)
	if res.Code != http.StatusOK {
		t.Fatalf("GET /guest/codex/info = %d: %s", res.Code, res.Body.String())
	}
	var enriched map[string]any
	if err := json.Unmarshal(res.Body.Bytes(), &enriched); err != nil {
		t.Fatal(err)
	}
	if enriched["hostBinaryAvailable"] != true || enriched["updateAvailable"] != true || enriched["hostCodexSha256"] != expectedHex {
		t.Fatalf("unexpected enriched info: %+v", enriched)
	}

	// POST /guest/codex/sync streams the static ELF binary over the guest transport.
	req = httptest.NewRequest(http.MethodPost, "/v1/machines/"+created.Machine.ID+"/guest/codex/sync", nil)
	req.Header.Set("X-AXV-Host-ID", service.Store.HostID)
	res = httptest.NewRecorder()
	Handler(service.Service).ServeHTTP(res, req)
	if res.Code != http.StatusOK {
		t.Fatalf("POST /guest/codex/sync = %d: %s", res.Code, res.Body.String())
	}
	if pushedSHA != expectedHex || string(pushedBytes) != string(elfBytes) {
		t.Fatalf("pushed binary mismatch: sha=%q want=%q len=%d", pushedSHA, expectedHex, len(pushedBytes))
	}
}
