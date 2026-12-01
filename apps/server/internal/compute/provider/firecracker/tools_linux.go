//go:build linux

package firecracker

import (
	"context"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"runtime"

	"github.com/cofy-x/axv/apps/server/internal/codex/toolcache"
	"github.com/cofy-x/axv/apps/server/internal/compute"
)

const toolsDiskMinSize int64 = 64 << 20

func copyExecutableFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0755)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		return err
	}
	if err := out.Chmod(0755); err != nil {
		_ = out.Close()
		return err
	}
	return out.Close()
}

// ensureToolsDisk builds (once per Codex binary SHA-256) a shared read-only ext4
// image containing /bin/codex and /manifest.json. Multiple Firecracker VMs
// hard-link and mount this image read-only at /opt/axv-tools with zero per-VM
// root disk duplication.
func (d *Driver) ensureToolsDisk(ctx context.Context) (string, error) {
	if os.Getenv("AXV_VM_CODEX_BINARY") == "" {
		return "", nil
	}
	toolsRoot := filepath.Join(d.root, "codex-tools")
	store := toolcache.New(toolsRoot)
	art, ok := store.Info(ctx, runtime.GOARCH)
	if !ok {
		return "", nil
	}

	d.toolsMu.Lock()
	defer d.toolsMu.Unlock()

	shortHash := art.SHA256
	if len(shortHash) > 16 {
		shortHash = shortHash[:16]
	}
	imagePath := filepath.Join(toolsRoot, "tools-"+shortHash+".ext4")
	if info, err := os.Stat(imagePath); err == nil && info.Mode().IsRegular() && info.Size() >= toolsDiskMinSize {
		_ = os.Chmod(imagePath, 0444)
		return imagePath, nil
	}

	stageDir, err := os.MkdirTemp(toolsRoot, ".tools-stage-*")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(stageDir)
	// Explicitly set world-readable/executable permissions so a restrictive
	// service UMask (e.g. 0077) does not block non-root guest users from
	// executing /opt/axv-tools/bin/codex inside the read-only ext4 image.
	if err := os.Chmod(stageDir, 0755); err != nil {
		return "", err
	}

	binDir := filepath.Join(stageDir, "bin")
	if err := os.MkdirAll(binDir, 0755); err != nil {
		return "", err
	}
	if err := os.Chmod(binDir, 0755); err != nil {
		return "", err
	}
	if err := copyExecutableFile(art.Path, filepath.Join(binDir, "codex")); err != nil {
		return "", err
	}
	manifest, err := json.MarshalIndent(map[string]any{
		"arch":    art.Arch,
		"sha256":  art.SHA256,
		"version": art.Version,
		"source":  art.Source,
	}, "", "  ")
	if err != nil {
		return "", err
	}
	manifestPath := filepath.Join(stageDir, "manifest.json")
	if err := os.WriteFile(manifestPath, append(manifest, '\n'), 0644); err != nil {
		return "", err
	}
	if err := os.Chmod(manifestPath, 0644); err != nil {
		return "", err
	}

	headroom := art.Size / 8
	if headroom < 64<<20 {
		headroom = 64 << 20
	}
	diskSize := art.Size + headroom
	if diskSize < toolsDiskMinSize {
		diskSize = toolsDiskMinSize
	}
	// Round up to 4 MiB boundary for ext4 alignment.
	const align = 4 << 20
	diskSize = ((diskSize + align - 1) / align) * align

	if err := disk(ctx, imagePath, diskSize, "axv-tools", stageDir); err != nil {
		return "", err
	}
	// World-readable read-only image so any non-root Firecracker jailer UID can
	// attach it read-only via hard link without modifying the host copy.
	if err := os.Chmod(imagePath, 0444); err != nil {
		return "", err
	}
	return imagePath, nil
}

func (d *Driver) linkToolsDiskIntoJail(ctx context.Context, m compute.Machine) (bool, error) {
	imagePath, err := d.ensureToolsDisk(ctx)
	if err != nil || imagePath == "" {
		return false, err
	}
	target := filepath.Join(d.jail(m), "tools.ext4")
	_ = os.Remove(target)
	if err := os.Link(imagePath, target); err != nil {
		return false, err
	}
	return true, nil
}
