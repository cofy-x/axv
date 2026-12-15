package appcmd

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/apps"
)

func runDev(ctx context.Context, home, dir string, grantAll bool, grantsJSON string, interval time.Duration, out, diag io.Writer) error {
	info, err := os.Stat(dir)
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return fmt.Errorf("%q must be a directory containing axv-app.json", dir)
	}
	absDir, err := filepath.Abs(dir)
	if err != nil {
		return err
	}

	client, err := connectDesktop(ctx, home)
	if err != nil {
		return err
	}
	defer client.Close()

	app, fp, err := installDevDir(ctx, client, absDir, grantAll, grantsJSON)
	if err != nil {
		return err
	}
	_, _ = fmt.Fprintf(out, "Dev mode active for %s (%s v%s, gen %d)\n", app.Title, app.ID, app.Version, app.Generation)
	_, _ = fmt.Fprintf(out, "Watching %s — open the app on the AXV desktop; changes reload automatically. Press Ctrl+C to stop.\n", absDir)

	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	lastFP := fp
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
			nextFP, err := DirFingerprint(absDir)
			if err != nil {
				_, _ = fmt.Fprintf(diag, "[%s] Watch error: %v\n", time.Now().Format("15:04:05"), err)
				continue
			}
			if nextFP == lastFP {
				continue
			}
			// Settle briefly so multi-file saves land in a single reload.
			settle := time.NewTimer(150 * time.Millisecond)
			select {
			case <-ctx.Done():
				settle.Stop()
				return ctx.Err()
			case <-settle.C:
			}
			if settledFP, settleErr := DirFingerprint(absDir); settleErr == nil {
				nextFP = settledFP
			}
			lastFP = nextFP

			updated, _, err := installDevDir(ctx, client, absDir, grantAll, grantsJSON)
			if err != nil {
				_, _ = fmt.Fprintf(diag, "[%s] Reload skipped: %v\n", time.Now().Format("15:04:05"), err)
				continue
			}
			_, _ = fmt.Fprintf(out, "[%s] Reloaded %s (%s v%s, gen %d)\n", time.Now().Format("15:04:05"), updated.Title, updated.ID, updated.Version, updated.Generation)
		}
	}
}

func installDevDir(ctx context.Context, client *desktopClient, dir string, grantAll bool, grantsJSON string) (apps.Record, string, error) {
	fp, err := DirFingerprint(dir)
	if err != nil {
		return apps.Record{}, "", err
	}
	zipBytes, _, err := LoadBundleSource(dir)
	if err != nil {
		return apps.Record{}, fp, err
	}
	catalog, err := client.Catalog(ctx)
	if err != nil {
		return apps.Record{}, fp, err
	}
	inspection, err := client.Inspect(ctx, catalog.StoreID, zipBytes)
	if err != nil {
		return apps.Record{}, fp, err
	}
	grants, err := resolveInstallGrants(inspection.Summary.Manifest.Capabilities, inspection.Existing, grantAll, grantsJSON)
	if err != nil {
		return apps.Record{}, fp, err
	}
	var expectedGen *int64
	if inspection.Existing != nil {
		gen := inspection.Existing.Generation
		expectedGen = &gen
	}
	record, err := client.Install(ctx, catalog.StoreID, zipBytes, grants, expectedGen, true)
	return record, fp, err
}
