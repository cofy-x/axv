//go:build !darwin && !linux

package cli

import (
	"context"
	"os"

	"github.com/cofy-x/axv/apps/server/internal/cli/internal/cliutil"
)

func setupConfirmationLine(ctx context.Context, input *os.File) (string, error) {
	return cliutil.ConfirmationLine(ctx, input)
}
