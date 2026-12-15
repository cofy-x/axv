// Package appcmd implements the `axv app` CLI for managing installed bundles,
// service apps, starter scaffolding, and live-reloading local app development.
package appcmd

import (
	"encoding/json"
	"fmt"
	"io"
	"slices"
	"strings"
	"text/tabwriter"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/apps"
	"github.com/cofy-x/axv/apps/server/internal/cli/internal/cliutil"
	"github.com/cofy-x/axv/apps/server/internal/profile"
	"github.com/spf13/cobra"
)

// NewApp creates the `axv app` command group.
func NewApp() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "app",
		Short: "Manage installed AXV desktop applications",
		Long:  "List, install, scaffold, live-reload, connect, enable, disable, or uninstall applications on the running local AXV desktop.",
		Args:  cliutil.Arguments(cobra.NoArgs),
		RunE:  func(cmd *cobra.Command, _ []string) error { return cmd.Help() },
	}
	cmd.AddCommand(
		newList(),
		newInstall(),
		newConnect(),
		newEnable(),
		newDisable(),
		newUninstall(),
		newInit(),
		newDev(),
	)
	return cmd
}

func newList() *cobra.Command {
	var asJSON bool
	cmd := &cobra.Command{
		Use:   "list",
		Short: "List installed desktop applications",
		Args:  cliutil.Arguments(cobra.NoArgs),
		RunE: func(cmd *cobra.Command, _ []string) error {
			home, err := profile.Home()
			if err != nil {
				return err
			}
			client, err := connectDesktop(cmd.Context(), home)
			if err != nil {
				return err
			}
			defer client.Close()
			catalog, err := client.Catalog(cmd.Context())
			if err != nil {
				return err
			}
			if asJSON {
				return cliutil.JSONResult(cmd.OutOrStdout(), catalog)
			}
			return writeAppTable(cmd.OutOrStdout(), catalog.Apps)
		},
	}
	cmd.Flags().BoolVar(&asJSON, "json", false, "print machine-readable catalog JSON")
	return cmd
}

func newInstall() *cobra.Command {
	var grantAll, asJSON bool
	var grantsJSON string
	cmd := &cobra.Command{
		Use:   "install <dir|zip>",
		Short: "Install or upgrade a multi-file app bundle from a directory or .zip archive",
		Args:  cliutil.Arguments(cobra.ExactArgs(1)),
		RunE: func(cmd *cobra.Command, args []string) error {
			if err := cliutil.NonemptyFlags(cmd, "grants"); err != nil {
				return err
			}
			if grantAll && cmd.Flags().Changed("grants") {
				return cliutil.UsageError(fmt.Errorf("use either --grant-all or --grants, not both"))
			}
			zipBytes, _, err := LoadBundleSource(args[0])
			if err != nil {
				return err
			}
			home, err := profile.Home()
			if err != nil {
				return err
			}
			client, err := connectDesktop(cmd.Context(), home)
			if err != nil {
				return err
			}
			defer client.Close()
			catalog, err := client.Catalog(cmd.Context())
			if err != nil {
				return err
			}
			inspection, err := client.Inspect(cmd.Context(), catalog.StoreID, zipBytes)
			if err != nil {
				return err
			}
			grants, err := resolveInstallGrants(inspection.Summary.Manifest.Capabilities, inspection.Existing, grantAll, grantsJSON)
			if err != nil {
				return err
			}
			var expectedGen *int64
			if inspection.Existing != nil {
				gen := inspection.Existing.Generation
				expectedGen = &gen
			}
			record, err := client.Install(cmd.Context(), catalog.StoreID, zipBytes, grants, expectedGen, false)
			if err != nil {
				return err
			}
			if asJSON {
				return cliutil.JSONResult(cmd.OutOrStdout(), map[string]any{"app": record})
			}
			_, err = fmt.Fprintf(cmd.OutOrStdout(), "Installed %s (%s v%s, gen %d)\n", record.Title, record.ID, record.Version, record.Generation)
			return err
		},
	}
	cmd.Flags().BoolVar(&grantAll, "grant-all", false, "grant all capabilities declared in axv-app.json")
	cmd.Flags().StringVar(&grantsJSON, "grants", "", "explicit JSON capability grants object")
	cmd.Flags().BoolVar(&asJSON, "json", false, "print machine-readable JSON")
	return cmd
}

