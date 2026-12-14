package cliutil

import (
	"context"
	"encoding/json"

	"github.com/cofy-x/axv/apps/server/internal/app/launch"
)

// ReadDesktopStatus inspects only the verified local desktop instance.
func ReadDesktopStatus(ctx context.Context, home, path string) (json.RawMessage, error) {
	return launch.ReadDesktopStatus(ctx, home, path)
}

// PutLocalDesktop sends a verified local-origin JSON mutation to the running desktop.
func PutLocalDesktop(ctx context.Context, home, path string, payload any) (json.RawMessage, bool, error) {
	return launch.PutLocalDesktop(ctx, home, path, payload)
}
