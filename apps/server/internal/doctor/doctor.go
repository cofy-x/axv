// Package doctor performs read-only environment, service and hygiene checks.
package doctor

import (
	"context"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	desktoplaunch "github.com/cofy-x/axv/apps/server/internal/app/launch"
	"github.com/cofy-x/axv/apps/server/internal/daemon/userservice"
	"github.com/cofy-x/axv/apps/server/internal/profile"
)

const (
	StatusOK   = "ok"
	StatusInfo = "info"
	StatusWarn = "warn"
	StatusFail = "fail"
)

// Check represents a single read-only diagnostic check result.
type Check struct {
	ID       string `json:"id"`
	Category string `json:"category"`
	Label    string `json:"label"`
	Status   string `json:"status"`
	Detail   string `json:"detail"`
	Fix      string `json:"fix,omitempty"`
}

// Report is the structured output of `axv doctor`.
type Report struct {
	Platform    string  `json:"platform"`
	Arch        string  `json:"arch"`
	Version     string  `json:"version"`
	Executable  string  `json:"executable,omitempty"`
	ProfileHome string  `json:"profileHome"`
	Checks      []Check `json:"checks"`
	OK          int     `json:"ok"`
	Info        int     `json:"info"`
	Warn        int     `json:"warn"`
	Fail        int     `json:"fail"`
}

func (r *Report) add(c Check) {
	r.Checks = append(r.Checks, c)
	switch c.Status {
	case StatusOK:
		r.OK++
	case StatusInfo:
		r.Info++
	case StatusWarn:
		r.Warn++
	case StatusFail:
		r.Fail++
	}
}

// Run collects read-only diagnostics without creating or mutating profile state.
func Run(ctx context.Context, home, version string) Report {
	exe, _ := os.Executable()
	report := Report{
		Platform:    runtime.GOOS,
		Arch:        runtime.GOARCH,
		Version:     version,
		Executable:  exe,
		ProfileHome: home,
		Checks:      []Check{},
	}
	if ctx.Err() != nil {
		return report
	}

	desktopAddr := checkProfile(&report, home)
	desktopReady := checkDesktop(ctx, &report, home, version)
	if !desktopReady && desktopAddr != "" {
		checkDesktopPort(&report, desktopAddr)
	}
	checkAutostart(ctx, &report, home)
	checkHostTools(&report)
	checkPlatform(ctx, &report, home, version)
	checkHygiene(ctx, &report, home)
	return report
}

func checkProfile(r *Report, home string) string {
	cfgPath := filepath.Join(home, "config.json")
	if _, err := os.Stat(cfgPath); os.IsNotExist(err) {
		r.add(Check{
			ID:       "profile",
			Category: "profile",
			Label:    "Profile configuration",
			Status:   StatusInfo,
			Detail:   fmt.Sprintf("No config.json yet at %s (will initialize on first launch).", cfgPath),
			Fix:      "axv init",
		})
		return ""
	}
	p, err := profile.ReadDesktop(home)
	if err != nil {
		r.add(Check{
			ID:       "profile",
			Category: "profile",
			Label:    "Profile configuration",
			Status:   StatusFail,
			Detail:   err.Error(),
		})
		return ""
	}
	if p.ComputeError != "" {
		r.add(Check{
			ID:       "profile",
			Category: "profile",
			Label:    "Profile configuration",
			Status:   StatusWarn,
			Detail:   fmt.Sprintf("Desktop config is valid, but compute config has an error: %s", p.ComputeError),
			Fix:      "axv setup",
		})
		return p.Desktop.Addr
	}
	detail := fmt.Sprintf("%s (compute: %s)", cfgPath, p.Compute.Mode)
	if p.Compute.Mode == "disabled" {
		detail = fmt.Sprintf("%s (compute: disabled; run `axv setup` to enable VMs)", cfgPath)
	}
	r.add(Check{
		ID:       "profile",
		Category: "profile",
		Label:    "Profile configuration",
		Status:   StatusOK,
		Detail:   detail,
	})
	return p.Desktop.Addr
}

func checkDesktop(ctx context.Context, r *Report, home, cliVersion string) bool {
	state, err := desktoplaunch.ReadState(home)
	if os.IsNotExist(err) {
		r.add(Check{
			ID:       "desktop",
			Category: "services",
			Label:    "Desktop service",
			Status:   StatusInfo,
			Detail:   "Stopped.",
			Fix:      "axv daemon start",
		})
		return false
	}
	if err != nil {
		r.add(Check{
			ID:       "desktop",
			Category: "services",
			Label:    "Desktop service",
			Status:   StatusWarn,
			Detail:   fmt.Sprintf("Unreadable desktop state: %v", err),
		})
		return false
	}
	info, verifyErr := desktoplaunch.VerifyInfo(ctx, state)
	if verifyErr != nil {
		r.add(Check{
			ID:       "desktop",
			Category: "services",
			Label:    "Desktop service",
			Status:   StatusWarn,
			Detail:   fmt.Sprintf("Recorded desktop at %s is unreachable (%v).", state.URL, verifyErr),
			Fix:      "axv daemon restart",
		})
		return false
	}
	if info.Version != "" && cliVersion != "" && info.Version != cliVersion {
		r.add(Check{
			ID:       "desktop",
			Category: "services",
			Label:    "Desktop service",
			Status:   StatusWarn,
			Detail:   fmt.Sprintf("Ready at %s (PID %d), running version %s while this CLI is %s.", state.URL, state.PID, info.Version, cliVersion),
			Fix:      "axv daemon restart",
		})
		return true
	}
	r.add(Check{
		ID:       "desktop",
		Category: "services",
		Label:    "Desktop service",
		Status:   StatusOK,
		Detail:   fmt.Sprintf("Ready at %s (PID %d).", state.URL, state.PID),
	})
	return true
}

