package daemon

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"

	"github.com/cofy-x/axv/apps/server/internal/compute/hostinstall"
	"github.com/cofy-x/axv/apps/server/internal/profile/logs"
)

// LogsOptions configures daemon log inspection and live tailing.
type LogsOptions struct {
	Follow  bool
	Lines   int
	Desktop bool
	VM      bool
}

// LogsWithOptions prints or follows Desktop and/or VM Host logs across platforms.
func LogsWithOptions(ctx context.Context, home string, opts LogsOptions, output io.Writer) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	showDesktop := opts.Desktop || !opts.VM
	showVM := opts.VM || !opts.Desktop

	if opts.Follow {
		if opts.VM && !opts.Desktop && runtime.GOOS == "linux" {
			return hostinstall.StreamLogs(ctx, true, opts.Lines, output)
		}
		target := filepath.Join(home, "logs", "daemon.log")
		if opts.VM && !opts.Desktop {
			target = filepath.Join(home, "logs", "host.log")
		}
		return logs.FollowFile(ctx, target, opts.Lines, output)
	}

	if showDesktop {
		if b, err := logs.Tail(home, 64<<10); err == nil {
			fmt.Fprintf(output, "--- %s ---\n", filepath.Join(home, "logs", "daemon.log"))
			if _, err = output.Write(logs.LimitTailLines(b, opts.Lines)); err != nil {
				return err
			}
		} else if !os.IsNotExist(err) {
			return err
		}
		if b, err := logs.TailRole(home, "desktop", 64<<10); err == nil {
			fmt.Fprintf(output, "--- %s ---\n", filepath.Join(home, "logs", "desktop.log"))
			if _, err = output.Write(logs.LimitTailLines(b, opts.Lines)); err != nil {
				return err
			}
		} else if !os.IsNotExist(err) {
			return err
		}
	}

	if showVM {
		if b, err := logs.TailRole(home, "host", 64<<10); err == nil {
			fmt.Fprintf(output, "--- %s ---\n", filepath.Join(home, "logs", "host.log"))
			if _, err = output.Write(logs.LimitTailLines(b, opts.Lines)); err != nil {
				return err
			}
		} else if !os.IsNotExist(err) {
			return err
		}
		if runtime.GOOS == "linux" {
			sys := hostinstall.Status(ctx, "")
			if sys.Installed {
				fmt.Fprintf(output, "--- systemd: %s ---\n", hostinstall.UnitName)
				lines := opts.Lines
				if lines <= 0 {
					lines = 80
				}
				if err := hostinstall.StreamLogs(ctx, false, lines, output); err != nil && opts.VM {
					return err
				}
			}
		}
	}
	return nil
}
