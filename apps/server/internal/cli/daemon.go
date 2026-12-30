package cli

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"github.com/cofy-x/axv/apps/server/internal/app"
	"github.com/cofy-x/axv/apps/server/internal/app/launch"
	"github.com/cofy-x/axv/apps/server/internal/compute/hostinstall"
	"github.com/cofy-x/axv/apps/server/internal/config"
	"github.com/cofy-x/axv/apps/server/internal/daemon"
	"github.com/cofy-x/axv/apps/server/internal/platform/jsonfile"
	"github.com/cofy-x/axv/apps/server/internal/profile"
	"github.com/spf13/cobra"
)

func resolvedSettings(options serveOptions) (app.Settings, error) {
	p, err := profile.LoadDesktop()
	if err != nil {
		return app.Settings{}, err
	}
	// Reject invalid startup settings before publishing any configuration file.
	if _, err := resolveProfileSettings(options, p); err != nil {
		return app.Settings{}, err
	}
	p, err = profile.InitializeDesktop(p.Home)
	if err != nil {
		return app.Settings{}, err
	}
	// Re-read through Initialize so a concurrent initializer's profile wins.
	return resolveProfileSettings(options, p)
}

func resolveProfileSettings(options serveOptions, p profile.Profile) (app.Settings, error) {
	desktop, err := config.Resolve(options.overrides(), p, os.Getenv, os.UserHomeDir)
	if err != nil {
		return app.Settings{}, err
	}
	return app.Resolve(p, desktop)
}

func runDesktopSnapshot(ctx context.Context, path, version string, output io.Writer) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if !filepath.IsAbs(path) {
		return fmt.Errorf("invalid internal desktop service arguments")
	}
	var snapshot launch.Snapshot
	if err := jsonfile.Read(path, &snapshot); err != nil {
		return err
	}
	settings := app.SettingsFromSnapshot(snapshot)
	settings.Version = version
	if !filepath.IsAbs(settings.Home) || !filepath.IsAbs(settings.Desktop.DataDir) || settings.Desktop.Addr == "" || settings.LaunchID == "" {
		return fmt.Errorf("invalid desktop service snapshot")
	}
	if err := launch.RestoreEnvironment(settings.Environment); err != nil {
		return err
	}
	return app.ServeWithHostRunnerContext(ctx, settings, output, daemon.EnsureHost)
}

func newDaemon(version string) *cobra.Command {
	cmd := &cobra.Command{Use: "daemon", Short: "Manage AXV desktop and VM background services", Args: arguments(cobra.NoArgs), RunE: func(cmd *cobra.Command, _ []string) error { return cmd.Help() }}
	cmd.AddCommand(
		newDaemonStartCmd(),
		newDaemonRestartCmd(),
		newDaemonStopCmd(),
		newDaemonStatusCmd(version),
		newDaemonLogsCmd(),
		newDaemonEnableCmd(),
		newDaemonDisableCmd(),
		newDaemonUpgradeCmd(),
		newDaemonUninstallCmd(),
	)
	return cmd
}

func newDaemonStartCmd() *cobra.Command {
	var startOpts serveOptions
	var startOpen, startEnable, startWithVM bool
	var startOnly string
	cmd := &cobra.Command{
		Use:   "start",
		Short: "Start or reuse background desktop and/or VM services",
		Args:  arguments(cobra.NoArgs),
		RunE: func(cmd *cobra.Command, _ []string) error {
			if err := nonemptyFlags(cmd, "addr", "data-dir", "only"); err != nil {
				return err
			}
			if startOnly != "" && startOnly != "desktop" && startOnly != "vm" {
				return usageError(fmt.Errorf("--only must be desktop or vm"))
			}
			home, err := profile.Home()
			if err != nil {
				return err
			}
			if startOnly == "vm" {
				return daemon.StartVMHost(cmd.Context(), home, cmd.OutOrStdout())
			}
			settings, err := resolvedSettings(startOpts)
			if err != nil {
				return err
			}
			if startWithVM {
				if err := daemon.StartVMHost(cmd.Context(), settings.Home, cmd.OutOrStdout()); err != nil {
					return err
				}
			}
			if err := daemon.Start(cmd.Context(), settings, cmd.OutOrStdout(), startOpen); err != nil {
				return err
			}
			if startEnable {
				return daemon.EnableAutostart(cmd.Context(), settings.Home, "", cmd.OutOrStdout())
			}
			return nil
		},
	}
	serveFlags(cmd.Flags(), &startOpts)
	cmd.Flags().BoolVar(&startOpen, "open", false, "open the verified desktop in a browser")
	cmd.Flags().BoolVar(&startEnable, "enable", false, "also enable boot/login autostart for this profile")
	cmd.Flags().BoolVar(&startWithVM, "with-vm", false, "also ensure the local VM host service is started")
	cmd.Flags().StringVar(&startOnly, "only", "", "start only desktop or vm")
	return cmd
}

