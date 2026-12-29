//go:build !linux && !darwin

package hostexec

import (
	"context"
	"errors"
	"os"
	"os/exec"
)

func runOwned(context.Context, *exec.Cmd, *os.File) error {
	return errors.New("Workflow process supervision requires Linux or macOS")
}
