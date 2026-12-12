package daemon

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"

	"github.com/cofy-x/axv/apps/server/internal/daemon/userservice"
	"github.com/cofy-x/axv/apps/server/internal/platform/atomicfile"
)

// AutostartInfo reports persistent boot/login autostart status for a profile.
type AutostartInfo struct {
	Supported     bool   `json:"supported"`
	Enabled       bool   `json:"enabled"`
	UnitPath      string `json:"unitPath,omitempty"`
	LingerChecked bool   `json:"lingerChecked,omitempty"`
	LingerEnabled bool   `json:"lingerEnabled,omitempty"`
	Detail        string `json:"detail,omitempty"`
}

// AutostartStatus inspects whether boot/login autostart is configured for home.
// Read-only: never creates directories or modifies units.
func AutostartStatus(ctx context.Context, home string) AutostartInfo {
	if runtime.GOOS != "linux" && runtime.GOOS != "darwin" {
		return AutostartInfo{Supported: false, Detail: "autostart requires macOS or Linux"}
	}
	dir, err := userservice.AutostartDirectory(runtime.GOOS)
	if err != nil {
		return AutostartInfo{Supported: true, Detail: err.Error()}
	}
	unit := dir.DesktopUnit(home)
	info := AutostartInfo{Supported: true, UnitPath: unit.Path}
	if _, statErr := os.Stat(unit.Path); statErr == nil {
		info.Enabled = true
	}
	if runtime.GOOS == "linux" {
		linger := userservice.LinuxLinger(ctx)
		info.LingerChecked = linger.Checked
		info.LingerEnabled = linger.Enabled
	}
	return info
}

// EnableAutostart installs a persistent login/boot desktop service for home.
func EnableAutostart(ctx context.Context, home, executable string, out io.Writer) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if runtime.GOOS != "linux" && runtime.GOOS != "darwin" {
		return fmt.Errorf("autostart is currently supported on macOS and Linux; use axv serve")
	}
	if executable == "" {
		var err error
		executable, err = os.Executable()
		if err != nil {
			return err
		}
	}
	executable, err := filepath.Abs(executable)
	if err != nil {
		return err
	}
	dir, err := userservice.AutostartDirectory(runtime.GOOS)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir.Path, 0700); err != nil {
		return err
	}
	logDir := filepath.Join(home, "logs")
	if err := os.MkdirAll(logDir, 0700); err != nil {
		return err
	}
	// The new profile can now resolve through any symlinked parent directories.
	unit := dir.DesktopUnit(home)
	job := Job{
		Role:        "desktop",
		Label:       unit.Name,
		Args:        []string{executable, "serve"},
		Definition:  unit.Path,
		Log:         filepath.Join(logDir, "desktop.log"),
		Environment: environment(home),
	}
	if runtime.GOOS == "darwin" {
		if err := atomicfile.Write(unit.Path, []byte(plist(job)), 0600); err != nil {
			return err
		}
		fmt.Fprintf(out, "Enabled macOS login autostart: %s\n", unit.Path)
		return nil
	}
	content := systemdUnit(job, true)
	if err := atomicfile.Write(unit.Path, []byte(content), 0600); err != nil {
		return err
	}
	n, err := nativeSupervisor()
	if err != nil {
		return err
	}
	nativeMgr := n.(*native)
	if _, err := nativeMgr.run(ctx, "systemctl", "--user", "daemon-reload"); err != nil {
		return fmt.Errorf("reload systemd user units: %w", err)
	}
	if _, err := nativeMgr.run(ctx, "systemctl", "--user", "enable", unit.Name); err != nil {
		return fmt.Errorf("enable %s: %w", unit.Name, err)
	}
	fmt.Fprintf(out, "Enabled Linux autostart: %s\n", unit.Path)
	if linger := userservice.LinuxLinger(ctx); linger.Checked && !linger.Enabled {
		fmt.Fprintf(out, "Note: systemd user lingering is disabled for %s; services may stop on SSH logout and will not start before login.\n", linger.Username)
		fmt.Fprintf(out, "Run `sudo loginctl enable-linger %s` to keep AXV running after logout and across reboots.\n", linger.Username)
	}
	return nil
}

// DisableAutostart removes the persistent login/boot desktop unit for home.
func DisableAutostart(ctx context.Context, home string, out io.Writer) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if runtime.GOOS != "linux" && runtime.GOOS != "darwin" {
		return fmt.Errorf("autostart is currently supported on macOS and Linux")
	}
	dir, err := userservice.AutostartDirectory(runtime.GOOS)
	if err != nil {
		return err
	}
	unit := dir.DesktopUnit(home)
	if _, statErr := os.Stat(unit.Path); os.IsNotExist(statErr) {
		fmt.Fprintln(out, "Autostart is not enabled for this profile.")
		return nil
	}
	if runtime.GOOS == "linux" {
		if n, err := nativeSupervisor(); err == nil {
			nativeMgr := n.(*native)
			_, _ = nativeMgr.run(ctx, "systemctl", "--user", "disable", "--now", unit.Name)
			_ = os.Remove(unit.Path)
			_, _ = nativeMgr.run(ctx, "systemctl", "--user", "daemon-reload")
		} else {
			_ = os.Remove(unit.Path)
		}
		fmt.Fprintf(out, "Disabled Linux autostart (%s).\n", unit.Path)
		return nil
	}
	if n, err := nativeSupervisor(); err == nil {
		nativeMgr := n.(*native)
		_, _ = nativeMgr.run(ctx, "launchctl", "bootout", fmt.Sprintf("gui/%d/%s", os.Getuid(), unit.Name))
	}
	if err := os.Remove(unit.Path); err != nil && !os.IsNotExist(err) {
		return err
	}
	fmt.Fprintf(out, "Disabled macOS autostart (%s).\n", unit.Path)
	return nil
}