func checkDesktopPort(r *Report, addr string) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil || port == "" || port == "0" {
		return
	}
	ip := net.ParseIP(host)
	if ip == nil || !ip.IsLoopback() {
		return
	}
	conn, err := net.DialTimeout("tcp", addr, 150*time.Millisecond)
	if err != nil {
		return
	}
	_ = conn.Close()
	r.add(Check{
		ID:       "desktop_port",
		Category: "services",
		Label:    "Desktop listen address",
		Status:   StatusWarn,
		Detail:   fmt.Sprintf("%s is already in use by another process or AXV profile.", addr),
		Fix:      "Run with --addr 127.0.0.1:<port> or update desktop.addr in config.json.",
	})
}

func checkAutostart(ctx context.Context, r *Report, home string) {
	dir, err := userservice.AutostartDirectory(runtime.GOOS)
	if err != nil {
		return
	}
	unit := dir.DesktopUnit(home)
	if _, err := os.Stat(unit.Path); err != nil {
		r.add(Check{
			ID:       "autostart",
			Category: "services",
			Label:    "Desktop autostart",
			Status:   StatusInfo,
			Detail:   "Not enabled for boot/login startup.",
			Fix:      "axv daemon enable",
		})
		return
	}
	if runtime.GOOS == "linux" {
		if linger := userservice.LinuxLinger(ctx); linger.Checked && !linger.Enabled {
			r.add(Check{
				ID:       "autostart",
				Category: "services",
				Label:    "Desktop autostart",
				Status:   StatusWarn,
				Detail:   fmt.Sprintf("Enabled (%s), but systemd user lingering is disabled; services may stop after SSH logout.", unit.Path),
				Fix:      "sudo loginctl enable-linger $USER",
			})
			return
		}
	}
	r.add(Check{
		ID:       "autostart",
		Category: "services",
		Label:    "Desktop autostart",
		Status:   StatusOK,
		Detail:   fmt.Sprintf("Enabled (%s).", unit.Path),
	})
}

func checkHostTools(r *Report) {
	for _, tool := range []struct {
		name     string
		label    string
		required bool
		fix      string
	}{
		{"tmux", "tmux (persistent Codex runs)", true, "Install tmux with your system package manager."},
		{"codex", "Codex CLI (host coding agent)", false, "Install the official OpenAI Codex CLI (`npm i -g @openai/codex`)."},
		{"ssh", "OpenSSH client (VM SSH access)", true, "Install openssh-client."},
		{"git", "Git (GitHub PR review)", false, "Install git with your system package manager."},
		{"gh", "GitHub CLI (GitHub PR review)", false, "Install the GitHub CLI (`gh`) to enable local PR reviews."},
	} {
		path, err := exec.LookPath(tool.name)
		if err != nil {
			status := StatusInfo
			if tool.required {
				status = StatusWarn
			}
			r.add(Check{
				ID:       "tool_" + tool.name,
				Category: "tools",
				Label:    tool.label,
				Status:   status,
				Detail:   fmt.Sprintf("%s not found on PATH.", tool.name),
				Fix:      tool.fix,
			})
			continue
		}
		r.add(Check{
			ID:       "tool_" + tool.name,
			Category: "tools",
			Label:    tool.label,
			Status:   StatusOK,
			Detail:   path,
		})
	}
}

func checkHygiene(_ context.Context, r *Report, home string) {
	binDir := filepath.Join(home, "bin")
	entries, err := os.ReadDir(binDir)
	if err != nil {
		return
	}
	activeExe := ""
	if state, stateErr := desktoplaunch.ReadState(home); stateErr == nil {
		activeExe = filepath.Clean(state.Executable)
	}
	var count int
	var totalBytes int64
	cutoff := time.Now().Add(-60 * time.Second)
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasPrefix(entry.Name(), "axv-") {
			continue
		}
		full := filepath.Join(binDir, entry.Name())
		if full == activeExe {
			continue
		}
		info, statErr := entry.Info()
		if statErr != nil || !info.Mode().IsRegular() || info.ModTime().After(cutoff) {
			continue
		}
		count++
		totalBytes += info.Size()
	}
	if count == 0 {
		return
	}
	r.add(Check{
		ID:       "hygiene",
		Category: "storage",
		Label:    "Stale runtime artifacts",
		Status:   StatusInfo,
		Detail:   fmt.Sprintf("%d older pinned executable(s) under %s (~%.1f MiB; run `axv gc --dry-run` to inspect).", count, binDir, float64(totalBytes)/(1<<20)),
		Fix:      "axv gc",
	})
}

// WriteText formats a doctor report for terminal output.
func WriteText(out io.Writer, r Report) error {
	var b strings.Builder
	fmt.Fprintf(&b, "AXV doctor (%s/%s, version %s)\n", r.Platform, r.Arch, r.Version)
	fmt.Fprintf(&b, "Profile: %s\n\n", r.ProfileHome)
	for _, c := range r.Checks {
		tag := strings.ToUpper(c.Status)
		fmt.Fprintf(&b, "  [%-4s] %s: %s\n", tag, c.Label, c.Detail)
		if c.Fix != "" {
			fmt.Fprintf(&b, "         Fix: %s\n", c.Fix)
		}
	}
	fmt.Fprintf(&b, "\nSummary: %d ok, %d info, %d warn, %d fail\n", r.OK, r.Info, r.Warn, r.Fail)
	_, err := io.WriteString(out, b.String())
	return err
}