func newConnect() *cobra.Command {
	var id, title, description, icon, windowMode, path, vmProject, vmProjectName, targetURL, remoteURL string
	var localPort, vmPort int
	var asJSON bool
	cmd := &cobra.Command{
		Use:   "connect",
		Short: "Connect or update a local, VM, or HTTPS service app",
		Args:  cliutil.Arguments(cobra.NoArgs),
		RunE: func(cmd *cobra.Command, _ []string) error {
			if err := cliutil.NonemptyFlags(cmd, "id", "title", "description", "icon", "window", "path", "vm-project", "vm-project-name", "url", "remote-url"); err != nil {
				return err
			}
			if strings.TrimSpace(title) == "" {
				return cliutil.UsageError(fmt.Errorf("--title is required"))
			}
			svc, err := buildServiceConfig(localPort, vmProject, vmProjectName, vmPort, path, targetURL, remoteURL)
			if err != nil {
				return cliutil.UsageError(err)
			}
			if strings.TrimSpace(id) == "" {
				id = "service." + slugify(title)
			}
			home, err := profile.Home()
			if err != nil {
				return err
			}
			client, err := connectDesktop(cmd.Context(), home)
			if err != nil {
				return err
			}
			defer client.Close()
			catalog, err := client.Catalog(cmd.Context())
			if err != nil {
				return err
			}
			input := apps.UpsertServiceInput{
				ID:          id,
				Title:       title,
				Description: description,
				Icon:        icon,
				Window:      apps.WindowConfig{Mode: windowMode},
				Service:     svc,
			}
			for _, existing := range catalog.Apps {
				if existing.ID == id {
					gen := existing.Generation
					input.ExpectedGeneration = &gen
					break
				}
			}
			record, err := client.UpsertService(cmd.Context(), catalog.StoreID, input)
			if err != nil {
				return err
			}
			if asJSON {
				return cliutil.JSONResult(cmd.OutOrStdout(), map[string]any{"app": record})
			}
			_, err = fmt.Fprintf(cmd.OutOrStdout(), "Connected %s (%s, %s, gen %d)\n", record.Title, record.ID, svc.TargetType, record.Generation)
			return err
		},
	}
	f := cmd.Flags()
	f.StringVar(&id, "id", "", "namespaced app ID (defaults to service.<slug>)")
	f.StringVar(&title, "title", "", "display title for the desktop window")
	f.StringVar(&description, "description", "", "short app description")
	f.StringVar(&icon, "icon", "network", "built-in Nextstep icon name")
	f.StringVar(&windowMode, "window", apps.WindowModeSingle, "window mode: single or multi")
	f.IntVar(&localPort, "local-port", 0, "local host loopback HTTP port (1024-65535)")
	f.StringVar(&vmProject, "vm-project", "", "VM project ID for a VM service target")
	f.StringVar(&vmProjectName, "vm-project-name", "", "optional VM project display name")
	f.IntVar(&vmPort, "vm-port", 0, "VM guest loopback HTTP port (1024-65535)")
	f.StringVar(&path, "path", "/", "HTTP path prefix for local or VM service targets")
	f.StringVar(&targetURL, "url", "", "external public HTTPS URL for a URL service target")
	f.StringVar(&remoteURL, "remote-url", "", "optional published HTTPS fallback URL for remote desktop access")
	f.BoolVar(&asJSON, "json", false, "print machine-readable JSON")
	return cmd
}

func newEnable() *cobra.Command {
	return newToggleCommand("enable", "Enable an installed application", true)
}

