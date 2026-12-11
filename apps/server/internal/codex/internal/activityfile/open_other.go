//go:build !darwin && !linux

package activityfile

import (
	"os"

	"github.com/cofy-x/axv/apps/server/internal/codex/runner"
)

// OpenReviewFile returns ErrActivityUnavailable on platforms without Unix directory handle checks.
func OpenReviewFile(string) (*os.File, error) {
	return nil, runner.ErrActivityUnavailable
}