func newDaemonRestartCmd() *cobra.Command {
	var restartOpts serveOptions
	var restartOpen, restartAll bool
	var restartOnly string
	cmd := &cobra.Command{
		Use:   "restart",
		Short: "Restart background desktop and/or VM services (preserves VMs and interactive Codex runs; active Workflows enter recovery)",
		Args:  arguments(cobra.NoArgs),
		RunE: func(cmd *cobra.Command, _ []string) error {
			if err := nonemptyFlags(cmd, "addr", "data-dir", "only"); err != nil {
				return err
			}
			if restartOnly != "" && restartOnly != "desktop" && restartOnly != "vm" {
				return usageError(fmt.Errorf("--only must be desktop or vm"))
			}
			home, err := profile.Home()
			if err != nil {
				return err
			}
			if restartOnly == "vm" {
				return daemon.RestartVMHost(cmd.Context(), home, cmd.OutOrStdout())
			}
			if restartAll {
				if err := daemon.RestartVMHost(cmd.Context(), home, cmd.OutOrStdout()); err != nil {
					return err
				}
			}
			settings, err := resolvedSettings(restartOpts)
			if err != nil {
				return err
			}
			return daemon.Restart(cmd.Context(), settings, cmd.OutOrStdout(), restartOpen)
		},
	}
	serveFlags(cmd.Flags(), &restartOpts)
	cmd.Flags().BoolVar(&restartOpen, "open", false, "open the verified desktop in a browser")
	cmd.Flags().BoolVar(&restartAll, "all", false, "restart both the desktop and the VM host service")
	cmd.Flags().StringVar(&restartOnly, "only", "", "restart only desktop or vm")
	return cmd
}

func newDaemonStopCmd() *cobra.Command {
	var stopAll bool
	var stopOnly string
	cmd := &cobra.Command{
		Use:   "stop",
		Short: "Stop owned services, retaining running VMs, project volumes and Codex sessions",
		Args:  arguments(cobra.NoArgs),
		RunE: func(cmd *cobra.Command, _ []string) error {
			if err := nonemptyFlags(cmd, "only"); err != nil {
				return err
			}
			if stopOnly != "" && stopOnly != "desktop" && stopOnly != "vm" {
				return usageError(fmt.Errorf("--only must be desktop or vm"))
			}
			home, err := profile.Home()
			if err != nil {
				return err
			}
			switch stopOnly {
			case "desktop":
				return daemon.StopDesktopOnly(cmd.Context(), home, cmd.OutOrStdout())
			case "vm":
				return daemon.StopVMHost(cmd.Context(), home, cmd.OutOrStdout())
			}
			if err := daemon.Stop(cmd.Context(), home, cmd.OutOrStdout()); err != nil {
				return err
			}
			if stopAll {
				return daemon.StopVMHost(cmd.Context(), home, cmd.OutOrStdout())
			}
			return nil
		},
	}
	cmd.Flags().BoolVar(&stopAll, "all", false, "also stop the system Linux VM host service (axv-host.service)")
	cmd.Flags().StringVar(&stopOnly, "only", "", "stop only desktop or vm")
	return cmd
}

func newDaemonStatusCmd(version string) *cobra.Command {
	var statusJSON bool
	cmd := &cobra.Command{
		Use:   "status",
		Short: "Show verified desktop, autostart, remote and VM host readiness",
		Args:  arguments(cobra.NoArgs),
		RunE: func(cmd *cobra.Command, _ []string) error {
			home, err := profile.Home()
			if err != nil {
				return err
			}
			return daemon.StatusWithOptions(cmd.Context(), home, daemon.StatusOptions{
				JSON:           statusJSON,
				CurrentVersion: version,
			}, cmd.OutOrStdout())
		},
	}
	cmd.Flags().BoolVar(&statusJSON, "json", false, "print machine-readable JSON status")
	return cmd
}

