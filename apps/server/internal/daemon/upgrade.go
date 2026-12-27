package daemon

import (
	"context"
	"fmt"
	"io"
	"os"
	"runtime"
	"strings"

	"github.com/cofy-x/axv/apps/server/internal/app"
	desktoplaunch "github.com/cofy-x/axv/apps/server/internal/app/launch"
	"github.com/cofy-x/axv/apps/server/internal/compute/hostinstall"
)

func stopRole(ctx context.Context, home, role, notFoundMsg, stoppedMsg string, output io.Writer) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	sup, err := nativeSupervisor()
	if err != nil {
		return err
	}
	lock, err := commandLock(ctx, home)
	if err != nil {
		return err
	}
	defer lock.Close()
	m, err := readManifest(home)
	if os.IsNotExist(err) {
		fmt.Fprintln(output, notFoundMsg)
		return nil
	}
	if err != nil {
		return err
	}
	job := m.job(role)
	if job == nil {
		fmt.Fprintln(output, notFoundMsg)
		return nil
	}
	if err := sup.Stop(ctx, *job); err != nil {
		return err
	}
	fmt.Fprintln(output, stoppedMsg)
	return nil
}

// StartVMHost starts the configured VM host service on macOS (managed Lima) or
// Linux (installed axv-host.service).
func StartVMHost(ctx context.Context, home string, output io.Writer) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if runtime.GOOS == "linux" {
		return hostinstall.StartService(ctx, output)
	}
	s, err := app.ResolveCompute(home)
	if err != nil {
		return err
	}
	if s.Compute.Mode != "managed" || s.Host == nil {
		return fmt.Errorf("VM hosting is not configured in managed mode; run `axv setup` first")
	}
	if _, err := EnsureHost(ctx, s, output); err != nil {
		return err
	}
	fmt.Fprintf(output, "Managed VM host is ready on %s.\n", s.Compute.Socket)
	return nil
}

// StopVMHost stops only the VM host service on macOS (managed host job) or
// Linux (axv-host.service), preserving running VMs and project volumes.
func StopVMHost(ctx context.Context, home string, output io.Writer) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if runtime.GOOS == "linux" {
		return hostinstall.StopService(ctx, output)
	}
	return stopRole(
		ctx,
		home,
		"host",
		"No managed VM host service is registered for this profile.",
		"Managed VM host service stopped. Running VMs and project volumes are preserved.",
		output,
	)
}

// RestartVMHost restarts only the VM host service while preserving running VMs.
func RestartVMHost(ctx context.Context, home string, output io.Writer) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if runtime.GOOS == "linux" {
		return hostinstall.RestartService(ctx, output)
	}
	if err := StopVMHost(ctx, home, output); err != nil {
		return err
	}
	return StartVMHost(ctx, home, output)
}

// StopDesktopOnly stops only the desktop service while leaving any managed VM
// host running.
func StopDesktopOnly(ctx context.Context, home string, output io.Writer) error {
	return stopRole(
		ctx,
		home,
		"desktop",
		"No AXV desktop service registered for this profile.",
		"AXV desktop service stopped. Persistent Codex sessions, VM host and VMs are retained.",
		output,
	)
}

// Upgrade applies the currently running axv binary to installed services
// (Linux axv-host.service and/or the running desktop daemon).
func Upgrade(ctx context.Context, settings app.Settings, vmOnly, desktopOnly bool, output io.Writer) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	hostUpgraded := false
	if !desktopOnly && runtime.GOOS == "linux" {
		sys := hostinstall.Status(ctx, "")
		if sys.Installed {
			if err := hostinstall.UpgradeService(ctx, output); err != nil {
				return err
			}
			hostUpgraded = true
		} else if vmOnly {
			return fmt.Errorf("Linux VM service (%s) is not installed; run `sudo axv host install-service` first", hostinstall.UnitName)
		}
	}
	if vmOnly {
		if runtime.GOOS != "linux" {
			return RestartVMHost(ctx, settings.Home, output)
		}
		return nil
	}
	// If a desktop daemon is currently registered or running, restart it to adopt
	// the current executable.
	if state, err := desktoplaunch.ReadState(settings.Home); err == nil && desktoplaunch.Verify(ctx, state) == nil {
		if state.LaunchID == "" {
			fmt.Fprintln(output, "Desktop is running in foreground (`axv serve`); restart it in its terminal to apply this executable.")
			return nil
		}
		if err := Restart(ctx, settings, output, false); err != nil {
			if hostUpgraded {
				return fmt.Errorf("VM host upgrade completed, but desktop restart failed; retry `axv daemon upgrade --desktop-only` as the desktop profile owner with access to its user service manager: %w", err)
			}
			return fmt.Errorf("desktop restart failed; retry `axv daemon upgrade --desktop-only` as the desktop profile owner in its desktop session: %w", err)
		}
		return nil
	}
	if !strings.EqualFold(runtime.GOOS, "linux") {
		fmt.Fprintln(output, "No running background desktop found. The next `axv` or `axv daemon start` will use this executable.")
	}
	pruneStaleArtifacts(ctx, settings.Home, output)
	return nil
}
