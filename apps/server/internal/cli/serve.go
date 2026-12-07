package cli

import (
	"github.com/cofy-x/axv/apps/server/internal/app"
	"github.com/cofy-x/axv/apps/server/internal/config"
	"github.com/spf13/cobra"
	"github.com/spf13/pflag"
)

type serveOptions struct {
	addr    string
	dataDir string
}

func (options serveOptions) overrides() config.Overrides {
	return config.Overrides{Addr: options.addr, DataDir: options.dataDir}
}

func serveFlags(flags *pflag.FlagSet, options *serveOptions) {
	flags.StringVar(&options.addr, "addr", "", "desktop HTTP listen address")
	flags.StringVar(&options.dataDir, "data-dir", "", "directory containing axv.sqlite")
}

func newServe(version string) *cobra.Command {
	var options serveOptions
	cmd := &cobra.Command{
		Use:   "serve",
		Short: "Run the desktop and configured VM host in the foreground",
		Args:  arguments(cobra.NoArgs),
		RunE: func(cmd *cobra.Command, _ []string) error {
			if err := nonemptyFlags(cmd, "addr", "data-dir"); err != nil {
				return err
			}
			settings, err := resolvedSettings(options)
			if err != nil {
				return err
			}
			settings.Version = version
			return app.ServeContext(cmd.Context(), settings, cmd.OutOrStdout(), true)
		},
	}
	serveFlags(cmd.Flags(), &options)
	return cmd
}
