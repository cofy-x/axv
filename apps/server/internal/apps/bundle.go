package apps

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
)

const ManifestFilename = "axv-app.json"

type ParsedBundle struct {
	Manifest   Manifest
	Digest     string
	Files      map[string][]byte
	TotalBytes int64
}

type BundleSummary struct {
	Manifest   Manifest `json:"manifest"`
	Digest     string   `json:"digest"`
	FileCount  int      `json:"fileCount"`
	TotalBytes int64    `json:"totalBytes"`
}

func ParseZipBundle(raw []byte) (*ParsedBundle, error) {
	if len(raw) == 0 || len(raw) > MaxBundleZipBytes {
		return nil, failure("invalid_app_bundle", "Provide a non-empty zip bundle of at most 16 MiB.")
	}
	zr, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil {
		return nil, failure("invalid_app_bundle", "The uploaded file is not a valid zip archive.")
	}
	entries := make(map[string][]byte)
	var rawPaths []string
	var totalBytes int64
	for _, f := range zr.File {
		name := strings.ReplaceAll(f.Name, "\\", "/")
		if strings.HasPrefix(name, "__MACOSX/") || path.Base(name) == ".DS_Store" {
			continue
		}
		if f.FileInfo().IsDir() {
			continue
		}
		if f.Mode()&os.ModeSymlink != 0 {
			return nil, failure("invalid_app_bundle", "Bundle archives may not contain symbolic links.")
		}
		rawPaths = append(rawPaths, name)
	}
	if len(rawPaths) == 0 {
		return nil, failure("invalid_app_bundle", "The bundle archive contains no files.")
	}
	if len(rawPaths) > MaxBundleFiles {
		return nil, failure("invalid_app_bundle", fmt.Sprintf("Bundle archives may contain at most %d files.", MaxBundleFiles))
	}

	stripPrefix := detectSingleRootPrefix(rawPaths)

	for _, f := range zr.File {
		name := strings.ReplaceAll(f.Name, "\\", "/")
		if strings.HasPrefix(name, "__MACOSX/") || path.Base(name) == ".DS_Store" || f.FileInfo().IsDir() {
			continue
		}
		trimmed := strings.TrimPrefix(name, stripPrefix)
		clean, err := cleanRelativePath(trimmed)
		if err != nil {
			return nil, failure("invalid_app_bundle", fmt.Sprintf("Bundle contains invalid file path %q.", f.Name))
		}
		if _, dup := entries[clean]; dup {
			return nil, failure("invalid_app_bundle", fmt.Sprintf("Bundle contains duplicate file %q.", clean))
		}
		remaining := int64(MaxBundleUnpackedBytes) - totalBytes
		if remaining < 0 {
			return nil, failure("invalid_app_bundle", "Unpacked bundle exceeds 32 MiB.")
		}
		rc, err := f.Open()
		if err != nil {
			return nil, failure("invalid_app_bundle", "Could not read a file from the bundle archive.")
		}
		data, err := io.ReadAll(io.LimitReader(rc, remaining+1))
		_ = rc.Close()
		if err != nil {
			return nil, failure("invalid_app_bundle", "Could not read a file from the bundle archive.")
		}
		totalBytes += int64(len(data))
		if totalBytes > MaxBundleUnpackedBytes {
			return nil, failure("invalid_app_bundle", "Unpacked bundle exceeds 32 MiB.")
		}
		entries[clean] = data
	}

	return ParseFileMap(entries)
}

func ParseFileMap(entries map[string][]byte) (*ParsedBundle, error) {
	if len(entries) == 0 {
		return nil, failure("invalid_app_bundle", "The bundle contains no files.")
	}
	if len(entries) > MaxBundleFiles {
		return nil, failure("invalid_app_bundle", fmt.Sprintf("Bundle may contain at most %d files.", MaxBundleFiles))
	}
	cleanFiles := make(map[string][]byte, len(entries))
	var totalBytes int64
	for rawPath, data := range entries {
		clean, err := cleanRelativePath(rawPath)
		if err != nil {
			return nil, failure("invalid_app_bundle", fmt.Sprintf("Bundle contains invalid file path %q.", rawPath))
		}
		if _, dup := cleanFiles[clean]; dup {
			return nil, failure("invalid_app_bundle", fmt.Sprintf("Bundle contains duplicate file %q.", clean))
		}
		totalBytes += int64(len(data))
		if totalBytes > MaxBundleUnpackedBytes {
			return nil, failure("invalid_app_bundle", "Unpacked bundle exceeds 32 MiB.")
		}
		cleanFiles[clean] = data
	}

	manifestBytes, ok := cleanFiles[ManifestFilename]
	if !ok {
		return nil, failure("invalid_app_manifest", "Bundle is missing axv-app.json at its root.")
	}
	var parsed Manifest
	if err := decodeJSON(manifestBytes, &parsed); err != nil {
		return nil, failure("invalid_app_manifest", "axv-app.json must contain valid documented JSON fields.")
	}
	manifest, err := normalizeManifest(parsed)
	if err != nil {
		return nil, err
	}
	if _, ok := cleanFiles[manifest.Entry]; !ok {
		return nil, failure("invalid_app_manifest", fmt.Sprintf("Bundle is missing declared entry file %q.", manifest.Entry))
	}
	if manifest.IconFile != "" {
		iconBytes, ok := cleanFiles[manifest.IconFile]
		if !ok {
			return nil, failure("invalid_app_manifest", fmt.Sprintf("Bundle is missing declared icon file %q.", manifest.IconFile))
		}
		if len(iconBytes) == 0 || len(iconBytes) > MaxIconBytes {
			return nil, failure("invalid_app_manifest", "Bundle icon file must be non-empty and at most 256 KiB.")
		}
	}

	digest, err := computeBundleDigest(manifest, cleanFiles)
	if err != nil {
		return nil, err
	}
	return &ParsedBundle{
		Manifest:   manifest,
		Digest:     digest,
		Files:      cleanFiles,
		TotalBytes: totalBytes,
	}, nil
}

