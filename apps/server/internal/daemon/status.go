package daemon

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"runtime"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/app"
	desktoplaunch "github.com/cofy-x/axv/apps/server/internal/app/launch"
	"github.com/cofy-x/axv/apps/server/internal/compute"
	computeclient "github.com/cofy-x/axv/apps/server/internal/compute/client"
	"github.com/cofy-x/axv/apps/server/internal/compute/hostinstall"
	"github.com/cofy-x/axv/apps/server/internal/profile"
)

// StatusOptions configures unified daemon status reporting.
type StatusOptions struct {
	JSON           bool
	CurrentVersion string
}

// DesktopStatus summarizes the desktop service state.
type DesktopStatus struct {
	Ready      bool   `json:"ready"`
	URL        string `json:"url,omitempty"`
	PID        int    `json:"pid,omitempty"`
	InstanceID string `json:"instanceId,omitempty"`
	Registered *bool  `json:"registered,omitempty"`
}

// HostStatusSummary summarizes the VM host state across macOS and Linux.
type HostStatusSummary struct {
	Mode          string                     `json:"mode"`
	Ready         bool                       `json:"ready"`
	HostID        string                     `json:"hostId,omitempty"`
	Socket        string                     `json:"socket,omitempty"`
	Registered    *bool                      `json:"registered,omitempty"`
	Error         string                     `json:"error,omitempty"`
	ProviderError string                     `json:"providerError,omitempty"`
	Providers     []compute.Capability       `json:"providers,omitempty"`
	SystemUnit    *hostinstall.ServiceStatus `json:"systemService,omitempty"`
}

// StatusReport is the structured payload emitted by `axv daemon status --json`.
type StatusReport struct {
	Home      string            `json:"home"`
	Platform  string            `json:"platform"`
	Version   string            `json:"version,omitempty"`
	Desktop   DesktopStatus     `json:"desktop"`
	Autostart AutostartInfo     `json:"autostart"`
	RemoteURL string            `json:"remoteUrl,omitempty"`
	VMHost    HostStatusSummary `json:"vmHost"`
}

// StatusWithOptions prints a unified human or JSON status report covering
// Desktop, Autostart/Linger, Remote Access, and macOS/Linux VM Host services.
func StatusWithOptions(ctx context.Context, home string, opts StatusOptions, output io.Writer) error {
	return statusWithOptions(ctx, home, opts, output, nativeSupervisor)
}

func status(ctx context.Context, home string, output io.Writer, supervisorFor func() (supervisor, error)) error {
	return statusWithOptions(ctx, home, StatusOptions{}, output, supervisorFor)
}

func statusWithOptions(ctx context.Context, home string, opts StatusOptions, output io.Writer, supervisorFor func() (supervisor, error)) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	report, err := collectStatus(ctx, home, opts.CurrentVersion, supervisorFor)
	if err != nil {
		return err
	}
	if opts.JSON {
		enc := json.NewEncoder(output)
		enc.SetIndent("", "  ")
		return enc.Encode(report)
	}
	return printStatusReport(report, output)
}

// CollectStatus gathers read-only status across Desktop, Autostart and VM Host.
func CollectStatus(ctx context.Context, home, currentVersion string) (StatusReport, error) {
	return collectStatus(ctx, home, currentVersion, nativeSupervisor)
}

func collectStatus(ctx context.Context, home, currentVersion string, supervisorFor func() (supervisor, error)) (StatusReport, error) {
	if err := ctx.Err(); err != nil {
		return StatusReport{}, err
	}
	report := StatusReport{
		Home:      home,
		Platform:  runtime.GOOS,
		Version:   currentVersion,
		Autostart: AutostartStatus(ctx, home),
	}
	if state, err := desktoplaunch.ReadState(home); err == nil && desktoplaunch.Verify(ctx, state) == nil {
		report.Desktop.Ready = true
		report.Desktop.URL = state.URL
		report.Desktop.PID = state.PID
		report.Desktop.InstanceID = state.InstanceID
		report.RemoteURL = readyRemoteURL(ctx, home)
	}
	m, mErr := readManifest(home)
	if mErr != nil && !os.IsNotExist(mErr) {
		return report, mErr
	}
	var live app.Settings
	var liveErr error
	if mErr == nil {
		sup, supErr := supervisorFor()
		if supErr == nil {
			for _, j := range m.Jobs {
				active, loadErr := sup.Loaded(ctx, j)
				if loadErr == nil {
					v := active
					if j.Role == "desktop" {
						report.Desktop.Registered = &v
					} else if j.Role == "host" {
						report.VMHost.Registered = &v
					}
				}
			}
		}
		if m.OwnedHost != nil {
			live = app.Settings{
				Inputs: desktoplaunch.Inputs{Home: home},
				ComputeSettings: app.ComputeSettings{
					Host:    m.OwnedHost,
					Compute: profile.Compute{Mode: "managed", Socket: m.OwnedHost.Socket},
				},
			}
		} else {
			live, liveErr = app.ResolveCompute(home)
		}
	} else {
		live, liveErr = app.ResolveCompute(home)
	}

	if runtime.GOOS == "linux" {
		sys := hostinstall.Status(ctx, currentVersion)
		report.VMHost.SystemUnit = &sys
	}

	if liveErr != nil {
		report.VMHost.Mode = "error"
		report.VMHost.Error = liveErr.Error()
		return report, ctx.Err()
	}
	hostSummary, err := collectHostStatus(ctx, live)
	hostSummary.Registered = report.VMHost.Registered
	hostSummary.SystemUnit = report.VMHost.SystemUnit
	report.VMHost = hostSummary
	return report, err
}