func newDisable() *cobra.Command {
	return newToggleCommand("disable", "Disable an installed application", false)
}

func newToggleCommand(use, short string, enabled bool) *cobra.Command {
	var asJSON bool
	cmd := &cobra.Command{
		Use:   use + " <id>",
		Short: short,
		Args:  cliutil.Arguments(cobra.ExactArgs(1)),
		RunE: func(cmd *cobra.Command, args []string) error {
			home, err := profile.Home()
			if err != nil {
				return err
			}
			client, err := connectDesktop(cmd.Context(), home)
			if err != nil {
				return err
			}
			defer client.Close()
			catalog, err := client.Catalog(cmd.Context())
			if err != nil {
				return err
			}
			current, err := findApp(catalog.Apps, args[0])
			if err != nil {
				return err
			}
			record, err := client.Update(cmd.Context(), catalog.StoreID, current.ID, current.Generation, &enabled, nil)
			if err != nil {
				return err
			}
			if asJSON {
				return cliutil.JSONResult(cmd.OutOrStdout(), map[string]any{"app": record})
			}
			state := "Disabled"
			if enabled {
				state = "Enabled"
			}
			_, err = fmt.Fprintf(cmd.OutOrStdout(), "%s %s (%s, gen %d)\n", state, record.Title, record.ID, record.Generation)
			return err
		},
	}
	cmd.Flags().BoolVar(&asJSON, "json", false, "print machine-readable JSON")
	return cmd
}

func newUninstall() *cobra.Command {
	var purgeData, asJSON bool
	cmd := &cobra.Command{
		Use:   "uninstall <id>",
		Short: "Uninstall an application (retaining saved data unless --purge-data is passed)",
		Args:  cliutil.Arguments(cobra.ExactArgs(1)),
		RunE: func(cmd *cobra.Command, args []string) error {
			home, err := profile.Home()
			if err != nil {
				return err
			}
			client, err := connectDesktop(cmd.Context(), home)
			if err != nil {
				return err
			}
			defer client.Close()
			catalog, err := client.Catalog(cmd.Context())
			if err != nil {
				return err
			}
			current, err := findApp(catalog.Apps, args[0])
			if err != nil {
				return err
			}
			record := current
			if current.Installed {
				record, err = client.Uninstall(cmd.Context(), catalog.StoreID, current.ID, current.Generation)
				if err != nil {
					return err
				}
			}
			if purgeData {
				record, err = client.PurgeData(cmd.Context(), catalog.StoreID, record.ID, record.Generation)
				if err != nil {
					return err
				}
			}
			if asJSON {
				return cliutil.JSONResult(cmd.OutOrStdout(), map[string]any{"app": record})
			}
			if purgeData {
				_, err = fmt.Fprintf(cmd.OutOrStdout(), "Uninstalled %s (%s) and deleted its saved data.\n", record.Title, record.ID)
				return err
			}
			_, err = fmt.Fprintf(cmd.OutOrStdout(), "Uninstalled %s (%s); saved data retained.\n", record.Title, record.ID)
			return err
		},
	}
	cmd.Flags().BoolVar(&purgeData, "purge-data", false, "also permanently delete the app's saved KV and blob data")
	cmd.Flags().BoolVar(&asJSON, "json", false, "print machine-readable JSON")
	return cmd
}

