//go:build darwin

package doctor

import (
	"context"
	"fmt"
	"os/exec"
	"strings"

	"github.com/cofy-x/axv/apps/server/internal/compute"
)

func checkPlatform(ctx context.Context, r *Report, home, _ string) {
	checkDarwinLimaPath(r, home)
	checkDarwinSystemLima(ctx, r)
}

func checkDarwinSystemLima(ctx context.Context, r *Report) {
	path, err := exec.LookPath("limactl")
	if err != nil {
		return
	}
	versionLabel := ""
	if out, verErr := exec.CommandContext(ctx, path, "--version").Output(); verErr == nil {
		line := strings.TrimSpace(string(out))
		if line != "" {
			versionLabel = " (" + line + ")"
		}
	}
	r.add(Check{
		ID:       "darwin_system_lima",
		Category: "virtualization",
		Label:    "System Lima",
		Status:   StatusInfo,
		Detail:   fmt.Sprintf("Detected %s%s. AXV manages its own pinned Lima %s under AXV_HOME for isolation.", path, versionLabel, compute.SupportedLimaVersion),
	})
}