func collectHostStatus(ctx context.Context, live app.Settings) (HostStatusSummary, error) {
	summary := HostStatusSummary{
		Mode:   live.Compute.Mode,
		Socket: live.Compute.Socket,
	}
	if err := ctx.Err(); err != nil {
		return summary, err
	}
	if live.Compute.Mode == "" || live.Compute.Mode == "disabled" {
		summary.Mode = "disabled"
		return summary, nil
	}
	info, err := app.HostStatus(ctx, live)
	if err != nil {
		summary.Error = err.Error()
		return summary, ctx.Err()
	}
	summary.Ready = true
	summary.HostID = info.HostID
	probeCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	client, err := computeclient.Connect(probeCtx, live.Compute.Socket, computeclient.Binding{HostID: info.HostID, ConfigFingerprint: info.ConfigFingerprint})
	if err != nil {
		summary.ProviderError = err.Error()
		return summary, ctx.Err()
	}
	defer client.Close()
	inventory, err := client.Info(probeCtx)
	if err != nil {
		summary.ProviderError = err.Error()
		return summary, ctx.Err()
	}
	summary.Providers = inventory.Providers
	return summary, ctx.Err()
}

func printHost(ctx context.Context, s app.Settings, output io.Writer) error {
	summary, err := collectHostStatus(ctx, s)
	printHostStatus(summary, output)
	return err
}

func printHostStatus(h HostStatusSummary, output io.Writer) {
	switch {
	case h.Mode == "disabled" || h.Mode == "":
		if h.SystemUnit != nil && h.SystemUnit.Installed {
			fmt.Fprintf(output, "VM backend: not connected to this profile (run `axv setup --socket %s`)\n", h.SystemUnit.Socket)
		} else {
			fmt.Fprintln(output, "VM backend: not configured (run `axv setup` or open Virtual Machines)")
		}
	case h.Error != "":
		fmt.Fprintf(output, "VM backend: unavailable (%s)\n", h.Error)
	case h.Ready:
		fmt.Fprintf(output, "VM controller: ready (%s)\n", h.HostID)
		if h.ProviderError != "" {
			fmt.Fprintf(output, "VM provider status: unavailable (%s)\n", h.ProviderError)
			return
		}
		for _, p := range h.Providers {
			if p.Available {
				fmt.Fprintf(output, "  %s: available\n", p.Provider)
			} else {
				fmt.Fprintf(output, "  %s: unavailable (%s)\n", p.Provider, p.Reason)
			}
		}
	}
}

func printStatusReport(r StatusReport, output io.Writer) error {
	if r.Desktop.Ready {
		fmt.Fprintf(output, "Desktop: ready at %s (PID %d)\n", r.Desktop.URL, r.Desktop.PID)
	} else {
		fmt.Fprintln(output, "Desktop: stopped or unavailable")
	}
	if r.Desktop.Registered != nil {
		fmt.Fprintf(output, "Desktop service registered: %t\n", *r.Desktop.Registered)
	}
	if r.RemoteURL != "" {
		fmt.Fprintf(output, "Remote HTTPS: %s\n", r.RemoteURL)
	}
	if r.Autostart.Supported {
		if r.Autostart.Enabled {
			lingerNote := ""
			if r.Autostart.LingerChecked && !r.Autostart.LingerEnabled {
				lingerNote = " (linger disabled; run `sudo loginctl enable-linger`)"
			}
			fmt.Fprintf(output, "Autostart: enabled%s\n", lingerNote)
		} else {
			fmt.Fprintln(output, "Autostart: disabled")
		}
	}
	if r.VMHost.Registered != nil {
		fmt.Fprintf(output, "Host service registered: %t\n", *r.VMHost.Registered)
	}
	if r.VMHost.SystemUnit != nil && r.VMHost.SystemUnit.Installed {
		sys := r.VMHost.SystemUnit
		enabledText := "disabled"
		if sys.Enabled {
			enabledText = "enabled"
		}
		fmt.Fprintf(output, "Linux VM service (%s): %s (boot autostart: %s, socket: %s)\n", hostinstall.UnitName, sys.State, enabledText, sys.Socket)
		if sys.VersionDrift {
			fmt.Fprintf(output, "  Warning: VM service runs AXV %s while this CLI is %s. Run `sudo \"$(command -v axv)\" host upgrade` to sync.\n", sys.InstalledVersion, sys.CurrentVersion)
		}
	}
	printHostStatus(r.VMHost, output)
	return nil
}