func newInit() *cobra.Command {
	var id, title string
	var force bool
	cmd := &cobra.Command{
		Use:   "init <dir>",
		Short: "Create a starter multi-file AXV app directory",
		Args:  cliutil.Arguments(cobra.ExactArgs(1)),
		RunE: func(cmd *cobra.Command, args []string) error {
			if err := cliutil.NonemptyFlags(cmd, "id", "title"); err != nil {
				return err
			}
			appID, appTitle, err := scaffoldStarter(args[0], id, title, force)
			if err != nil {
				return err
			}
			_, err = fmt.Fprintf(
				cmd.OutOrStdout(),
				"Created AXV app starter %s (%s) in %s\nRun `axv app dev %s --grant-all` to start live-reloading on the desktop.\n",
				appTitle, appID, args[0], args[0],
			)
			return err
		},
	}
	cmd.Flags().StringVar(&id, "id", "", "namespaced app ID (defaults to local.<dir-slug>)")
	cmd.Flags().StringVar(&title, "title", "", "display title (defaults to directory name)")
	cmd.Flags().BoolVar(&force, "force", false, "overwrite existing starter files")
	return cmd
}

func newDev() *cobra.Command {
	var grantAll bool
	var grantsJSON string
	var interval time.Duration
	cmd := &cobra.Command{
		Use:   "dev <dir>",
		Short: "Watch a local app directory and hot-reload changes on the running desktop",
		Args:  cliutil.Arguments(cobra.ExactArgs(1)),
		RunE: func(cmd *cobra.Command, args []string) error {
			if err := cliutil.NonemptyFlags(cmd, "grants"); err != nil {
				return err
			}
			if grantAll && cmd.Flags().Changed("grants") {
				return cliutil.UsageError(fmt.Errorf("use either --grant-all or --grants, not both"))
			}
			if interval < 100*time.Millisecond {
				return cliutil.UsageError(fmt.Errorf("--interval must be at least 100ms"))
			}
			home, err := profile.Home()
			if err != nil {
				return err
			}
			return runDev(cmd.Context(), home, args[0], grantAll, grantsJSON, interval, cmd.OutOrStdout(), cmd.ErrOrStderr())
		},
	}
	cmd.Flags().BoolVar(&grantAll, "grant-all", false, "grant all capabilities declared in axv-app.json")
	cmd.Flags().StringVar(&grantsJSON, "grants", "", "explicit JSON capability grants object")
	cmd.Flags().DurationVar(&interval, "interval", 400*time.Millisecond, "directory polling interval")
	return cmd
}

func buildServiceConfig(localPort int, vmProject, vmProjectName string, vmPort int, path, targetURL, remoteURL string) (apps.ServiceConfig, error) {
	modes := 0
	if localPort > 0 {
		modes++
	}
	if vmProject != "" || vmPort > 0 {
		modes++
	}
	if targetURL != "" {
		modes++
	}
	if modes != 1 {
		return apps.ServiceConfig{}, fmt.Errorf("specify exactly one target: --local-port, --vm-project + --vm-port, or --url")
	}
	if localPort > 0 {
		return apps.ServiceConfig{
			TargetType: apps.ServiceTargetLocal,
			Port:       localPort,
			Path:       path,
			RemoteURL:  remoteURL,
		}, nil
	}
	if vmProject != "" || vmPort > 0 {
		if vmProject == "" || vmPort <= 0 {
			return apps.ServiceConfig{}, fmt.Errorf("VM service targets require both --vm-project and --vm-port")
		}
		return apps.ServiceConfig{
			TargetType:  apps.ServiceTargetVM,
			ProjectID:   vmProject,
			ProjectName: vmProjectName,
			Port:        vmPort,
			Path:        path,
			RemoteURL:   remoteURL,
		}, nil
	}
	if remoteURL != "" {
		return apps.ServiceConfig{}, fmt.Errorf("--remote-url applies only to --local-port and --vm-project targets")
	}
	return apps.ServiceConfig{
		TargetType: apps.ServiceTargetURL,
		URL:        targetURL,
	}, nil
}

