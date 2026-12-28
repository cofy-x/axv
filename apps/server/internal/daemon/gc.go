package daemon

import (
	"context"
	"os"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/profile"
)

// GCRemovedFile records a stale artifact removed (or planned for removal) by GC.
type GCRemovedFile = profile.GCRemovedFile

// GCReport summarizes stale runtime artifacts under AXV_HOME.
type GCReport = profile.GCReport

// GC safely prunes unreferenced pinned executables and stale launch records
// under home without touching any live service or recorded Codex run executable.
func GC(ctx context.Context, home string, dryRun bool) (GCReport, error) {
	return gc(ctx, home, dryRun, time.Now())
}

func gc(ctx context.Context, home string, dryRun bool, now time.Time) (GCReport, error) {
	if err := ctx.Err(); err != nil {
		return GCReport{Home: home, DryRun: dryRun, Removed: []GCRemovedFile{}}, err
	}
	if _, err := os.Stat(home); os.IsNotExist(err) {
		return GCReport{Home: home, DryRun: dryRun, Removed: []GCRemovedFile{}}, nil
	}
	if !dryRun {
		lock, err := commandLock(ctx, home)
		if err != nil {
			return GCReport{Home: home, DryRun: dryRun, Removed: []GCRemovedFile{}}, err
		}
		defer lock.Close()
	}
	return profile.GC(ctx, home, dryRun, now)
}
