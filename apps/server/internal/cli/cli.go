// Package cli owns command-line parsing and adapts commands to service APIs.
package cli

import (
	"context"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"

	"github.com/cofy-x/axv/apps/server/internal/app"
	"github.com/cofy-x/axv/apps/server/internal/cli/internal/appcmd"
	"github.com/cofy-x/axv/apps/server/internal/cli/internal/cliutil"
	"github.com/cofy-x/axv/apps/server/internal/cli/internal/remotecmd"
	"github.com/cofy-x/axv/apps/server/internal/cli/internal/vmcmd"
	"github.com/cofy-x/axv/apps/server/internal/codex/runner"
	"github.com/cofy-x/axv/apps/server/internal/daemon"
	"github.com/cofy-x/axv/apps/server/internal/profile"
	"github.com/spf13/cobra"
)

const appName = "axv"

func ExitCode(err error) int { return cliutil.ExitCode(err) }

func usageError(err error) error { return cliutil.UsageError(err) }

// Run owns process signals for convenience callers. Execute uses only the
// caller's context and streams, including the main executable's signal context.
func Run(args []string, output io.Writer, version string) error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	return Execute(ctx, args, os.Stdin, output, os.Stderr, version)
}

func Execute(ctx context.Context, args []string, input io.Reader, output, diagnostic io.Writer, version string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if input == nil {
		input = strings.NewReader("")
	}
	if output == nil {
		output = io.Discard
	}
	if diagnostic == nil {
		diagnostic = io.Discard
	}
	root := newRoot(version)
	root.SetArgs(args)
	root.SetIn(input)
	root.SetOut(output)
	root.SetErr(diagnostic)
	err := root.ExecuteContext(ctx)
	if err != nil && strings.HasPrefix(err.Error(), "unknown command ") {
		return usageError(err)
	}
	return err
}

func arguments(validate cobra.PositionalArgs) cobra.PositionalArgs {
	return cliutil.Arguments(validate)
}

func newRoot(version string) *cobra.Command {
	root := &cobra.Command{
		Use: appName, Short: "Your personal cloud for VMs and coding agents",
		Long:    "AXV is a personal cloud workstation. With no command, start or reuse the background workstation and open its browser desktop.",
		Version: version, Args: arguments(cobra.NoArgs), SilenceErrors: true, SilenceUsage: true,
		RunE: func(cmd *cobra.Command, _ []string) error {
			home, err := profile.Home()
			if err != nil {
				return err
			}
			return daemon.Launch(cmd.Context(), home, cmd.OutOrStdout(), func() (app.Settings, error) { return resolvedSettings(serveOptions{}) })
		},
	}
	root.SetVersionTemplate("axv {{.Version}}\n")
	root.SetFlagErrorFunc(func(_ *cobra.Command, err error) error { return usageError(err) })
	root.AddCommand(&cobra.Command{Use: "version", Short: "Print the version", Args: arguments(cobra.NoArgs), RunE: func(cmd *cobra.Command, _ []string) error {
		_, err := fmt.Fprintf(cmd.OutOrStdout(), "axv %s\n", version)
		return err
	}})
	root.AddCommand(&cobra.Command{Use: "init", Short: "Create a starter profile without starting services", Args: arguments(cobra.NoArgs), RunE: func(cmd *cobra.Command, _ []string) error {
		home, err := profile.Home()
		if err != nil {
			return err
		}
		if _, err = profile.Initialize(home); err != nil {
			return err
		}
		_, err = fmt.Fprintf(cmd.OutOrStdout(), "AXV configuration: %s\nRun axv setup to prepare VM hosting, or axv to open the desktop.\n", filepath.Join(home, "config.json"))
		return err
	}})
	root.AddCommand(newServe(version), newDaemon(version), newDoctor(version), newGC(), newDB(), newUpdate(version), newSetup(), appcmd.NewApp(), vmcmd.NewVM(), remotecmd.NewSSHProxy(), newCache(), remotecmd.NewRemote())
	root.AddCommand(newHost(version))
	root.AddCommand(&cobra.Command{Use: "internal-codex-run <manifest>", Hidden: true, Args: arguments(cobra.ExactArgs(1)), RunE: func(_ *cobra.Command, args []string) error { return runner.Run(args[0]) }})
	var snapshot string
	desktop := &cobra.Command{Use: "_desktop", Hidden: true, Args: arguments(cobra.NoArgs), RunE: func(cmd *cobra.Command, _ []string) error {
		return runDesktopSnapshot(cmd.Context(), snapshot, version, cmd.OutOrStdout())
	}}
	desktop.Flags().StringVar(&snapshot, "snapshot", "", "immutable desktop snapshot")
	root.AddCommand(desktop)
	return root
}

func nonemptyFlags(cmd *cobra.Command, names ...string) error {
	return cliutil.NonemptyFlags(cmd, names...)
}

func jsonResult(out io.Writer, value any) error {
	return cliutil.JSONResult(out, value)
}
