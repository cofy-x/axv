package cli

import (
	"bufio"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/platform/filelock"
	"github.com/cofy-x/axv/apps/server/internal/platform/netproxy"
	"github.com/cofy-x/axv/apps/server/internal/profile"
	"github.com/cofy-x/axv/apps/server/internal/selfupdate"
	"github.com/mattn/go-isatty"
	"github.com/spf13/cobra"
)

func newDB() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "db",
		Short: "Maintain local AXV SQLite stores",
	}
	var backup, yes, includeReviews bool
	reset := &cobra.Command{
		Use:   "reset",
		Short: "Reset the local desktop SQLite store (optionally archiving a backup)",
		Args:  arguments(cobra.NoArgs),
		RunE: func(cmd *cobra.Command, _ []string) error {
			home, err := profile.Home()
			if err != nil {
				return err
			}
			dataDir := filepath.Join(home, "data")
			if p, readErr := profile.ReadDesktop(home); readErr == nil && p.Desktop.DataDir != "" {
				dataDir = p.Desktop.DataDir
			}
			if err := verifyDesktopNotRunning(home, dataDir); err != nil {
				return err
			}
			targets := []string{filepath.Join(dataDir, "axv.sqlite")}
			if includeReviews {
				targets = append(targets, filepath.Join(dataDir, "github-review", "reviews.sqlite"))
			}
			var existing []string
			for _, target := range targets {
				if _, statErr := os.Stat(target); statErr == nil {
					existing = append(existing, target)
				}
			}
			if len(existing) == 0 {
				fmt.Fprintln(cmd.OutOrStdout(), "No local AXV database files found to reset.")
				return nil
			}
			if !yes {
				if err := confirmDBReset(cmd.InOrStdin(), cmd.OutOrStdout(), existing, backup); err != nil {
					return err
				}
			}
			stamp := time.Now().Format("20060102-150405")
			for _, target := range existing {
				for _, suffix := range []string{"", "-wal", "-shm"} {
					path := target + suffix
					if _, statErr := os.Stat(path); os.IsNotExist(statErr) {
						continue
					}
					if backup {
						dest := fmt.Sprintf("%s.%s.bak", path, stamp)
						if err := copyFile0600(path, dest); err != nil {
							return fmt.Errorf("backup %s: %w", path, err)
						}
						if suffix == "" {
							fmt.Fprintf(cmd.OutOrStdout(), "Backed up %s -> %s\n", path, dest)
						}
					}
					if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
						return fmt.Errorf("remove %s: %w", path, err)
					}
				}
				fmt.Fprintf(cmd.OutOrStdout(), "Removed %s\n", target)
			}
			fmt.Fprintln(cmd.OutOrStdout(), "Database reset complete. Start AXV with `axv` or `axv daemon start`.")
			return nil
		},
	}
	reset.Flags().BoolVar(&backup, "backup", false, "copy existing database files to a timestamped .bak archive before deleting")
	reset.Flags().BoolVar(&yes, "yes", false, "confirm database reset without prompting")
	reset.Flags().BoolVar(&includeReviews, "include-reviews", false, "also reset data/github-review/reviews.sqlite")
	cmd.AddCommand(reset)
	return cmd
}

func verifyDesktopNotRunning(home, dataDir string) error {
	for _, lockPath := range []string{
		filepath.Join(home, "run", "desktop.lock"),
		filepath.Join(dataDir, "desktop.lock"),
	} {
		if _, err := os.Stat(lockPath); os.IsNotExist(err) {
			continue
		}
		lock, err := filelock.TryLock(lockPath)
		if err != nil {
			return fmt.Errorf("AXV desktop is currently running; stop it first with `axv daemon stop` before resetting the database")
		}
		lock.Close()
	}
	return nil
}

