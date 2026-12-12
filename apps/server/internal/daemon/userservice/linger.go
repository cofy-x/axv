package userservice

import (
	"context"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

// LingerStatus describes whether a user's systemd services can outlive their login session.
type LingerStatus struct {
	Username string
	Checked  bool
	Enabled  bool
}

// LinuxLinger checks the current user's linger marker, then falls back to loginctl.
func LinuxLinger(ctx context.Context) LingerStatus {
	if runtime.GOOS != "linux" {
		return LingerStatus{}
	}
	username := os.Getenv("USER")
	if u, err := user.Current(); err == nil && u.Username != "" {
		username = u.Username
	}
	return probeLinger(ctx, username, "/var/lib/systemd/linger")
}

func probeLinger(ctx context.Context, username, markerDir string) LingerStatus {
	result := LingerStatus{Username: username}
	if username == "" {
		return result
	}
	if _, err := os.Stat(filepath.Join(markerDir, username)); err == nil {
		result.Checked = true
		result.Enabled = true
		return result
	}
	cmdCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	out, err := exec.CommandContext(cmdCtx, "loginctl", "show-user", username, "-p", "Linger", "--value").Output()
	if err == nil {
		result.Checked = true
		result.Enabled = strings.EqualFold(strings.TrimSpace(string(out)), "yes")
	}
	return result
}
