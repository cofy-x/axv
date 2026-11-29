// Package toolcache manages a single host-side cache of official static Linux
// Codex CLI binaries per target architecture for Firecracker read-only tool
// disks and vsock hot-push delivery into isolated guest VMs.
package toolcache

import (
	"archive/tar"
	"bufio"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"debug/elf"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

const (
	// DefaultReleaseBaseURL points to official OpenAI Codex GitHub release assets.
	DefaultReleaseBaseURL = "https://github.com/openai/codex/releases/latest/download"
	maxArchiveBytes       = 256 << 20
	maxBinaryBytes        = 256 << 20
)

// Artifact describes a verified static Linux Codex binary cached on the host.
type Artifact struct {
	Arch    string `json:"arch"`
	Path    string `json:"path"`
	SHA256  string `json:"sha256"`
	Version string `json:"version,omitempty"`
	Size    int64  `json:"size"`
	Source  string `json:"source"`
}

// Store resolves and caches static Linux Codex binaries on the host.
type Store struct {
	rootDir        string
	releaseBaseURL string
	proxyURL       string

	mu sync.Mutex
}

// New creates a host Codex tool cache rooted at rootDir.
func New(rootDir string) *Store {
	baseURL := strings.TrimSpace(os.Getenv("AXV_VM_CODEX_RELEASE_URL"))
	if baseURL == "" {
		baseURL = DefaultReleaseBaseURL
	}
	proxyURL := strings.TrimSpace(os.Getenv("AXV_VM_CODEX_PROXY_URL"))
	if proxyURL == "" {
		proxyURL = strings.TrimSpace(os.Getenv("CODEX_MY_PROXY_URL"))
	}
	return &Store{
		rootDir:        rootDir,
		releaseBaseURL: strings.TrimRight(baseURL, "/"),
		proxyURL:       proxyURL,
	}
}

// NormalizeArch maps Go/Linux architecture identifiers onto amd64 or arm64.
func NormalizeArch(arch string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(arch)) {
	case "", "amd64", "x86_64":
		return "amd64", nil
	case "arm64", "aarch64":
		return "arm64", nil
	default:
		return "", fmt.Errorf("unsupported target architecture %q", arch)
	}
}

func assetName(arch string) (string, error) {
	norm, err := NormalizeArch(arch)
	if err != nil {
		return "", err
	}
	if norm == "arm64" {
		return "codex-aarch64-unknown-linux-musl.tar.gz", nil
	}
	return "codex-x86_64-unknown-linux-musl.tar.gz", nil
}

// VerifyStaticELF ensures path is a statically linked 64-bit Linux ELF binary
// matching targetArch so it can run inside any guest Linux distro without glibc drift.
func VerifyStaticELF(path, targetArch string) error {
	norm, err := NormalizeArch(targetArch)
	if err != nil {
		return err
	}
	file, err := elf.Open(path)
	if err != nil {
		return fmt.Errorf("not a valid ELF executable: %w", err)
	}
	defer file.Close()
	if file.Class != elf.ELFCLASS64 {
		return fmt.Errorf("expected 64-bit ELF executable, got %s", file.Class)
	}
	wantMachine := elf.EM_X86_64
	if norm == "arm64" {
		wantMachine = elf.EM_AARCH64
	}
	if file.Machine != wantMachine {
		return fmt.Errorf("ELF architecture mismatch: got %s, want %s", file.Machine, wantMachine)
	}
	for _, prog := range file.Progs {
		if prog.Type == elf.PT_INTERP {
			return errors.New("Codex binary is dynamically linked (PT_INTERP present); expected static musl binary")
		}
	}
	return nil
}

func hashFile(path string) (string, int64, error) {
	file, err := os.Open(path)
	if err != nil {
		return "", 0, err
	}
	defer file.Close()
	hasher := sha256.New()
	n, err := io.Copy(hasher, io.LimitReader(file, maxBinaryBytes+1))
	if err != nil {
		return "", 0, err
	}
	if n > maxBinaryBytes {
		return "", 0, errors.New("Codex binary exceeds 256 MiB limit")
	}
	return hex.EncodeToString(hasher.Sum(nil)), n, nil
}

func probeVersion(ctx context.Context, path, targetArch string) string {
	if runtime.GOOS != "linux" || runtime.GOARCH != targetArch {
		return ""
	}
	runCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	out, err := exec.CommandContext(runCtx, path, "--version").CombinedOutput()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

func resolveEnvFileCodexReal(scriptPath string) string {
	raw, err := os.ReadFile(scriptPath)
	if err != nil || len(raw) > 32<<10 {
		return ""
	}
	scanner := bufio.NewScanner(strings.NewReader(string(raw)))
	var sourcedFiles []string
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if strings.HasPrefix(line, "#") || line == "" {
			continue
		}
		if strings.HasPrefix(line, "source ") || strings.HasPrefix(line, ". ") {
			fields := strings.Fields(line)
			if len(fields) >= 2 {
				p := strings.Trim(fields[1], `"'`)
				if filepath.IsAbs(p) {
					sourcedFiles = append(sourcedFiles, p)
				}
			}
		}
		if val := extractCodexRealValue(line); val != "" {
			return val
		}
	}
	for _, envFile := range sourcedFiles {
		envRaw, err := os.ReadFile(envFile)
		if err != nil || len(envRaw) > 32<<10 {
			continue
		}
		envScanner := bufio.NewScanner(strings.NewReader(string(envRaw)))
		for envScanner.Scan() {
			if val := extractCodexRealValue(strings.TrimSpace(envScanner.Text())); val != "" {
				return val
			}
		}
	}
	return ""
}

