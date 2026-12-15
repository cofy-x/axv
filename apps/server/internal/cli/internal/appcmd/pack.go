package appcmd

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/apps"
)

func ignoredName(name string) bool {
	if name == ".git" || name == "node_modules" || name == "__MACOSX" || name == ".DS_Store" || name == "Thumbs.db" {
		return true
	}
	if strings.HasSuffix(name, "~") || strings.HasSuffix(name, ".swp") || strings.HasSuffix(name, ".swo") || strings.HasPrefix(name, ".#") {
		return true
	}
	return false
}

// LoadBundleSource reads a .zip bundle or packs a bundle directory in memory
// and validates it against AXV's bundle rules before upload.
func LoadBundleSource(source string) ([]byte, *apps.ParsedBundle, error) {
	info, err := os.Stat(source)
	if err != nil {
		return nil, nil, err
	}
	var zipBytes []byte
	if info.IsDir() {
		zipBytes, err = packDirectory(source)
		if err != nil {
			return nil, nil, err
		}
	} else {
		f, err := os.Open(source)
		if err != nil {
			return nil, nil, err
		}
		defer f.Close()
		raw, err := io.ReadAll(io.LimitReader(f, apps.MaxBundleZipBytes+1))
		if err != nil {
			return nil, nil, err
		}
		if len(raw) > apps.MaxBundleZipBytes {
			return nil, nil, fmt.Errorf("bundle zip exceeds %d MiB limit", apps.MaxBundleZipBytes>>20)
		}
		zipBytes = raw
	}
	parsed, err := apps.ParseZipBundle(zipBytes)
	if err != nil {
		return nil, nil, err
	}
	return zipBytes, parsed, nil
}

func collectDirFiles(root string) ([]string, error) {
	var files []string
	err := filepath.WalkDir(root, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if p == root {
			return nil
		}
		name := d.Name()
		if ignoredName(name) {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if d.Type()&os.ModeSymlink != 0 {
			rel, _ := filepath.Rel(root, p)
			return fmt.Errorf("bundle directory may not contain symbolic links (%s)", filepath.ToSlash(rel))
		}
		if d.IsDir() {
			return nil
		}
		if !d.Type().IsRegular() {
			return nil
		}
		rel, err := filepath.Rel(root, p)
		if err != nil {
			return err
		}
		files = append(files, filepath.ToSlash(rel))
		if len(files) > apps.MaxBundleFiles {
			return fmt.Errorf("bundle directory exceeds maximum of %d files", apps.MaxBundleFiles)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	slices.Sort(files)
	return files, nil
}

func packDirectory(root string) ([]byte, error) {
	files, err := collectDirFiles(root)
	if err != nil {
		return nil, err
	}
	if len(files) == 0 {
		return nil, fmt.Errorf("directory %q contains no bundle files", root)
	}
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	var totalBytes int64
	fixedTime := time.Date(2025, 1, 1, 0, 0, 0, 0, time.UTC)

	for _, rel := range files {
		fullPath := filepath.Join(root, filepath.FromSlash(rel))
		info, err := os.Lstat(fullPath)
		if err != nil {
			return nil, err
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return nil, fmt.Errorf("bundle directory may not contain symbolic links (%s)", rel)
		}
		remaining := int64(apps.MaxBundleUnpackedBytes) - totalBytes
		if remaining < 0 {
			return nil, fmt.Errorf("unpacked bundle exceeds %d MiB limit", apps.MaxBundleUnpackedBytes>>20)
		}
		f, err := os.Open(fullPath)
		if err != nil {
			return nil, err
		}
		data, err := io.ReadAll(io.LimitReader(f, remaining+1))
		_ = f.Close()
		if err != nil {
			return nil, err
		}
		totalBytes += int64(len(data))
		if totalBytes > apps.MaxBundleUnpackedBytes {
			return nil, fmt.Errorf("unpacked bundle exceeds %d MiB limit", apps.MaxBundleUnpackedBytes>>20)
		}
		hdr := &zip.FileHeader{
			Name:     rel,
			Method:   zip.Deflate,
			Modified: fixedTime,
		}
		w, err := zw.CreateHeader(hdr)
		if err != nil {
			return nil, err
		}
		if _, err := w.Write(data); err != nil {
			return nil, err
		}
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}
	if buf.Len() > apps.MaxBundleZipBytes {
		return nil, fmt.Errorf("compressed bundle exceeds %d MiB limit", apps.MaxBundleZipBytes>>20)
	}
	return buf.Bytes(), nil
}

// DirFingerprint computes a deterministic content hash over all non-ignored
// files in a bundle directory so `axv app dev` detects every edit reliably.
func DirFingerprint(root string) (string, error) {
	files, err := collectDirFiles(root)
	if err != nil {
		return "", err
	}
	h := sha256.New()
	for _, rel := range files {
		fullPath := filepath.Join(root, filepath.FromSlash(rel))
		data, err := os.ReadFile(fullPath)
		if err != nil {
			return "", err
		}
		sum := sha256.Sum256(data)
		_, _ = fmt.Fprintf(h, "%s:%d:%x\n", rel, len(data), sum)
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}
