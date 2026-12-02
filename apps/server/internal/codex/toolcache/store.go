// Package toolcache resolves local static Linux Codex binaries for Guest sync
// and Firecracker read-only tool disks.
package toolcache

import (
	"bufio"
	"context"
	"crypto/sha256"
	"debug/elf"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

const maxBinaryBytes = 1 << 30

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
	rootDir string
	mu      sync.Mutex
}

// New creates a host Codex tool cache rooted at rootDir.
func New(rootDir string) *Store {
	return &Store{rootDir: rootDir}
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
		return "", 0, errors.New("Codex binary exceeds 1 GiB limit")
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
		return "", 0, errors.New("Codex binary exceeds 1 GiB limit")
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
	art, err := s.Resolve(ctx, targetArch)
	if err != nil {
		return Artifact{}, false
	}
	return art, true
}

// Resolve prefers a matching static Codex binary installed on the host, then
// falls back to a verified binary in the local cache for targetArch.
func (s *Store) Resolve(ctx context.Context, targetArch string) (Artifact, error) {
	arch, err := NormalizeArch(targetArch)
	if err != nil {
		return Artifact{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	cached, hasCached := s.readCached(arch)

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

	if hasCached && VerifyStaticELF(cached.Path, arch) == nil {
		return cached, nil
	}
	return Artifact{}, errors.New("no cached host Codex binary is available")
}
