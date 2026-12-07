package remotecmd

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/cli/internal/cliutil"
	"github.com/cofy-x/axv/apps/server/internal/profile"
	"github.com/spf13/cobra"
)

// RemoteStatus decodes the local desktop remote-access status payload.
type RemoteStatus struct {
	InstanceID  string `json:"instanceId,omitempty"`
	Enabled     *bool  `json:"enabled,omitempty"`
	Supported   *bool  `json:"supported,omitempty"`
	State       string `json:"state"`
	Hostname    string `json:"hostname,omitempty"`
	AuthURL     string `json:"authUrl,omitempty"`
	URL         string `json:"url,omitempty"`
	Error       string `json:"error,omitempty"`
	OwnerUserID string `json:"ownerUserId,omitempty"`
}

func NewRemote() *cobra.Command {
	cmd := &cobra.Command{
		Use: "remote", Short: "Manage remote access (Tailscale and Cloudflare) to this workstation",
		Long: "Inspect, enable or disable remote access transports for this AXV profile. Top-level status/enable/disable manage Tailscale HTTPS; use `axv remote cloudflare` for Cloudflare Access and published project services. Read commands never start a service.",
		Args: cliutil.Arguments(cobra.NoArgs), RunE: func(cmd *cobra.Command, _ []string) error { return cmd.Help() },
	}
	cmd.AddCommand(newRemoteStatus(), newRemoteEnable(), newRemoteDisable(), newRemoteTailscale(), newCloudflare())
	return cmd
}

func newRemoteTailscale() *cobra.Command {
	cmd := &cobra.Command{
		Use: "tailscale", Short: "Manage private Tailscale HTTPS remote access",
		Args: cliutil.Arguments(cobra.NoArgs), RunE: func(cmd *cobra.Command, _ []string) error { return cmd.Help() },
	}
	cmd.AddCommand(newRemoteStatus(), newRemoteEnable(), newRemoteDisable())
	return cmd
}

func newRemoteStatus() *cobra.Command {
	var asJSON bool
	status := &cobra.Command{
		Use: "status", Short: "Show Tailscale remote access status and any pending authorization URL",
		Args: cliutil.Arguments(cobra.NoArgs), RunE: func(cmd *cobra.Command, _ []string) error {
			home, err := profile.Home()
			if err != nil {
				return err
			}
			value, err := ReadRemoteStatus(cmd.Context(), home)
			if err != nil {
				return err
			}
			return writeRemoteStatus(cmd.OutOrStdout(), value, asJSON)
		},
	}
	status.Flags().BoolVar(&asJSON, "json", false, "print machine-readable status")
	return status
}

func newRemoteEnable() *cobra.Command {
	var hostname, ownerUserID string
	var wait, asJSON bool
	var timeout time.Duration
	cmd := &cobra.Command{
		Use:   "enable",
		Short: "Enable Tailscale HTTPS remote access for this workstation",
		Long:  "Persist remote.enabled=true in the profile and activate the embedded Tailscale node on the running desktop. Prints the Tailscale authorization URL or ready HTTPS URL.",
		Args:  cliutil.Arguments(cobra.NoArgs),
		RunE: func(cmd *cobra.Command, _ []string) error {
			if err := cliutil.NonemptyFlags(cmd, "hostname", "owner-user-id"); err != nil {
				return err
			}
			if timeout <= 0 {
				return cliutil.UsageError(fmt.Errorf("--timeout must be positive"))
			}
			candidate := profile.Remote{Hostname: hostname, OwnerUserID: ownerUserID}
			if err := profile.ValidateRemote(candidate); err != nil {
				return cliutil.UsageError(err)
			}
			home, err := profile.Home()
			if err != nil {
				return err
			}
			patch := profile.RemotePatch{}
			if cmd.Flags().Changed("hostname") {
				patch.Hostname = &hostname
			}
			if cmd.Flags().Changed("owner-user-id") {
				patch.OwnerUserID = &ownerUserID
			}
			value, err := enableRemote(cmd.Context(), home, patch, wait, timeout)
			if err != nil {
				return err
			}
			if err := writeRemoteStatus(cmd.OutOrStdout(), value, asJSON); err != nil {
				return err
			}
			if !asJSON && value.State == "stopped" {
				fmt.Fprintln(cmd.OutOrStdout(), "Start AXV with `axv daemon start` or `axv serve`, then run `axv remote status` to authorize this device.")
			}
			return nil
		},
	}
	f := cmd.Flags()
	f.StringVar(&hostname, "hostname", "", "Tailscale DNS label for this workstation (default: axv)")
	f.StringVar(&ownerUserID, "owner-user-id", "", "restrict first enrollment to this numeric Tailscale user ID")
	f.BoolVar(&wait, "wait", true, "wait briefly for an authorization URL or ready HTTPS URL when desktop is running")
	f.DurationVar(&timeout, "timeout", 15*time.Second, "maximum time to wait for Tailscale startup")
	f.BoolVar(&asJSON, "json", false, "print machine-readable status")
	return cmd
}

func newRemoteDisable() *cobra.Command {
	var asJSON bool
	cmd := &cobra.Command{
		Use:   "disable",
		Short: "Disable Tailscale HTTPS remote access without stopping local work",
		Args:  cliutil.Arguments(cobra.NoArgs),
		RunE: func(cmd *cobra.Command, _ []string) error {
			home, err := profile.Home()
			if err != nil {
				return err
			}
			value, err := disableRemote(cmd.Context(), home)
			if err != nil {
				return err
			}
			return writeRemoteStatus(cmd.OutOrStdout(), value, asJSON)
		},
	}
	cmd.Flags().BoolVar(&asJSON, "json", false, "print machine-readable status")
	return cmd
}