func resolveInstallGrants(requested apps.Capabilities, existing *apps.Record, grantAll bool, grantsJSON string) (apps.Capabilities, error) {
	if strings.TrimSpace(grantsJSON) != "" {
		var explicit apps.Capabilities
		dec := json.NewDecoder(strings.NewReader(grantsJSON))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&explicit); err != nil {
			return apps.Capabilities{}, cliutil.UsageError(fmt.Errorf("invalid --grants JSON: %w", err))
		}
		if dec.Decode(new(any)) != io.EOF {
			return apps.Capabilities{}, cliutil.UsageError(fmt.Errorf("--grants must contain one JSON object"))
		}
		return explicit, nil
	}
	if grantAll {
		return requested, nil
	}
	requestedList := describeCapabilities(requested)
	if len(requestedList) == 0 {
		return apps.Capabilities{}, nil
	}
	if existing != nil && existing.Installed {
		added := newlyRequestedCapabilities(requested, existing.Grants)
		if len(added) == 0 {
			return intersectGrants(requested, existing.Grants), nil
		}
		return apps.Capabilities{}, fmt.Errorf(
			"upgrade requests new capabilities (%s); review and pass --grant-all or --grants '<json>'",
			strings.Join(added, ", "),
		)
	}
	return apps.Capabilities{}, fmt.Errorf(
		"app requests capabilities (%s); review and pass --grant-all or --grants '<json>'",
		strings.Join(requestedList, ", "),
	)
}

func describeCapabilities(c apps.Capabilities) []string {
	var out []string
	if c.Storage {
		out = append(out, "storage")
	}
	if c.Notifications {
		out = append(out, "notifications")
	}
	if c.Clipboard {
		out = append(out, "clipboard")
	}
	if c.HTTP != nil && len(c.HTTP.Domains) > 0 {
		out = append(out, "http:"+strings.Join(c.HTTP.Domains, ","))
	}
	return out
}

func newlyRequestedCapabilities(requested, granted apps.Capabilities) []string {
	var added []string
	if requested.Storage && !granted.Storage {
		added = append(added, "storage")
	}
	if requested.Notifications && !granted.Notifications {
		added = append(added, "notifications")
	}
	if requested.Clipboard && !granted.Clipboard {
		added = append(added, "clipboard")
	}
	if requested.HTTP != nil {
		var prev []string
		if granted.HTTP != nil {
			prev = granted.HTTP.Domains
		}
		var newDomains []string
		for _, d := range requested.HTTP.Domains {
			if !slices.Contains(prev, d) {
				newDomains = append(newDomains, d)
			}
		}
		if len(newDomains) > 0 {
			added = append(added, "http:"+strings.Join(newDomains, ","))
		}
	}
	return added
}

func intersectGrants(requested, granted apps.Capabilities) apps.Capabilities {
	res := apps.Capabilities{
		Storage:       requested.Storage && granted.Storage,
		Notifications: requested.Notifications && granted.Notifications,
		Clipboard:     requested.Clipboard && granted.Clipboard,
	}
	if requested.HTTP != nil && granted.HTTP != nil {
		var kept []string
		for _, d := range requested.HTTP.Domains {
			if slices.Contains(granted.HTTP.Domains, d) {
				kept = append(kept, d)
			}
		}
		if len(kept) > 0 {
			res.HTTP = &apps.HTTPGrant{Domains: kept}
		}
	}
	return res
}

func findApp(list []apps.Record, id string) (apps.Record, error) {
	for _, item := range list {
		if item.ID == id {
			return item, nil
		}
	}
	return apps.Record{}, fmt.Errorf("application %q is not installed", id)
}

func writeAppTable(out io.Writer, list []apps.Record) error {
	if len(list) == 0 {
		_, err := fmt.Fprintln(out, "No applications installed.")
		return err
	}
	tw := tabwriter.NewWriter(out, 0, 2, 2, ' ', 0)
	_, _ = fmt.Fprintln(tw, "ID\tKIND\tVERSION\tSTATE\tTITLE")
	for _, a := range list {
		state := "disabled"
		if !a.Installed {
			state = "uninstalled (data retained)"
		} else if a.Enabled {
			state = "enabled"
		}
		_, _ = fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\n", a.ID, a.Kind, a.Version, state, a.Title)
	}
	return tw.Flush()
}