func extractCodexRealValue(line string) string {
	line = strings.TrimPrefix(line, "export ")
	if !strings.HasPrefix(line, "CODEX_REAL=") {
		return ""
	}
	val := strings.TrimSpace(strings.TrimPrefix(line, "CODEX_REAL="))
	val = strings.Trim(val, `"'`)
	if filepath.IsAbs(val) {
		return val
	}
	return ""
}

func discoverHostStaticBinary(targetArch string) string {
	if runtime.GOOS != "linux" || runtime.GOARCH != targetArch {
		return ""
	}
	var candidates []string
	add := func(p string) {
		p = strings.TrimSpace(p)
		if p != "" {
			candidates = append(candidates, p)
		}
	}
	add(os.Getenv("AXV_VM_CODEX_BINARY"))
	add(os.Getenv("CODEX_REAL"))
	if lookedUp, err := exec.LookPath("codex"); err == nil {
		add(lookedUp)
		if fromScript := resolveEnvFileCodexReal(lookedUp); fromScript != "" {
			add(fromScript)
		}
	}
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		add(filepath.Join(home, ".codex", "packages", "standalone", "current", "bin", "codex"))
		add(filepath.Join(home, ".local", "bin", "codex"))
	}
	add("/usr/local/bin/codex")
	add("/usr/bin/codex")

	seen := make(map[string]bool, len(candidates))
	for _, candidate := range candidates {
		resolved, err := filepath.EvalSymlinks(candidate)
		if err != nil {
			continue
		}
		if seen[resolved] {
			continue
		}
		seen[resolved] = true
		info, err := os.Stat(resolved)
		if err != nil || info.IsDir() || info.Mode()&0111 == 0 {
			continue
		}
		if VerifyStaticELF(resolved, targetArch) == nil {
			return resolved
		}
	}
	return ""
}

func (s *Store) archDir(arch string) string {
	return filepath.Join(s.rootDir, arch)
}

func (s *Store) binaryPath(arch string) string {
	return filepath.Join(s.archDir(arch), "codex")
}

func (s *Store) manifestPath(arch string) string {
	return filepath.Join(s.archDir(arch), "manifest.json")
}

func (s *Store) readCached(arch string) (Artifact, bool) {
	raw, err := os.ReadFile(s.manifestPath(arch))
	if err != nil {
		return Artifact{}, false
	}
	var art Artifact
	if err := json.Unmarshal(raw, &art); err != nil || art.SHA256 == "" {
		return Artifact{}, false
	}
	binPath := s.binaryPath(arch)
	info, err := os.Stat(binPath)
	if err != nil || info.IsDir() || info.Size() != art.Size {
		return Artifact{}, false
	}
	art.Path = binPath
	return art, true
}

