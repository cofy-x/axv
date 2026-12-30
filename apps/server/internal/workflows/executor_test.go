//go:build linux || darwin

package workflows

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/platform/filelock"
)

func TestTrustedCommandReceipt(t *testing.T) {
	t.Setenv("SENSITIVE_WORKFLOW_TEST", "never-inherit-this")
	project := t.TempDir()
	runner := NewExecutor(t.TempDir(), "")
	arg := "$(touch unintended)"
	in := Invocation{
		ID: "command", Root: project,
		Command: []string{"/bin/sh", "-c", `test -z "$SENSITIVE_WORKFLOW_TEST" && printf %s "$1"`, "probe", arg},
	}
	receipt, err := runner.Execute(t.Context(), in)
	if err != nil || string(receipt.Output) != fmt.Sprintf("%x", sha256.Sum256([]byte(arg))) {
		t.Fatalf("argv or environment changed: %+v, %v", receipt, err)
	}
	if _, err := os.Stat(filepath.Join(project, "unintended")); !os.IsNotExist(err) {
		t.Fatal("command argument was evaluated")
	}
	in.Command = []string{"/bin/sh", "-c", "echo private-diagnostic >&2; exit 27"}
	failedReceipt, err := runner.Execute(t.Context(), in)
	if !errors.Is(err, ErrCheckFailed) || !strings.Contains(err.Error(), "exit 27") || strings.Contains(err.Error(), "private-diagnostic") {
		t.Fatalf("unexpected validator error: %v", err)
	}
	if !strings.HasPrefix(failedReceipt.CheckDigest, "exit:27:") || !strings.Contains(failedReceipt.Diagnostic, "private-diagnostic") {
		t.Fatalf("expected normalized check digest and ephemeral diagnostic, got %+v", failedReceipt)
	}
	for _, cmd := range [][]string{{"missing-test-workflow-tool"}, {"/bin/sh", "-c", "exit 126"}, {"/bin/sh", "-c", "exit 127"}} {
		in.Command = cmd
		if _, err := runner.Execute(t.Context(), in); err == nil || errors.Is(err, ErrCheckFailed) {
			t.Fatalf("unavailable command incorrectly treated as a check result: %v", err)
		}
	}
	in.Command = []string{"/bin/sh", "-c", "kill -KILL $$"}
	if _, err := runner.Execute(t.Context(), in); !errors.Is(err, ErrInterrupted) {
		t.Fatalf("interruption not detected: %v", err)
	}
}

func TestLiveActivityIsEphemeralAndBoundToItsAttempt(t *testing.T) {
	b := newBench(t)
	if err := b.Close(); err != nil {
		t.Fatal(err)
	}
	service, err := Open(t.Context(), b.data, b.db, NewExecutor(t.TempDir(), ""))
	b.Service = service
	if err != nil {
		t.Fatal(err)
	}
	// The first execution emits once and fails. Its retry stays silent.
	barrier := t.TempDir()
	retry := filepath.Join(barrier, "retry")
	done := filepath.Join(barrier, "done")
	d := stages("command")
	d.Nodes[0].Name, d.Nodes[0].Retries = "Check", 1
	script := `if [ ! -e "$1" ]; then printf 'private-%s' diagnostic >&2; ` +
		`while [ ! -e "$1" ]; do sleep 0.05; done; exit 1; fi; ` +
		`while [ ! -e "$2" ]; do sleep 0.05; done`
	d.Nodes[0].Command = []string{"/bin/sh", "-c", script, "probe", retry, done}
	r := b.start(b.save(d))
	var summary Summary
	waitProcessState(t, func() bool {
		summary, err = b.Summary(r.ID)
		return err == nil && summary.Activity != nil
	})
	active, err := b.Run(r.ID)
	if err != nil || active.Activity == nil || active.UpdatedAt != summary.UpdatedAt ||
		*active.Activity != *summary.Activity || active.Activity.Kind != "check" || active.Activity.AttemptID != active.last().ID {
		t.Fatalf("wrong active check: %+v, %v", summary, err)
	}
	var stored string
	if err := b.Service.db.QueryRow("SELECT body || summary FROM runs WHERE id=?", r.ID).Scan(&stored); err != nil ||
		strings.Contains(stored, `"activity"`) || strings.Contains(stored, "private-diagnostic") {
		t.Fatal("activity or private output reached durable state", err)
	}
	if err := os.WriteFile(retry, nil, 0600); err != nil {
		t.Fatal(err)
	}
	waitProcessState(t, func() bool {
		r, err = b.Run(r.ID)
		return err == nil && len(r.current().Attempts) == 2 && r.last().Status == "running"
	})
	if next, err := b.Summary(r.ID); err != nil || next.Activity != nil || r.Activity != nil || r.last().ID == active.last().ID {
		t.Fatal("previous attempt's activity survived a retry", err)
	}
	if err := os.WriteFile(done, nil, 0600); err != nil {
		t.Fatal(err)
	}
	finished := b.wait(r, "completed")
	if finished.Activity != nil || b.progress(r.ID) != nil {
		t.Fatal("finished process still has activity")
	}
	if err := b.Close(); err != nil {
		t.Fatal(err)
	}
	b.open()
	if next, err := b.Summary(r.ID); err != nil || next.Status != "completed" || next.Activity != nil {
		t.Fatal("activity survived restart", err)
	}
}

