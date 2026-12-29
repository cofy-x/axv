package workflows

import (
	"context"
	"crypto/rand"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
)

// Run the actual trusted command so eligibility uses the same exit evidence
// as a live cycle. Only the agent is simulated.
func failedRepairCycle(t *testing.T, iterations int) (*bench, Run, StartRequest) {
	t.Helper()
	b := newBench(t)
	writeFixture(t, b.project.RootPath, "guide.md", "Initial")
	gitFixture(t, b.project.RootPath)
	d := cycleChecks(CycleTemplate(), []string{"grep", "-q", "verified", "guide.md"}, "Check the example.")
	d.LocalCommit = true
	d.Nodes[2].Approval, d.Nodes[7].Approval = true, true
	d.Limits.Iterations, d.Limits.Rework = iterations, 2
	w := b.save(d)
	checks := NewExecutor(t.TempDir(), "")
	b.exec.run = func(ctx context.Context, in Invocation, _ int) (Result, error) {
		r := passing()
		switch {
		case len(in.Command) > 0:
			in.Started = nil // The bench already recorded this attempt's start.
			_, err := checks.Execute(ctx, in)
			return r, err
		case strings.Contains(in.Prompt, " · next ("):
			r.Objective = "Add a second example"
		case in.Write:
			content := "Incomplete"
			if iterations == 2 && strings.Contains(in.Prompt, "iteration 1 · work") {
				content = "First verified example"
			}
			r.Artifacts = []string{"guide.md"}
			return r, os.WriteFile(filepath.Join(in.Root, "guide.md"), []byte(content), 0600)
		}
		return r, nil
	}
	req := StartRequest{ID: w.ID, Version: w.Version, RequestID: rand.Text(), Authorize: true, AutoChecks: true}
	r, err := b.Start(t.Context(), req)
	if err != nil {
		t.Fatal(err)
	}
	r = b.wait(r, "failed")
	if !r.CanRepair || r.Iteration != iterations || r.last().NodeID != "test" || r.current().Reworks != d.Limits.Rework {
		t.Fatalf("expected an exhausted trusted check, got %s at %s", r.Reason, r.Node)
	}
	req.RequestID, req.RepairOf = rand.Text(), r.ID
	return b, r, req
}

func TestCycleRepairRechecksAndCommits(t *testing.T) {
	b, failed, req := failedRepairCycle(t, 2)
	ctx := t.Context()
	original := b.exec.run
	b.exec.run = func(ctx context.Context, in Invocation, call int) (Result, error) {
		if !in.Write {
			return original(ctx, in, call)
		}
		r := passing()
		r.Artifacts = []string{"guide.md"}
		return r, os.WriteFile(filepath.Join(in.Root, "guide.md"), []byte("Second verified example"), 0600)
	}
	r, err := b.Start(ctx, req)
	if err != nil {
		t.Fatal(err)
	}
	if r.ID == failed.ID || r.RepairOf != failed.ID || !r.AutoChecks || r.Failures != 0 || r.Consecutive != 0 ||
		r.Iteration != 2 || r.current().Reworks != 1 || r.Index != 1 || r.NextKind != "rework" {
		t.Fatal("repair did not start with a fresh grant and budget at the current writer")
	}
	if !reflect.DeepEqual(r.Iterations[0], failed.Iterations[0]) || !reflect.DeepEqual(r.current().Attempts, failed.current().Attempts) {
		t.Fatal("lost previous handoff or attempt history")
	}
	r = b.wait(r, "completed")
	attempts := r.current().Attempts[len(failed.current().Attempts):]
	first := attempts[0]
	if first.Kind != "rework" || first.Before != failed.Expected || !strings.Contains(first.Prompt, failed.last().ID) ||
		!strings.Contains(first.Prompt, "Add a second example") || !strings.Contains(first.Prompt, failed.last().Error) {
		t.Fatal("missing correction evidence or current topic")
	}
	var nodes []string
	for _, a := range attempts {
		nodes = append(nodes, a.NodeID)
	}
	if !slices.Equal(nodes, []string{"work", "test", "verify", "review", "retrospective", "retest", "recheck", "commit", "next", "handoff"}) {
		t.Fatal("unexpected stages after repair", nodes)
	}
	if r.CanRepair || r.current().Commit == "" || r.current().Commit != r.Expected.Revision || r.current().Commit == failed.Expected.Revision {
		t.Fatal("missing verified local commit")
	}
	if old, err := b.Run(failed.ID); err != nil || !reflect.DeepEqual(old, failed) {
		t.Fatal("repair rewrote earlier terminal evidence", err)
	}
	if same, err := b.Start(ctx, req); err != nil || same.ID != r.ID {
		t.Fatal("replayed repair was not idempotent", err)
	}
	req.RepairOf = ""
	if _, err := b.Start(ctx, req); !errors.Is(err, stale) {
		t.Fatal("request reused without its repair target", err)
	}
}