func detectSingleRootPrefix(paths []string) string {
	// If axv-app.json is already at the root, do not strip anything.
	for _, p := range paths {
		if p == ManifestFilename {
			return ""
		}
	}
	var prefix string
	for _, p := range paths {
		idx := strings.IndexByte(p, '/')
		if idx <= 0 {
			return ""
		}
		head := p[:idx+1]
		if prefix == "" {
			prefix = head
		} else if prefix != head {
			return ""
		}
	}
	if prefix == "" {
		return ""
	}
	for _, p := range paths {
		if strings.TrimPrefix(p, prefix) == ManifestFilename {
			return prefix
		}
	}
	return ""
}

func computeBundleDigest(manifest Manifest, files map[string][]byte) (string, error) {
	canonicalManifest, err := json.Marshal(manifest)
	if err != nil {
		return "", err
	}
	keys := make([]string, 0, len(files))
	for k := range files {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	h := sha256.New()
	_, _ = h.Write([]byte("axv-bundle-v2\n"))
	_, _ = h.Write(canonicalManifest)
	_, _ = h.Write([]byte("\n"))
	for _, k := range keys {
		sum := sha256.Sum256(files[k])
		_, _ = fmt.Fprintf(h, "%s:%d:%x\n", k, len(files[k]), sum)
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func writeBundleDir(bundlesRoot, digest string, files map[string][]byte) error {
	if err := os.MkdirAll(bundlesRoot, 0700); err != nil {
		return err
	}
	finalDir := filepath.Join(bundlesRoot, digest)
	if info, err := os.Stat(finalDir); err == nil && info.IsDir() {
		return nil
	}
	tmpDir, err := os.MkdirTemp(bundlesRoot, ".tmp-"+digest[:12]+"-")
	if err != nil {
		return err
	}
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.RemoveAll(tmpDir)
		}
	}()
	// Confine all bundle extraction writes inside tmpDir via kernel-enforced os.Root
	// so path traversal and symlink escape are impossible even if a caller skips validation.
	root, err := os.OpenRoot(tmpDir)
	if err != nil {
		return err
	}
	for rel, data := range files {
		clean, err := cleanRelativePath(rel)
		if err != nil {
			_ = root.Close()
			return err
		}
		nativeRel := filepath.FromSlash(clean)
		if parent := filepath.Dir(nativeRel); parent != "." {
			if err := root.MkdirAll(parent, 0700); err != nil {
				_ = root.Close()
				return err
			}
		}
		if err := root.WriteFile(nativeRel, data, 0600); err != nil {
			_ = root.Close()
			return err
		}
	}
	if err := root.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpDir, finalDir); err != nil {
		if info, statErr := os.Stat(finalDir); statErr == nil && info.IsDir() {
			return nil
		}
		return err
	}
	cleanup = false
	return nil
}

func readBundleFile(bundlesRoot, digest, relPath string) ([]byte, string, error) {
	clean, err := cleanRelativePath(relPath)
	if err != nil {
		return nil, "", failure("app_not_found", "Requested app asset was not found.")
	}
	root, err := os.OpenRoot(filepath.Join(bundlesRoot, digest))
	if err != nil {
		return nil, "", failure("app_not_found", "Requested app asset was not found.")
	}
	defer root.Close()
	nativeRel := filepath.FromSlash(clean)
	info, err := root.Lstat(nativeRel)
	if err != nil || info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return nil, "", failure("app_not_found", "Requested app asset was not found.")
	}
	data, err := root.ReadFile(nativeRel)
	if err != nil {
		return nil, "", failure("app_not_found", "Requested app asset was not found.")
	}
	return data, bundleContentType(clean), nil
}

func bundleContentType(relPath string) string {
	switch strings.ToLower(path.Ext(relPath)) {
	case ".html", ".htm":
		return "text/html; charset=utf-8"
	case ".js", ".mjs":
		return "text/javascript; charset=utf-8"
	case ".css":
		return "text/css; charset=utf-8"
	case ".json":
		return "application/json; charset=utf-8"
	case ".svg":
		return "image/svg+xml"
	case ".png":
		return "image/png"
	case ".webp":
		return "image/webp"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".gif":
		return "image/gif"
	case ".wasm":
		return "application/wasm"
	case ".woff2":
		return "font/woff2"
	case ".woff":
		return "font/woff"
	case ".txt", ".md":
		return "text/plain; charset=utf-8"
	default:
		if ct := mime.TypeByExtension(path.Ext(relPath)); ct != "" {
			return ct
		}
		return "application/octet-stream"
	}
}
