package githubreview

import (
	"strconv"
	"strings"
	"sync"
	"time"
)

type discoveryScheduler struct {
	wake chan struct{}

	// Keep status reads and wakeups independent of PR lookups and queue writes.
	mu          sync.Mutex
	requested   bool
	scanning    bool
	startedAt   time.Time
	successAt   time.Time
	lastPollAt  time.Time
	scanError   string
	workerError string

	// Manual selection and publication of scan results share this lock. The
	// provider fetch runs unlocked so a manual selection can take precedence.
	selectionMu        sync.Mutex
	selectedDuringScan map[string]bool
}

func (d *discoveryScheduler) request() {
	d.mu.Lock()
	d.requested = true
	d.mu.Unlock()
	select {
	case d.wake <- struct{}{}:
	default:
	}
}

func (d *discoveryScheduler) nextScanAtLocked(interval int) time.Time {
	if d.requested || d.startedAt.IsZero() {
		return time.Time{}
	}
	return d.startedAt.Add(time.Duration(interval) * time.Minute)
}

func (d *discoveryScheduler) due(now time.Time, interval int) bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	if now.Before(d.nextScanAtLocked(interval)) {
		return false
	}
	d.requested = false
	return true
}

func (d *discoveryScheduler) beginScan(now time.Time) {
	d.selectionMu.Lock()
	d.selectedDuringScan = make(map[string]bool)
	d.selectionMu.Unlock()

	d.mu.Lock()
	d.startedAt = now
	d.scanning = true
	d.mu.Unlock()
}

func targetKey(t Target) string {
	return strings.ToLower(t.Repository) + "#" + strconv.Itoa(t.Number)
}

func (d *discoveryScheduler) markSelectedLocked(target Target) {
	if d.selectedDuringScan != nil {
		d.selectedDuringScan[targetKey(target)] = true
	}
}

func (d *discoveryScheduler) filterSelectedLocked(targets []Target) []Target {
	filtered := make([]Target, 0, len(targets))
	for _, target := range targets {
		if !d.selectedDuringScan[targetKey(target)] {
			filtered = append(filtered, target)
		}
	}
	d.selectedDuringScan = nil
	return filtered
}

func (d *discoveryScheduler) finishScan(started time.Time, err error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.scanning = false
	d.scanError = safeError(err)
	if err == nil {
		d.successAt = started
	}
	d.lastPollAt = started
	d.workerError = d.scanError
}

func (d *discoveryScheduler) recordError(err error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.workerError = safeError(err)
}

func (d *discoveryScheduler) status(active bool, interval int) (DiscoveryStatus, *time.Time, string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	status := DiscoveryStatus{Scanning: d.scanning, Error: d.scanError}
	if active {
		if next := d.nextScanAtLocked(interval); next.After(time.Now()) {
			status.NextScanAt = &next
		}
	}
	if !d.successAt.IsZero() {
		at := d.successAt
		status.LastSuccessAt = &at
	}
	var lastPollAt *time.Time
	if !d.lastPollAt.IsZero() {
		at := d.lastPollAt
		lastPollAt = &at
	}
	return status, lastPollAt, d.workerError
}