func TestCycleRepairAuthorization(t *testing.T) {
	b, failed, req := failedRepairCycle(t, 1)
	ctx := t.Context()
	reject := func(in StartRequest) {
		t.Helper()
		if _, err := b.Start(ctx, in); err == nil {
			t.Fatal("accepted invalid repair", in)
		}
	}
	invalid := req
	invalid.Authorize = false
	reject(invalid)
	invalid = req
	invalid.RepairOf = ""
	reject(invalid)
	invalid = req
	invalid.ID = b.save(failed.Definition).ID
	reject(invalid)
	writeFixture(t, b.project.RootPath, "extra.md", "unrelated owner changes")
	reject(req)
	if err := os.Remove(filepath.Join(b.project.RootPath, "extra.md")); err != nil {
		t.Fatal(err)
	}
	req.AutoChecks = false
	r, err := b.Start(ctx, req)
	if err != nil {
		t.Fatal(err)
	}
	r = b.wait(r, "approval")
	if r.AutoChecks || r.Index != 2 || r.Expected != failed.Expected {
		t.Fatal("inherited an earlier check grant or changed the fixture baseline")
	}
	b.act(r, "cancel")
	req.RequestID = rand.Text()
	reject(req) // Exact same files but a newer run already used the repair.
	req.RepairOf = r.ID
	reject(req)
}

func TestCycleRepairRequiresFailedVerdictAndSameVersion(t *testing.T) {
	for _, verdict := range []bool{false, true} {
		name := "verification unavailable"
		if verdict {
			name = "verification failed"
		}
		t.Run(name, func(t *testing.T) {
			b := newBench(t)
			writeFixture(t, b.project.RootPath, "guide.md", "Initial")
			gitFixture(t, b.project.RootPath)
			d := CycleTemplate()
			d.LocalCommit, d.Limits.Failures = true, 1
			w := b.save(d)
			b.exec.run = func(_ context.Context, in Invocation, _ int) (Result, error) {
				r := passing()
				if in.Write {
					return r, os.WriteFile(filepath.Join(in.Root, "guide.md"), []byte("Draft"), 0600)
				}
				if strings.Contains(in.Prompt, " · verify (") {
					if !verdict {
						return Result{}, errors.New("provider unavailable")
					}
					r.Outcome = "fail"
					r.Findings = []Finding{{"high", "Missing example", "none", "Add the example", "guide.md", ""}}
				}
				return r, nil
			}
			failed := b.wait(b.start(w), "failed")
			if failed.CanRepair != verdict || failed.last().NodeID != "verify" || failed.Failures != 1 {
				t.Fatal("incorrect failure-limit eligibility", failed.Reason)
			}
			if verdict {
				w.Definition.Objective = "Work on a different goal."
				updated, err := b.Save(t.Context(), w, "Change goal")
				if err != nil {
					t.Fatal(err)
				}
				w = updated
			}
			req := StartRequest{ID: w.ID, Version: w.Version, RequestID: rand.Text(), Authorize: true, RepairOf: failed.ID}
			if _, err := b.Start(t.Context(), req); err == nil {
				t.Fatal("accepted repair without a failed verdict for the authorized version")
			}
		})
	}
}
