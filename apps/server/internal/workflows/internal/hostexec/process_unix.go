//go:build linux || darwin

package hostexec

import (
	"context"
	"os"
	"os/exec"
	"syscall"
	"time"
)

// The group leader and guard inherit the already-held lock (fd 3) before
// executing anything. The guard sees EOF on fd 4 even on a desktop SIGKILL.
// No PID recovered from disk can ever be signalled. The command receives
// neither the lock nor the control pipe, and its argv is never evaluated.
const supervise = `
( read -r _ <&4; kill -KILL -$$ ) &
guard=$!
"$@" 3>&- 4<&-
status=$?
kill "$guard" 2>/dev/null
wait "$guard" 2>/dev/null
exit "$status"
`

func runOwned(ctx context.Context, cmd *exec.Cmd, lease *os.File) error {
	if cmd.Err != nil {
		return cmd.Err
	}
	read, write, err := os.Pipe()
	if err != nil {
		return err
	}
	defer read.Close()
	defer write.Close()
	args := []string{"/bin/sh", "-c", supervise, "axv-workflow", cmd.Path}
	cmd.Path, cmd.Args = args[0], append(args, cmd.Args[1:]...)
	cmd.ExtraFiles = []*os.File{lease, read}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.WaitDelay = time.Second
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
	if err := ctx.Err(); err != nil {
		return err
	}
	return cmd.Run()
}