func enableRemote(ctx context.Context, home string, patch profile.RemotePatch, wait bool, timeout time.Duration) (RemoteStatus, error) {
	if err := ctx.Err(); err != nil {
		return RemoteStatus{}, err
	}
	updateIdentity := patch.Hostname != nil || patch.OwnerUserID != nil
	if updateIdentity {
		if _, err := profile.Initialize(home); err != nil {
			return RemoteStatus{}, err
		}
		lock, err := profile.Lock(home)
		if err != nil {
			return RemoteStatus{}, err
		}
		_, saveErr := profile.SaveRemote(home, patch)
		unlockErr := lock.Close()
		if saveErr != nil {
			return RemoteStatus{}, saveErr
		}
		if unlockErr != nil {
			return RemoteStatus{}, unlockErr
		}
	}
	// If identity settings changed on an already-enabled live desktop, bounce
	// disabled -> enabled so the embedded node restarts with the new settings.
	if updateIdentity {
		if current, err := ReadRemoteStatus(ctx, home); err == nil && current.Enabled != nil && *current.Enabled {
			if _, _, err := cliutil.PutLocalDesktop(ctx, home, "/api/remote", map[string]bool{"enabled": false}); err != nil {
				return RemoteStatus{}, err
			}
		}
	}
	_, running, err := cliutil.PutLocalDesktop(ctx, home, "/api/remote", map[string]bool{"enabled": true})
	if err != nil {
		return RemoteStatus{}, err
	}
	if !running {
		if _, err := profile.Initialize(home); err != nil {
			return RemoteStatus{}, err
		}
		lock, err := profile.Lock(home)
		if err != nil {
			return RemoteStatus{}, err
		}
		enabled := true
		patch.Enabled = &enabled
		saved, saveErr := profile.SaveRemote(home, patch)
		unlockErr := lock.Close()
		if saveErr != nil {
			return RemoteStatus{}, saveErr
		}
		if unlockErr != nil {
			return RemoteStatus{}, unlockErr
		}
		return RemoteStatus{
			State:       "stopped",
			Enabled:     &enabled,
			Hostname:    saved.Hostname,
			OwnerUserID: saved.OwnerUserID,
		}, nil
	}
	if !wait {
		return ReadRemoteStatus(ctx, home)
	}
	waitCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	for {
		value, statusErr := ReadRemoteStatus(waitCtx, home)
		if statusErr != nil {
			if ctx.Err() != nil {
				return RemoteStatus{}, ctx.Err()
			}
			return RemoteStatus{}, statusErr
		}
		if value.State != "starting" && value.State != "disabled" {
			return value, nil
		}
		select {
		case <-waitCtx.Done():
			if ctx.Err() != nil {
				return RemoteStatus{}, ctx.Err()
			}
			return value, nil
		case <-time.After(200 * time.Millisecond):
		}
	}
}

func disableRemote(ctx context.Context, home string) (RemoteStatus, error) {
	if err := ctx.Err(); err != nil {
		return RemoteStatus{}, err
	}
	_, running, err := cliutil.PutLocalDesktop(ctx, home, "/api/remote", map[string]bool{"enabled": false})
	if err != nil {
		return RemoteStatus{}, err
	}
	if running {
		return ReadRemoteStatus(ctx, home)
	}
	disabled := false
	if _, statErr := os.Stat(filepath.Join(home, "config.json")); os.IsNotExist(statErr) {
		return RemoteStatus{State: "stopped", Enabled: &disabled}, nil
	}
	lock, err := profile.Lock(home)
	if err != nil {
		return RemoteStatus{}, err
	}
	_, saveErr := profile.SaveRemoteEnabled(home, false)
	unlockErr := lock.Close()
	if saveErr != nil {
		return RemoteStatus{}, saveErr
	}
	if unlockErr != nil {
		return RemoteStatus{}, unlockErr
	}
	return RemoteStatus{State: "stopped", Enabled: &disabled}, nil
}

func writeRemoteStatus(out io.Writer, value RemoteStatus, asJSON bool) error {
	if asJSON {
		return json.NewEncoder(out).Encode(value)
	}
	var output strings.Builder
	fmt.Fprintf(&output, "Remote access: %s\n", value.State)
	if value.Enabled != nil {
		fmt.Fprintf(&output, "Enabled: %t\n", *value.Enabled)
	}
	for _, entry := range []struct{ label, value string }{
		{"Hostname", value.Hostname},
		{"URL", value.URL},
		{"Authorize", value.AuthURL},
		{"Owner user ID", value.OwnerUserID},
		{"Error", value.Error},
	} {
		if entry.value != "" {
			fmt.Fprintf(&output, "%s: %s\n", entry.label, entry.value)
		}
	}
	_, err := io.WriteString(out, output.String())
	return err
}

// ReadRemoteStatus reads remote access status from a verified local desktop.
func ReadRemoteStatus(ctx context.Context, home string) (RemoteStatus, error) {
	body, err := cliutil.ReadDesktopStatus(ctx, home, "/api/remote/status")
	if err != nil {
		return RemoteStatus{}, err
	}
	if body == nil {
		return RemoteStatus{State: "stopped"}, nil
	}
	var value RemoteStatus
	if err := json.Unmarshal(body, &value); err != nil {
		return RemoteStatus{}, fmt.Errorf("invalid remote status: %w", err)
	}
	return value, nil
}
