package hostexec

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/platform/limitedbuffer"
)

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
	if filepath.IsAbs(home) {
		if root, err := os.OpenRoot(home); err == nil {
			data, ok := privateRead(root, "models_cache.json", limit)
			root.Close()
			if ok && json.Valid(data) {
				return data
			}
		}
	}
	scratch, err := os.MkdirTemp(dir, "catalog-")
	if err != nil {
		return nil
	}
	defer os.RemoveAll(scratch)
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "codex", "debug", "models", "--bundled")
	cmd.Dir = scratch
	cmd.Env = append(environment("PATH", "LANG", "LC_ALL"), "HOME="+scratch, "CODEX_HOME="+scratch)
	cmd.WaitDelay = time.Second
	output := limitedbuffer.Buffer{Limit: limit}
	cmd.Stdout = &output
	if cmd.Run() != nil || output.Truncated {
		return nil
	}
	return output.Data
}
