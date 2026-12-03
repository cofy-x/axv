package cli

import (
	"fmt"
	"path/filepath"
	"runtime"

	computehost "github.com/cofy-x/axv/apps/server/internal/compute/host"
	"github.com/cofy-x/axv/apps/server/internal/compute/hostinstall"
	"github.com/cofy-x/axv/apps/server/internal/daemon"
	"github.com/cofy-x/axv/apps/server/internal/profile"
	"github.com/spf13/cobra"
)

func newHost(version string) *cobra.Command {
	var hostConfig string
	host := &cobra.Command{Use: "host", Short: "Run or manage the AXV VM host service", Args: arguments(cobra.NoArgs), RunE: func(cmd *cobra.Command, _ []string) error {
		if err := nonemptyFlags(cmd, "config"); err != nil {
			return err
		}
		if !filepath.IsAbs(hostConfig) {
			return usageError(fmt.Errorf("--config requires an absolute host configuration path"))
		}
		return computehost.Run(hostConfig, cmd.OutOrStdout())
	}}
	host.Flags().StringVar(&hostConfig, "config", "", "absolute host configuration JSON path (required)")

	var checkHost, noEnable, applySysctl, noConnect bool
	var socketGroup string
	installHost := &cobra.Command{
		Use:    "install-service",
		Short:  "Install Firecracker and the default VM image, then enable and start the Linux host service",
		Hidden: runtime.GOOS != "linux",
		Args:   arguments(cobra.NoArgs),
		RunE: func(cmd *cobra.Command, _ []string) error {
			if err := nonemptyFlags(cmd, "socket-group"); err != nil {
				return err
			}
			return hostinstall.Install(cmd.Context(), hostinstall.InstallOptions{
				Check:          checkHost,
				SocketGroup:    socketGroup,
				Enable:         !noEnable,
				ApplySysctl:    applySysctl,
				ConnectProfile: !noConnect,
			}, cmd.OutOrStdout())
		},
	}
	installHost.Flags().BoolVar(&checkHost, "check", false, "check this host without downloading, installing or starting the service")
	installHost.Flags().StringVar(&socketGroup, "socket-group", "", "explicitly grant VM control to all members of this existing group (name or GID)")
	installHost.Flags().BoolVar(&noEnable, "no-enable", false, "do not enable axv-host.service on boot")
	installHost.Flags().BoolVar(&applySysctl, "apply-sysctl", false, "enable and persist net.ipv4.ip_forward=1 in /etc/sysctl.d/99-axv.conf")
	installHost.Flags().BoolVar(&noConnect, "no-connect", false, "do not automatically connect the invoking desktop profile to the installed socket")

	var statusJSON bool
	hostStatus := &cobra.Command{
		Use:   "status",
		Short: "Show the AXV VM host service status",
		Args:  arguments(cobra.NoArgs),
		RunE: func(cmd *cobra.Command, _ []string) error {
			return runHostStatus(cmd.Context(), version, statusJSON, cmd.OutOrStdout())
		},
	}
	hostStatus.Flags().BoolVar(&statusJSON, "json", false, "print machine-readable JSON status")

	vmHome := func() (string, error) {
		if runtime.GOOS == "linux" {
			return "", nil
		}
		return profile.Home()
	}

	hostStart := &cobra.Command{Use: "start", Short: "Start the AXV VM host service (Linux axv-host.service or macOS managed Lima)", Args: arguments(cobra.NoArgs), RunE: func(cmd *cobra.Command, _ []string) error {
		home, err := vmHome()
		if err != nil {
			return err
		}
		return daemon.StartVMHost(cmd.Context(), home, cmd.OutOrStdout())
	}}
	hostStop := &cobra.Command{Use: "stop", Short: "Stop the AXV VM host service while preserving running VMs", Args: arguments(cobra.NoArgs), RunE: func(cmd *cobra.Command, _ []string) error {
		home, err := vmHome()
		if err != nil {
			return err
		}
		return daemon.StopVMHost(cmd.Context(), home, cmd.OutOrStdout())
	}}
	hostRestart := &cobra.Command{Use: "restart", Short: "Restart the AXV VM host service while preserving running VMs", Args: arguments(cobra.NoArgs), RunE: func(cmd *cobra.Command, _ []string) error {
		home, err := vmHome()
		if err != nil {
			return err
		}
		return daemon.RestartVMHost(cmd.Context(), home, cmd.OutOrStdout())
	}}
	hostUpgrade := &cobra.Command{Use: "upgrade", Short: "Apply this AXV binary to the VM host service and restart without killing VMs", Args: arguments(cobra.NoArgs), RunE: func(cmd *cobra.Command, _ []string) error {
		if runtime.GOOS == "linux" {
			return hostinstall.UpgradeService(cmd.Context(), cmd.OutOrStdout())
		}
		home, err := profile.Home()
		if err != nil {
			return err
		}
		if err := daemon.RestartVMHost(cmd.Context(), home, cmd.OutOrStdout()); err != nil {
			return err
		}
		fmt.Fprintf(cmd.OutOrStdout(), "Upgraded managed VM host to AXV %s.\n", version)
		return nil
	}}
	var purgeConfig, purgeData bool
	hostUninstall := &cobra.Command{Use: "uninstall", Short: "Stop and remove the AXV VM host service", Args: arguments(cobra.NoArgs), RunE: func(cmd *cobra.Command, _ []string) error {
		if runtime.GOOS == "linux" {
			return hostinstall.UninstallService(cmd.Context(), hostinstall.UninstallOptions{PurgeConfig: purgeConfig, PurgeData: purgeData}, cmd.OutOrStdout())
		}
		home, err := profile.Home()
		if err != nil {
			return err
		}
		return daemon.StopVMHost(cmd.Context(), home, cmd.OutOrStdout())
	}}
	hostUninstall.Flags().BoolVar(&purgeConfig, "purge", false, "on Linux, also remove /etc/axv/host.json, /opt/axv/images and sysctl drop-in")
	hostUninstall.Flags().BoolVar(&purgeData, "purge-data", false, "on Linux, also delete /var/lib/axv VM storage and volumes")

	host.AddCommand(installHost, hostStatus, hostStart, hostStop, hostRestart, hostUpgrade, hostUninstall)
	return host
}