func atomicCopyFile(src, dst string, mode os.FileMode) (string, int64, error) {
	if err := os.MkdirAll(filepath.Dir(dst), 0755); err != nil {
		return "", 0, err
	}
	in, err := os.Open(src)
	if err != nil {
		return "", 0, err
	}
	defer in.Close()
	tmp, err := os.CreateTemp(filepath.Dir(dst), ".codex-*.tmp")
	if err != nil {
		return "", 0, err
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()
	hasher := sha256.New()
	n, err := io.Copy(io.MultiWriter(tmp, hasher), io.LimitReader(in, maxBinaryBytes+1))
	if err != nil {
		_ = tmp.Close()
		return "", 0, err
	}
	if n > maxBinaryBytes {
		_ = tmp.Close()
		return "", 0, errors.New("Codex binary exceeds 256 MiB limit")
	}
	if err := tmp.Chmod(mode); err != nil {
		_ = tmp.Close()
		return "", 0, err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return "", 0, err
	}
	if err := tmp.Close(); err != nil {
		return "", 0, err
	}
	if err := os.Rename(tmpPath, dst); err != nil {
		return "", 0, err
	}
	cleanup = false
	return hex.EncodeToString(hasher.Sum(nil)), n, nil
}

func (s *Store) writeManifest(arch string, art Artifact) error {
	data, err := json.MarshalIndent(art, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	path := s.manifestPath(arch)
	tmp, err := os.CreateTemp(filepath.Dir(path), ".manifest-*.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()
	if err := tmp.Chmod(0644); err != nil {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, path); err != nil {
		return err
	}
	cleanup = false
	return nil
}

// Info inspects whether a ready host Codex binary or cached artifact is available
// without performing any network download.
func (s *Store) Info(ctx context.Context, targetArch string) (Artifact, bool) {
	art, err := s.Resolve(ctx, targetArch, false)
	if err != nil {
		return Artifact{}, false
	}
	return art, true
}

// Resolve ensures a verified static Linux Codex binary is cached on the host for
// targetArch. On matching Linux hosts it prefers reusing the host's static binary;
// otherwise it reuses the local cache or (when allowDownload is true) downloads
// the official release asset once on the host.
func (s *Store) Resolve(ctx context.Context, targetArch string, allowDownload bool) (Artifact, error) {
	arch, err := NormalizeArch(targetArch)
	if err != nil {
		return Artifact{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	cached, hasCached := s.readCached(arch)

	// 1. Prefer reusing an installed host static Linux Codex binary when arch matches.
	if hostBin := discoverHostStaticBinary(arch); hostBin != "" {
		sum, size, err := hashFile(hostBin)
		if err == nil {
			if hasCached && cached.SHA256 == sum && cached.Size == size {
				return cached, nil
			}
			dst := s.binaryPath(arch)
			copiedSum, copiedSize, err := atomicCopyFile(hostBin, dst, 0755)
			if err != nil {
				return Artifact{}, err
			}
			art := Artifact{
				Arch:    arch,
				Path:    dst,
				SHA256:  copiedSum,
				Version: probeVersion(ctx, dst, arch),
				Size:    copiedSize,
				Source:  "host_binary",
			}
			if err := s.writeManifest(arch, art); err != nil {
				return Artifact{}, err
			}
			return art, nil
		}
	}

	// 2. Reuse verified cached artifact on disk.
	if hasCached {
		if VerifyStaticELF(cached.Path, arch) == nil {
			return cached, nil
		}
	}

	if !allowDownload {
		return Artifact{}, errors.New("no cached host Codex binary is available")
	}

	// 3. Download once on the host using host network / proxy settings.
	return s.downloadLocked(ctx, arch)
}

func (s *Store) downloadLocked(ctx context.Context, arch string) (Artifact, error) {
	asset, err := assetName(arch)
	if err != nil {
		return Artifact{}, err
	}
	downloadURL := s.releaseBaseURL + "/" + asset
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = http.ProxyFromEnvironment
	if s.proxyURL != "" {
		if parsed, err := url.Parse(s.proxyURL); err == nil && parsed.Host != "" {
			transport.Proxy = http.ProxyURL(parsed)
		}
	}
	client := &http.Client{Transport: transport, Timeout: 5 * time.Minute}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, downloadURL, nil)
	if err != nil {
		return Artifact{}, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return Artifact{}, fmt.Errorf("download official Codex binary on host: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return Artifact{}, fmt.Errorf("download official Codex binary returned HTTP %d", resp.StatusCode)
	}

	if err := os.MkdirAll(s.archDir(arch), 0755); err != nil {
		return Artifact{}, err
	}
	gz, err := gzip.NewReader(io.LimitReader(resp.Body, maxArchiveBytes))
	if err != nil {
		return Artifact{}, fmt.Errorf("decompress Codex release archive: %w", err)
	}
	defer gz.Close()

	tr := tar.NewReader(gz)
	tmp, err := os.CreateTemp(s.archDir(arch), ".codex-dl-*.tmp")
	if err != nil {
		return Artifact{}, err
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()

	found := false
	hasher := sha256.New()
	var written int64
	for {
		hdr, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			_ = tmp.Close()
			return Artifact{}, fmt.Errorf("read Codex release archive: %w", err)
		}
		if hdr.Typeflag != tar.TypeReg {
			continue
		}
		base := filepath.Base(hdr.Name)
		if !strings.HasPrefix(base, "codex") {
			continue
		}
		n, err := io.Copy(io.MultiWriter(tmp, hasher), io.LimitReader(tr, maxBinaryBytes+1))
		if err != nil {
			_ = tmp.Close()
			return Artifact{}, fmt.Errorf("extract Codex binary: %w", err)
		}
		if n > maxBinaryBytes {
			_ = tmp.Close()
			return Artifact{}, errors.New("extracted Codex binary exceeds 256 MiB limit")
		}
		written = n
		found = true
		break
	}
	if !found {
		_ = tmp.Close()
		return Artifact{}, errors.New("official Codex release archive did not contain a codex binary")
	}
	if err := tmp.Chmod(0755); err != nil {
		_ = tmp.Close()
		return Artifact{}, err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return Artifact{}, err
	}
	if err := tmp.Close(); err != nil {
		return Artifact{}, err
	}
	if err := VerifyStaticELF(tmpPath, arch); err != nil {
		return Artifact{}, fmt.Errorf("downloaded Codex binary failed verification: %w", err)
	}
	dst := s.binaryPath(arch)
	if err := os.Rename(tmpPath, dst); err != nil {
		return Artifact{}, err
	}
	cleanup = false
	art := Artifact{
		Arch:    arch,
		Path:    dst,
		SHA256:  hex.EncodeToString(hasher.Sum(nil)),
		Version: probeVersion(ctx, dst, arch),
		Size:    written,
		Source:  "github",
	}
	if err := s.writeManifest(arch, art); err != nil {
		return Artifact{}, err
	}
	return art, nil
}
