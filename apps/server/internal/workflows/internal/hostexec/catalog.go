package hostexec

import (
	"context"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/platform/filelock"
	"github.com/cofy-x/axv/apps/server/internal/platform/limitedbuffer"
)

type catalogCacheKey struct {
	home       string
	cacheMtime int64
	cacheSize  int64
	codexPath  string
	codexMtime int64
}

var (
	catalogCacheMu  sync.Mutex
	catalogCacheVal []byte
	catalogCacheAt  time.Time
	catalogCacheK   catalogCacheKey
)

const catalogCacheTTL = 30 * time.Second

func readCatalogCacheFile(home string, limit int64) ([]byte, int64, int64, bool) {
	if !filepath.IsAbs(home) {
		return nil, 0, 0, false
	}
	target := filepath.Join(home, "models_cache.json")
	info, err := os.Stat(target)
	if err != nil || !info.Mode().IsRegular() || info.Size() > limit || !filelock.SingleLink(info) {
		return nil, 0, 0, false
	}
	// Fast path: regular direct file inside CODEX_HOME.
	if root, err := os.OpenRoot(home); err == nil {
		data, ok := privateRead(root, "models_cache.json", limit)
		root.Close()
		if ok && json.Valid(data) {
			return data, info.ModTime().UnixNano(), info.Size(), true
		}
	}
	// Symlink fallback (common with dotfile managers on macOS): resolve and
	// re-verify the target is a single-link regular file within the limit.
	resolved, err := filepath.EvalSymlinks(target)
	if err != nil {
		return nil, 0, 0, false
	}
	rinfo, err := os.Stat(resolved)
	if err != nil || !rinfo.Mode().IsRegular() || rinfo.Size() > limit || !filelock.SingleLink(rinfo) {
		return nil, 0, 0, false
	}
	f, err := os.Open(resolved)
	if err != nil {
		return nil, 0, 0, false
	}
	defer f.Close()
	finfo, err := f.Stat()
	if err != nil || !os.SameFile(rinfo, finfo) || !finfo.Mode().IsRegular() || finfo.Size() > limit {
		return nil, 0, 0, false
	}
	data, err := io.ReadAll(io.LimitReader(f, finfo.Size()+1))
	if err != nil || int64(len(data)) != finfo.Size() || !json.Valid(data) {
		return nil, 0, 0, false
	}
	return data, finfo.ModTime().UnixNano(), finfo.Size(), true
}

func codexBinaryKey() (string, int64) {
	path, err := exec.LookPath("codex")
	if err != nil {
		return "", 0
	}
	info, err := os.Stat(path)
	if err != nil {
		return path, 0
	}
	return path, info.ModTime().UnixNano()
}

// ModelCatalog prefers the CLI's local account catalog. The offline fallback
// runs in an empty home without sign-in data, project config or a refresh.
func ModelCatalog(ctx context.Context, dir string) []byte {
	const limit = 4 << 20
	home := os.Getenv("CODEX_HOME")
	if home == "" {
		if user, err := os.UserHomeDir(); err == nil {
			home = filepath.Join(user, ".codex")
		}
	}
	codexPath, codexMtime := codexBinaryKey()
	data, cacheMtime, cacheSize, hasFile := readCatalogCacheFile(home, limit)
	key := catalogCacheKey{home: home, cacheMtime: cacheMtime, cacheSize: cacheSize, codexPath: codexPath, codexMtime: codexMtime}

	catalogCacheMu.Lock()
	if len(catalogCacheVal) > 0 && catalogCacheK == key && time.Since(catalogCacheAt) < catalogCacheTTL {
		out := append([]byte(nil), catalogCacheVal...)
		catalogCacheMu.Unlock()
		return out
	}
	catalogCacheMu.Unlock()

	if hasFile {
		catalogCacheMu.Lock()
		catalogCacheK, catalogCacheVal, catalogCacheAt = key, append([]byte(nil), data...), time.Now()
		catalogCacheMu.Unlock()
		return data
	}

	scratch, err := os.MkdirTemp(dir, "catalog-")
	if err != nil {
		return nil
	}
	defer os.RemoveAll(scratch)
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "codex", "debug", "models", "--bundled")
	cmd.Dir = scratch
	cmd.Env = append(environment("PATH", "LANG", "LC_ALL"), "HOME="+scratch, "CODEX_HOME="+scratch)
	cmd.WaitDelay = time.Second
	output := limitedbuffer.Buffer{Limit: limit}
	cmd.Stdout = &output
	if cmd.Run() != nil || output.Truncated || len(output.Data) == 0 {
		return nil
	}
	catalogCacheMu.Lock()
	catalogCacheK, catalogCacheVal, catalogCacheAt = key, append([]byte(nil), output.Data...), time.Now()
	catalogCacheMu.Unlock()
	return output.Data
}