func confirmDBReset(in io.Reader, out io.Writer, paths []string, backup bool) error {
	file, ok := in.(*os.File)
	if !ok || !isatty.IsTerminal(file.Fd()) {
		return fmt.Errorf("refusing non-interactive database reset; rerun with --yes (and optionally --backup)")
	}
	action := "delete"
	if backup {
		action = "back up and reset"
	}
	fmt.Fprintf(out, "This will %s:\n", action)
	for _, p := range paths {
		fmt.Fprintf(out, "  - %s\n", p)
	}
	fmt.Fprint(out, "Host projects, Codex history, tmux sessions, and VMs are preserved. Continue? [y/N]: ")
	line, err := bufio.NewReader(file).ReadString('\n')
	if err != nil && err != io.EOF {
		return err
	}
	answer := strings.ToLower(strings.TrimSpace(line))
	if answer != "y" && answer != "yes" {
		return fmt.Errorf("database reset cancelled")
	}
	return nil
}

func copyFile0600(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	_, copyErr := io.Copy(out, in)
	closeErr := out.Close()
	if copyErr != nil {
		_ = os.Remove(dst)
		return copyErr
	}
	return closeErr
}

func newUpdate(currentVersion string) *cobra.Command {
	var checkOnly, restart, asJSON bool
	var targetVersion, binDir string
	cmd := &cobra.Command{
		Use:   "update",
		Short: "Check for or install a verified AXV release binary",
		Args:  arguments(cobra.NoArgs),
		RunE: func(cmd *cobra.Command, _ []string) error {
			if home, err := profile.Home(); err == nil {
				if p, readErr := profile.ReadDesktop(home); readErr == nil {
					netproxy.SetConfiguredProxy(p.ProxyURL)
				}
			}
			destPath := ""
			if binDir != "" {
				absDir, err := filepath.Abs(binDir)
				if err != nil {
					return err
				}
				destPath = filepath.Join(absDir, "axv")
			} else if exe, err := os.Executable(); err == nil {
				if resolved, evalErr := filepath.EvalSymlinks(exe); evalErr == nil {
					destPath = resolved
				} else {
					destPath = exe
				}
			}

			res, err := selfupdate.Run(cmd.Context(), selfupdate.Options{
				CurrentVersion: currentVersion,
				TargetVersion:  targetVersion,
				DestPath:       destPath,
				CheckOnly:      checkOnly,
				APIBase:        os.Getenv("AXV_RELEASE_API_BASE"),
				DownloadBase:   os.Getenv("AXV_RELEASE_DOWNLOAD_BASE"),
				AllowHTTP:      os.Getenv("AXV_TEST_ALLOW_HTTP") == "1",
			})
			if err != nil {
				return err
			}
			if asJSON {
				return jsonResult(cmd.OutOrStdout(), res)
			}
			if checkOnly {
				if res.UpToDate {
					fmt.Fprintf(cmd.OutOrStdout(), "AXV is up to date (current: %s, latest: %s).\n", res.CurrentVersion, res.TargetVersion)
				} else {
					fmt.Fprintf(cmd.OutOrStdout(), "Update available: %s -> %s (%s)\nRun `axv update` to install.\n", res.CurrentVersion, res.TargetVersion, res.AssetName)
				}
				return nil
			}
			if !res.Updated {
				fmt.Fprintf(cmd.OutOrStdout(), "AXV %s is already up to date.\n", res.TargetVersion)
				return nil
			}
			fmt.Fprintf(cmd.OutOrStdout(), "Updated AXV to %s at %s.\n", res.TargetVersion, res.DestPath)
			if restart {
				upgradeCmd := exec.CommandContext(cmd.Context(), res.DestPath, "daemon", "upgrade")
				upgradeCmd.Stdout = cmd.OutOrStdout()
				upgradeCmd.Stderr = cmd.ErrOrStderr()
				return upgradeCmd.Run()
			}
			fmt.Fprintln(cmd.OutOrStdout(), "Run `axv daemon restart` (or `axv daemon upgrade`) to apply this version to running services.")
			return nil
		},
	}
	cmd.Flags().BoolVar(&checkOnly, "check", false, "check the latest matching release without installing")
	cmd.Flags().StringVar(&targetVersion, "version", "", "install a specific release version (with or without leading 'v')")
	cmd.Flags().StringVar(&binDir, "bin-dir", "", "install into a specific directory instead of replacing the running binary")
	cmd.Flags().BoolVar(&restart, "restart", false, "apply the updated binary to running background services immediately")
	cmd.Flags().BoolVar(&asJSON, "json", false, "print structured JSON output")
	return cmd
}