func TestCheckOutputRedactsAndStaysEphemeral(t *testing.T) {
	b := newBench(t)
	d := stages("command")
	d.Nodes[0].Name = "Check"
	d.Nodes[0].Command = []string{"true"}
	r := b.start(b.save(d))
	r = b.wait(r, "completed")
	b.recordCheckOutput(r.ID, "attempt-1", "failed with password=placeholderValue")
	out, ok, err := b.CheckOutput(r.ID, "attempt-1")
	if err != nil || !ok || strings.Contains(out, "placeholderValue") || !strings.Contains(out, "[redacted]") {
		t.Fatalf("unexpected ephemeral output: out=%q ok=%t err=%v", out, ok, err)
	}
	var stored string
	if err := b.Service.db.QueryRow("SELECT body || summary FROM runs WHERE id=?", r.ID).Scan(&stored); err != nil || strings.Contains(stored, "placeholderValue") || strings.Contains(stored, "[redacted]") {
		t.Fatalf("ephemeral check output leaked into durable store: %v", err)
	}
}

func TestBaselineIgnoresMacOSAndToolCaches(t *testing.T) {
	b := newBench(t)
	p := b.project
	before, err := baseline(t.Context(), p)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(p.RootPath, ".DS_Store"), []byte("finder"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(p.RootPath, ".pytest_cache"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(p.RootPath, ".pytest_cache", "README.md"), []byte("cache"), 0600); err != nil {
		t.Fatal(err)
	}
	after, err := baseline(t.Context(), p)
	if err != nil || after.Digest != before.Digest {
		t.Fatalf("baseline changed for ignored caches: before=%s after=%s err=%v", before.Digest, after.Digest, err)
	}
}

func TestContainsPathCanonicalizesNestedDirs(t *testing.T) {
	dir := t.TempDir()
	child := filepath.Join(dir, "sub")
	if err := os.MkdirAll(child, 0700); err != nil {
		t.Fatal(err)
	}
	if !containsPath(dir, child) {
		t.Fatal("expected containsPath to match nested directory")
	}
	if containsPath(dir, filepath.Dir(dir)) {
		t.Fatal("expected parent directory not to be contained in child")
	}
}

func TestPauseClearedOnAttentionTransition(t *testing.T) {
	b := newBench(t)
	d := stages("select")
	d.Nodes[0].Name = "Select"
	var runID string
	b.exec.run = func(_ context.Context, _ Invocation, _ int) (Result, error) {
		_, err := b.update(runID, func(_ *sql.Tx, v *Run) error {
			v.Stop = "pause"
			return nil
		})
		if err != nil {
			t.Errorf("failed to request pause: %v", err)
		}
		return Result{Outcome: "input", Summary: "Need guidance."}, nil
	}
	w := b.save(d)
	r, err := b.Start(t.Context(), StartRequest{ID: w.ID, Version: w.Version, RequestID: "pause-clear", Authorize: true})
	if err != nil {
		t.Fatal(err)
	}
	runID = r.ID
	r = b.wait(r, "input")
	if r.Stop != "" {
		t.Fatalf("expected pending pause to be cleared when entering input, got %q", r.Stop)
	}
}

func waitProcessState(t *testing.T, condition func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !condition() {
		if time.Now().After(deadline) {
			t.Fatal("process did not reach the expected state")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// Kill the test process playing the desktop while the supervised command is
// running. The guard has no Go cleanup path and must revoke the group on EOF.
func TestProcessLeaseAndDesktopLoss(t *testing.T) {
	const helper = "AXV_TEST_WORKFLOW_DESKTOP"
	launch := func(ctx context.Context, root string) error {
		exec := NewExecutor(filepath.Join(root, "leases"), "")
		ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		_, err := exec.Execute(ctx, Invocation{ID: "attempt", Root: root,
			Command: []string{"/bin/sh", "-c", "touch started; sleep 1; touch stale-write"}})
		return err
	}
	if root := os.Getenv(helper); root != "" {
		t.Fatal(launch(t.Context(), root))
	}
	for _, mode := range []string{"cancel", "kill-desktop"} {
		t.Run(mode, func(t *testing.T) {
			root := t.TempDir()
			runner := NewExecutor(filepath.Join(root, "leases"), "")
			exists := func(name string) bool {
				_, err := os.Stat(filepath.Join(root, name))
				return err == nil
			}
			var stop func()
			if mode == "kill-desktop" {
				cmd := exec.CommandContext(t.Context(), os.Args[0], "-test.run=^TestProcessLeaseAndDesktopLoss$")
				cmd.Env = append(os.Environ(), helper+"="+root)
				if err := cmd.Start(); err != nil {
					t.Fatal(err)
				}
				stop = func() {
					if err := cmd.Process.Kill(); err != nil {
						t.Fatal(err)
					}
					_ = cmd.Wait()
				}
			} else {
				ctx, cancel := context.WithCancel(t.Context())
				defer cancel()
				done := make(chan error, 1)
				go func() { done <- launch(ctx, root) }()
				stop = func() {
					cancel()
					if err := <-done; !errors.Is(err, context.Canceled) {
						t.Fatalf("cancellation failed: %v", err)
					}
				}
			}
			waitProcessState(t, func() bool { return exists("started") })
			if busy, err := runner.Busy("attempt"); !busy || err != nil {
				t.Fatalf("live process lost its lease: %v, %v", busy, err)
			}
			if _, err := runner.Execute(t.Context(), Invocation{ID: "attempt", Root: root, Command: []string{"true"}}); err == nil {
				t.Fatal("admitted duplicate execution")
			}
			stop()
			waitProcessState(t, func() bool {
				busy, err := runner.Busy("attempt")
				return !busy && err == nil
			})
			time.Sleep(1100 * time.Millisecond)
			if exists("stale-write") {
				t.Fatal("command continued writing after owner loss")
			}
		})
	}
}

func TestBaselineDigestCacheHitsAndInvalidates(t *testing.T) {
	b := newBench(t)
	p := b.project
	file := filepath.Join(p.RootPath, "sample.txt")
	if err := os.WriteFile(file, []byte("aaaa"), 0600); err != nil {
		t.Fatal(err)
	}
	oldTime := time.Now().Add(-10 * time.Second)
	if err := os.Chtimes(file, oldTime, oldTime); err != nil {
		t.Fatal(err)
	}
	first, err := baseline(t.Context(), p)
	if err != nil {
		t.Fatal(err)
	}
	second, err := baseline(t.Context(), p)
	if err != nil || second != first {
		t.Fatalf("expected stable cached baseline: first=%+v second=%+v err=%v", first, second, err)
	}
	info, err := os.Stat(file)
	if err != nil {
		t.Fatal(err)
	}
	dev, ino, ok := filelock.FileIdentity(info)
	if !ok {
		t.Skip("platform lacks file identity")
	}
	key := digestCacheKey{dev: dev, ino: ino, size: info.Size(), mtimeNano: info.ModTime().UnixNano(), mode: info.Mode()}
	digestCacheMu.Lock()
	_, hit := digestCache[key]
	digestCacheMu.Unlock()
	if !hit {
		t.Fatal("expected baseline digest to be cached")
	}
	// Same-length rewrite with fresh mtime must bypass cache and change digest.
	if err := os.WriteFile(file, []byte("bbbb"), 0600); err != nil {
		t.Fatal(err)
	}
	third, err := baseline(t.Context(), p)
	if err != nil || third.Digest == first.Digest {
		t.Fatalf("expected rewritten file to invalidate baseline digest: first=%s third=%s err=%v", first.Digest, third.Digest, err)
	}
	// Hard-linked file must still be rejected even if its inode was cached.
	if err := os.Chtimes(file, oldTime, oldTime); err != nil {
		t.Fatal(err)
	}
	if _, err := baseline(t.Context(), p); err != nil {
		t.Fatal(err)
	}
	if err := os.Link(file, filepath.Join(p.RootPath, "sample-link.txt")); err != nil {
		t.Fatal(err)
	}
	if _, err := baseline(t.Context(), p); err == nil {
		t.Fatal("expected hard-linked file to be rejected despite cache")
	}
}