func newDaemonLogsCmd() *cobra.Command {
	var logFollow, logDesktop, logVM bool
	var logLines int
	cmd := &cobra.Command{
		Use:   "logs",
		Short: "Print or follow desktop and VM host logs",
		Args:  arguments(cobra.NoArgs),
		RunE: func(cmd *cobra.Command, _ []string) error {
			if logLines < 0 {
				return usageError(fmt.Errorf("--lines must be zero or positive"))
			}
			home, err := profile.Home()
			if err != nil {
				return err
			}
			return daemon.LogsWithOptions(cmd.Context(), home, daemon.LogsOptions{
				Follow:  logFollow,
				Lines:   logLines,
				Desktop: logDesktop,
				VM:      logVM,
			}, cmd.OutOrStdout())
		},
	}
	cmd.Flags().BoolVarP(&logFollow, "follow", "f", false, "follow log output")
	cmd.Flags().IntVarP(&logLines, "lines", "n", 0, "limit output to the last N lines (0 prints the full bounded tail)")
	cmd.Flags().BoolVar(&logDesktop, "desktop", false, "show desktop service logs")
	cmd.Flags().BoolVar(&logVM, "vm", false, "show VM host service logs (including systemd journal on Linux)")
	return cmd
}

func newDaemonEnableCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "enable",
		Short: "Enable persistent boot/login autostart for the desktop service",
		Args:  arguments(cobra.NoArgs),
		RunE: func(cmd *cobra.Command, _ []string) error {
			home, err := profile.Home()
			if err != nil {
				return err
			}
			return daemon.EnableAutostart(cmd.Context(), home, "", cmd.OutOrStdout())
		},
	}
}

func newDaemonDisableCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "disable",
		Short: "Disable persistent boot/login autostart for the desktop service",
		Args:  arguments(cobra.NoArgs),
		RunE: func(cmd *cobra.Command, _ []string) error {
			home, err := profile.Home()
			if err != nil {
				return err
			}
			return daemon.DisableAutostart(cmd.Context(), home, cmd.OutOrStdout())
		},
	}
}

func newDaemonUpgradeCmd() *cobra.Command {
	var upgradeVMOnly, upgradeDesktopOnly bool
	cmd := &cobra.Command{
		Use:   "upgrade",
		Short: "Apply this AXV binary to installed services (desktop requires its owner's user session)",
		Args:  arguments(cobra.NoArgs),
		RunE: func(cmd *cobra.Command, _ []string) error {
			if upgradeVMOnly && upgradeDesktopOnly {
				return usageError(fmt.Errorf("choose at most one of --vm-only or --desktop-only"))
			}
			settings, err := resolvedSettings(serveOptions{})
			if err != nil {
				return err
			}
			return daemon.Upgrade(cmd.Context(), settings, upgradeVMOnly, upgradeDesktopOnly, cmd.OutOrStdout())
		},
	}
	cmd.Flags().BoolVar(&upgradeVMOnly, "vm-only", false, "upgrade only the VM host service")
	cmd.Flags().BoolVar(&upgradeDesktopOnly, "desktop-only", false, "restart only the desktop daemon")
	return cmd
}

func newDaemonUninstallCmd() *cobra.Command {
	var uninstallAll, uninstallVM, uninstallPurge, uninstallPurgeData bool
	cmd := &cobra.Command{
		Use:   "uninstall",
		Short: "Stop and unregister AXV background services",
		Args:  arguments(cobra.NoArgs),
		RunE: func(cmd *cobra.Command, _ []string) error {
			home, err := profile.Home()
			if err != nil {
				return err
			}
			if !uninstallVM {
				if err := daemon.DisableAutostart(cmd.Context(), home, cmd.OutOrStdout()); err != nil {
					return err
				}
				if err := daemon.Stop(cmd.Context(), home, cmd.OutOrStdout()); err != nil {
					return err
				}
			}
			if uninstallVM || uninstallAll {
				return hostinstall.UninstallService(cmd.Context(), hostinstall.UninstallOptions{
					PurgeConfig: uninstallPurge,
					PurgeData:   uninstallPurgeData,
				}, cmd.OutOrStdout())
			}
			return nil
		},
	}
	cmd.Flags().BoolVar(&uninstallAll, "all", false, "also uninstall the Linux axv-host.service")
	cmd.Flags().BoolVar(&uninstallVM, "vm", false, "uninstall only the Linux axv-host.service")
	cmd.Flags().BoolVar(&uninstallPurge, "purge", false, "with --vm/--all, also remove /etc/axv/host.json and /opt/axv/images")
	cmd.Flags().BoolVar(&uninstallPurgeData, "purge-data", false, "with --vm/--all, also delete /var/lib/axv VM storage")
	return cmd
}
