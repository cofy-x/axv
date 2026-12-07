//go:build !darwin && !linux

package runner

import (
	"context"
	"os"
	"os/exec"
)

// Managed host Codex runs are unavailable on these platforms.
func RecordExit(string, int) error { return ErrUnavailable }

func ReadExit(string, string) (*Exit, error) { return nil, ErrUnavailable }

func AcquireOwnership(context.Context, string) (*os.File, error) {
	return nil, ErrUnavailable
}

func configureServerProcess(*exec.Cmd) {}

func terminateProcess(process *ownedProcess) { _ = process.cmd.Process.Kill() }

func killProcess(process *ownedProcess) { _ = process.cmd.Process.Kill() }

func Run(string) error { return ErrUnavailable }

func writeActivity(string, Activity) error { return ErrActivityUnavailable }
func markActivityUnavailable(string)       {}
func ReadActivity(string, string, string) (Activity, error) {
	return Activity{}, ErrActivityUnavailable
}

func appendActivityEvent(string, Activity) error { return ErrActivityUnavailable }
func markActivityEventsUnavailable(string)       {}

func ReadActivityEvents(string, string, string, uint64) (ActivityEvents, error) {
	return ActivityEvents{}, ErrActivityUnavailable
}
