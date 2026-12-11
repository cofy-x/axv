// Package runtimepkg installs the verified upstream Linux Codex distribution.
package runtimepkg

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/cofy-x/axv/apps/server/internal/artifactcache"
	"github.com/cofy-x/axv/apps/server/internal/compute/artifacts"
)

func Cached(ctx context.Context, a artifactcache.Artifact) (string, error) {
	home, err := artifactcache.Home()
	if err != nil {
		return "", err
	}
	cache, err := artifactcache.New(home)
	if err != nil {
		return "", err
	}
	a, err = artifacts.MirrorArtifact(a, os.Getenv("AXV_ARTIFACT_MIRRORS"))
	if err != nil {
		return "", err
	}
	client := artifactcache.DownloadClient()
	defer client.CloseIdleConnections()
	status, err := cache.CopyTo(ctx, client, a, "", "", "", nil)
	return status.Path, err
}

func canonicalDigest(s string) (string, bool) {
	if len(s) != sha256.Size*2 || s != strings.ToLower(s) {
		return "", false
	}
	raw, err := hex.DecodeString(s)
	if err != nil || len(raw) != sha256.Size {
		return "", false
	}
	return hex.EncodeToString(raw), true
}

// InstalledDigest identifies an AXV-managed complete runtime by its immutable directory.
func InstalledDigest(home, executable string) string {
	resolved, err := filepath.EvalSymlinks(executable)
	if err != nil {
		return ""
	}
	root := filepath.Join(home, ".local", "share", "axv", "codex-packages")
	name := filepath.Base(filepath.Dir(filepath.Dir(resolved)))
	digest, _, _ := strings.Cut(name, "-")
	safeDigest, ok := canonicalDigest(digest)
	if ok && resolved == filepath.Join(root, name, "bin", "codex") && complete(filepath.Join(root, name)) == nil {
		return safeDigest
	}
	return ""
}

func extract(ctx context.Context, archive io.Reader, stage, prefix string) error {
	root, err := os.OpenRoot(stage)
	if err != nil {
		return err
	}
	defer root.Close()
	gz, err := gzip.NewReader(archive)
	if err != nil {
		return err
	}
	defer gz.Close()
	expanded := &io.LimitedReader{R: gz, N: 2 << 30}
	tr := tar.NewReader(expanded)
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		h, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
		rel, ok := strings.CutPrefix(h.Name, prefix)
		if !ok || rel == "" {
			continue
		}
		if !filepath.IsLocal(rel) || strings.Contains(rel, "\\") {
			return fmt.Errorf("invalid Codex package member %q", rel)
		}
		path := filepath.Clean(rel)
		if h.Typeflag == tar.TypeDir {
			if err := root.MkdirAll(path, 0755); err != nil {
				return err
			}
			continue
		}
		if h.Typeflag != tar.TypeReg {
			return fmt.Errorf("unsupported Codex package member %q", rel)
		}
		if err := root.MkdirAll(filepath.Dir(path), 0755); err != nil {
			return err
		}
		f, err := root.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, os.FileMode(h.Mode)&0755)
		if err != nil {
			return err
		}
		_, err = io.Copy(f, tr)
		closeErr := f.Close()
		if err != nil {
			return err
		}
		if closeErr != nil {
			return closeErr
		}
	}
	if _, err := io.Copy(io.Discard, expanded); err != nil {
		return err
	}
	if expanded.N == 0 {
		return fmt.Errorf("Codex package exceeds unpacked size limit")
	}
	return complete(stage)
}

func complete(stage string) error {
	stageRoot, err := os.OpenRoot(stage)
	if err != nil {
		return err
	}
	defer stageRoot.Close()
	for _, dir := range []string{".", "bin"} {
		info, err := stageRoot.Lstat(dir)
		if err != nil {
			return err
		}
		if !info.IsDir() {
			return fmt.Errorf("invalid Codex package directory %s", dir)
		}
	}
	for _, name := range []string{"codex", "codex-code-mode-host"} {
		info, err := stageRoot.Lstat(filepath.Join("bin", name))
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() || info.Mode().Perm()&0111 == 0 {
			return fmt.Errorf("invalid Codex package executable %s", name)
		}
	}
	return nil
}

// Receive expands into a private sibling directory and switches the entry point
// only after the complete compressed stream matches the authenticated host's pin.
func Receive(ctx context.Context, home, arch, digest string, body io.Reader) error {
	safeDigest, ok := canonicalDigest(digest)
	if !ok {
		return fmt.Errorf("invalid Codex package SHA-256")
	}
	triplet := "x86_64-unknown-linux-musl"
	switch arch {
	case "arm64", "aarch64":
		triplet = "aarch64-unknown-linux-musl"
	case "amd64", "x86_64":
	default:
		return fmt.Errorf("unsupported Codex architecture %q", arch)
	}
	root := filepath.Join(home, ".local", "share", "axv", "codex-packages")
	bin := filepath.Join(home, ".local", "bin")
	for _, dir := range []string{root, bin} {
		if err := os.MkdirAll(dir, 0755); err != nil {
			return err
		}
	}
	pkgRoot, err := os.OpenRoot(root)
	if err != nil {
		return err
	}
	defer pkgRoot.Close()
	stage, err := os.MkdirTemp(pkgRoot.Name(), safeDigest+"-")
	if err != nil {
		return err
	}
	stageName := filepath.Base(stage)
	keepStage := false
	defer func() {
		if !keepStage {
			_ = pkgRoot.RemoveAll(stageName)
		}
	}()
	limited := &io.LimitedReader{R: body, N: 512 << 20}
	hash := sha256.New()
	stream := io.TeeReader(limited, hash)
	if err := extract(ctx, stream, stage, "package/vendor/"+triplet+"/"); err != nil {
		return err
	}
	if _, err := io.Copy(io.Discard, stream); err != nil {
		return err
	}
	if limited.N == 0 || hex.EncodeToString(hash.Sum(nil)) != safeDigest {
		return fmt.Errorf("Codex package size or SHA-256 mismatch")
	}
	destName := safeDigest
	if err := pkgRoot.Rename(stageName, destName); err != nil {
		if _, statErr := pkgRoot.Lstat(destName); statErr != nil {
			return err
		}
		// Never move a directory that a running Codex process may still need.
		if complete(filepath.Join(root, destName)) != nil {
			destName = stageName
		}
	}
	linkDir, err := os.MkdirTemp(bin, ".codex-link-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(linkDir)
	link := filepath.Join(linkDir, "codex")
	if err := os.Symlink(filepath.Join(root, destName, "bin", "codex"), link); err != nil {
		return err
	}
	if err := os.Rename(link, filepath.Join(bin, "codex")); err != nil {
		return err
	}
	keepStage = destName == stageName
	return nil
}

func InstallCached(ctx context.Context, home, arch string) error {
	a, err := artifacts.CodexPackage(arch)
	if err != nil {
		return err
	}
	path, err := Cached(ctx, a)
	if err != nil {
		return err
	}
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	return Receive(ctx, home, arch, a.SHA256, f)
}
