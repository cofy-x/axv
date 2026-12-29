package workflows

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestCycleDesignScope(t *testing.T) {
	d := CycleTemplate()
	d.LocalCommit = true
	d.Model, d.ReasoningEffort = "custom.codex", "high"
	d = cycleChecks(d, []string{"private-executable"}, "Private owner check")
	prompts := map[string]string{}
	for _, n := range d.Nodes {
		if n.Kind != "command" {
			prompts[n.ID] = "Inspect example.md in " + n.ID
		}
	}
	goal := "Make examples maintainable."
	reply := compact(map[string]any{"name": "Examples", "goal": "Replaced", "prompts": prompts})
	ex := &designFixture{replies: []string{strings.Replace(reply, "{", "{\"localCommit\":true,", 1), reply}}
	out, err := Design(t.Context(), ex, t.TempDir(), DesignRequest{Goal: goal, Definition: &d}, "")
	if err != nil || len(ex.calls) != 2 || !out.Cycle || !out.LocalCommit || out.Objective != goal || strings.Contains(ex.calls[0].Prompt, "private-executable") {
		t.Fatalf("wrong generation boundaries: %v", err)
	}
	if out.Model != d.Model || out.ReasoningEffort != d.ReasoningEffort || ex.calls[0].Model != d.Model || ex.calls[1].ReasoningEffort != d.ReasoningEffort {
		t.Fatal("cycle design lost model settings")
	}
	for i, n := range out.Nodes {
		original := d.Nodes[i]
		if original.Kind != "command" {
			original.Prompt = prompts[n.ID]
		}
		if compact(original) != compact(n) {
			t.Errorf("unexpected change to %s", n.ID)
		}
	}
	port := Portable(d)
	if port.Model != d.Model || port.ReasoningEffort != d.ReasoningEffort {
		t.Fatal("cycle export lost model settings")
	}
	if !port.Cycle || port.LocalCommit || len(port.Engineering) != 0 || strings.Contains(compact(port), "private-executable") || !port.Nodes[2].Approval || Validate(port) != nil {
		t.Fatal("portable cycle retained permission or dropped gate")
	}
	for _, n := range port.Nodes {
		ex := &designFixture{replies: []string{`{"name":"Edited","prompt":"Preserve examples","criteria":"Review example.md","inputs":[],"outputs":[]}`}}
		out, err := Design(t.Context(), ex, t.TempDir(), DesignRequest{Goal: goal, Definition: &port, NodeID: n.ID}, "")
		if err != nil || !slices.ContainsFunc(out.Nodes, func(v Node) bool {
			return v.ID == n.ID && v.Prompt == "Preserve examples" && v.Context == n.Context && v.From == n.From
		}) {
			t.Fatal("prompt edit", n.ID, err)
		}
	}
}

func TestCycleDraftBudgets(t *testing.T) {
	d := CycleTemplate()
	if d.Limits.Seconds != 14400 || d.Limits.Iterations != 2 || d.Limits.Consecutive != 2 || d.Limits.Rework != 8 {
		t.Fatal("unexpected project cycle launch defaults")
	}
	for _, n := range d.Nodes {
		if n.Timeout > d.Limits.Seconds || n.Timeout < 600 || n.Kind == "work" && n.Timeout < 1800 {
			t.Fatalf("unsuitable %s budget: %d", n.ID, n.Timeout)
		}
	}
	// Existing owner settings remain valid and are not upgraded in place.
	d.Nodes[1].Timeout, d.Limits.Rework, d.Limits.Failures = 900, 1, 4
	if err := Validate(d); err != nil {
		t.Fatal(err)
	}
}

func TestCycleStructure(t *testing.T) {
	for name, change := range map[string]func(*Definition){
		"custom commit":                        func(d *Definition) { d.Cycle = false },
		"skip review":                          func(d *Definition) { d.Nodes = slices.Delete(d.Nodes, 3, 4) },
		"skip recheck":                         func(d *Definition) { d.Nodes = slices.Delete(d.Nodes, 6, 7) },
		"select after commit in fresh context": func(d *Definition) { d.Nodes[8].Context = "fresh"; d.Nodes[8].From = "" },
		"next before commit":                   func(d *Definition) { d.Nodes[7], d.Nodes[8] = d.Nodes[8], d.Nodes[7] },
		"change trusted check": func(d *Definition) {
			*d = cycleChecks(*d, []string{"true"}, "check")
			d.Nodes[7].Command = []string{"false"}
		},
		"uncontrolled git": func(d *Definition) { *d = Templates()[0]; d.LocalCommit = true },
	} {
		t.Run(name, func(t *testing.T) {
			d := CycleTemplate()
			change(&d)
			if Validate(d) == nil {
				t.Fatal("accepted invalid cycle")
			}
		})
	}
}

func TestCycleHandoffAndLocalCommit(t *testing.T) {
	b := newBench(t)
	root := b.project.RootPath
	ctx := t.Context()
	if v, err := b.ProjectStatus(ctx, b.project.ID); err != nil || v.CanCommit || v.Reason == "" {
		t.Fatal("non Git root", v, err)
	}
	writeFixture(t, root, "guide.md", "Initial\n")
	gitFixture(t, root)
	if v, err := b.ProjectStatus(ctx, b.project.ID); err != nil || !v.CanCommit {
		t.Fatal(v, err)
	}
	d := CycleTemplate()
	d.LocalCommit = true
	d.Limits.Iterations = 2
	d.Model, d.ReasoningEffort = "fixture-codex", "ultra"
	w := b.save(d)
	writeFixture(t, root, "extra", "owner data")
	if _, err := b.Start(ctx, StartRequest{ID: w.ID, Version: w.Version, RequestID: rand.Text(), Authorize: true}); err == nil {
		t.Fatal("authorized dirty project")
	}
	if err := os.Remove(filepath.Join(root, "extra")); err != nil {
		t.Fatal(err)
	}
	b.exec.run = func(_ context.Context, in Invocation, _ int) (Result, error) {
		if in.Model != d.Model || in.ReasoningEffort != d.ReasoningEffort {
			return Result{}, Problem("model selection changed across execution contexts")
		}
		r := passing()
		switch {
		case strings.Contains(in.Prompt, " · work (fresh)"):
			if !in.Retain || !in.Write || in.Resume != "" {
				return Result{}, Problem("unexpected writer")
			}
			r.Artifacts = []string{"guide.md"}
			return r, os.WriteFile(filepath.Join(root, "guide.md"), []byte(in.ID), 0600)
		case strings.Contains(in.Prompt, " · retrospective (independent)"):
			r.Findings = []Finding{{"P1", "Duplicate rule", "none", "Reconcile rules", "AGENTS.md", ""}}
		case strings.Contains(in.Prompt, " · improve (continue)"):
			if !in.Write || in.Resume == "" || !strings.Contains(in.Prompt, "Reconcile rules") {
				return Result{}, Problem("incorrect improvement")
			}
			r.Artifacts = []string{"AGENTS.md"}
			return r, os.WriteFile(filepath.Join(root, "AGENTS.md"), []byte("Check existing examples first."), 0600)
		case strings.Contains(in.Prompt, " · next (continue)"):
			r.Objective = "Add a table"
			if in.Write || in.Resume == "" {
				return Result{}, Problem("unexpected next context")
			}
		case strings.Contains(in.Prompt, " · handoff (continue)"):
			if !strings.Contains(in.Prompt, "Add a table") {
				return Result{}, Problem("missing objective")
			}
			r.Next = strings.Repeat("Example ", 1900) + "End of complete prompt."
		}
		return r, nil
	}
	r := b.wait(b.start(w), "completed")
	if len(r.Iterations) != 2 {
		t.Fatal(r.Status)
	}
	assertCycleThreads(t, r)
	for _, it := range r.Iterations {
		if it.Commit == "" || it.Commit != it.End.Revision || it.Start.Revision == it.Commit || !strings.Contains(it.Handoff, "End of complete prompt.") {
			t.Fatal("incomplete cycle", it.Number)
		}
	}
	if r.Iterations[0].End != r.Iterations[1].Start {
		t.Fatal("changed accepted baseline")
	}
	if v, err := b.ProjectStatus(ctx, b.project.ID); err != nil || !v.CanCommit {
		t.Fatal(v, err)
	}
}

func TestCycleStopAndGitDrift(t *testing.T) {
	t.Run("no further work", func(t *testing.T) {
		b := newBench(t)
		b.exec.run = func(_ context.Context, in Invocation, _ int) (Result, error) {
			if strings.Contains(in.Prompt, " · next (continue)") {
				return Result{Outcome: "stop", Summary: "No topics remain."}, nil
			}
			return passing(), nil
		}
		r := b.wait(b.start(b.save(CycleTemplate())), "completed")
		if len(r.Iterations) != 1 || r.current().Commit != "" || !strings.Contains(r.current().Handoff, "No topics remain.") {
			t.Fatal("no sealed stop")
		}
	})
	t.Run("branch switch at same revision", func(t *testing.T) {
		b := newBench(t)
		writeFixture(t, b.project.RootPath, "file", "original")
		gitFixture(t, b.project.RootPath)
		b.exec.run = func(_ context.Context, in Invocation, _ int) (Result, error) {
			if in.Write {
				cmd := exec.Command("git", "checkout", "-qb", "another")
				cmd.Dir = in.Root
				return passing(), cmd.Run()
			}
			return passing(), nil
		}
		d := CycleTemplate()
		d.LocalCommit = true
		r := b.wait(b.start(b.save(d)), "recovery")
		if r.last().Before.Revision != r.last().After.Revision || r.last().Before.Branch == r.last().After.Branch {
			t.Fatal("same-commit branch switch not detected")
		}
		if _, err := b.Control(t.Context(), r.ID, Control{Action: "recover", UpdatedAt: r.UpdatedAt}); err == nil {
			t.Fatal("accepted changed branch")
		}
	})
}

func TestCycleRecheckWithoutRefinement(t *testing.T) {
	b := newBench(t)
	d := CycleTemplate()
	d.Limits.Iterations = 1
	d.Nodes[6].Prompt = "Check integrated result."
	failed := false
	b.exec.run = func(_ context.Context, in Invocation, _ int) (Result, error) {
		r := passing()
		if !failed && strings.Contains(in.Prompt, "Check integrated result.") && strings.Contains(in.Prompt, " · verify (") {
			failed = true
			r.Outcome = "fail"
			r.Findings = []Finding{{"high", "Mismatched example", "none", "Correct it", "README.md", ""}}
		}
		return r, nil
	}
	r := b.wait(b.start(b.save(d)), "completed")
	for i, a := range r.current().Attempts {
		if a.NodeID == "recheck" && a.Status == "failed" {
			next := r.current().Attempts[i+1]
			if next.NodeID != "work" || next.Kind != "rework" || !strings.Contains(next.Prompt, "Mismatched example") {
				t.Fatal("rework skipped writer or evidence")
			}
			return
		}
	}
	t.Fatal("did not exercise failed check")
}

func TestCycleBlockedChecksAndSealedStop(t *testing.T) {
	b := newBench(t)
	d := CycleTemplate()
	d.Nodes[6].Tools = []string{"axv-missing-cycle-check"}
	r := b.wait(b.start(b.save(d)), "blocked")
	if _, err := b.Control(t.Context(), r.ID, Control{Action: "retry", UpdatedAt: r.UpdatedAt}); err == nil || b.exec.calls.Load() != 0 {
		t.Fatal("retry skipped missing prerequisite")
	}
	b.act(r, "cancel")
	d = CycleTemplate()
	d.Nodes[0].Approval = true
	r = b.wait(b.start(b.save(d)), "approval")
	b.cancel()
	b.wg.Wait()
	r, err := b.update(r.ID, func(_ *sql.Tx, r *Run) error {
		r.Status = "running"
		r.current().Handoff = "Fresh implementation instructions."
		r.current().End = r.Expected
		r.current().NextObjective = "One more example"
		r.Index = len(r.Definition.Nodes)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	r = b.act(r, "stop-iteration")
	if r.Status != "paused" || r.Stop != "" || r.Iteration != 1 {
		t.Fatal("advanced beyond sealed handoff")
	}
}

func TestCycleCheckGrant(t *testing.T) {
	b := newBench(t)
	ctx := t.Context()
	d := cycleChecks(CycleTemplate(), []string{"true"}, "Confirm the project builds.")
	d.Limits.Iterations = 2
	d.Nodes[2].Approval, d.Nodes[7].Approval = true, true
	d.Nodes[0].Approval = true
	w := b.save(d)
	req := StartRequest{ID: w.ID, Version: w.Version, RequestID: rand.Text(), Authorize: true, AutoChecks: true}
	r, err := b.Start(ctx, req)
	if err != nil {
		t.Fatal(err)
	}
	r = b.wait(r, "approval")
	if r.Index != 0 || !r.AutoChecks {
		t.Fatal("non-command approval bypassed")
	}
	b.Close()
	b.open()
	if same, err := b.Start(ctx, req); err != nil || same.ID != r.ID || !same.AutoChecks {
		t.Fatal("grant was not persisted", err)
	}
	req.AutoChecks = false
	if _, err := b.Start(ctx, req); !errors.Is(err, stale) {
		t.Fatal("reused request ID with a different grant", err)
	}
	b.exec.run = func(_ context.Context, in Invocation, call int) (Result, error) {
		if len(in.Command) > 0 && call == 3 {
			return Result{}, ErrCheckFailed
		}
		return passing(), nil
	}
	r = b.wait(b.act(r, "approve"), "completed")
	if len(r.Iterations) != 2 || r.Failures != 1 || r.Iterations[0].Reworks != 1 || !r.Definition.Nodes[2].Approval {
		t.Fatal("unexpected run outcome", r.Failures, len(r.Iterations))
	}
	for _, it := range r.Iterations {
		var checks int
		for _, a := range it.Attempts {
			if a.NodeID == "test" || a.NodeID == "retest" {
				checks++
			}
		}
		if checks != 2+it.Reworks {
			t.Fatal("missed check", it.Number, checks)
		}
	}
	next := b.wait(b.start(w), "approval")
	next = b.wait(b.act(next, "approve"), "approval")
	if next.AutoChecks || next.Index != 2 {
		t.Fatal("grant leaked into a new run")
	}
}

func TestRejectInapplicableCheckGrant(t *testing.T) {
	b := newBench(t)
	custom := stages("verify")
	custom.Nodes[0] = command("true")
	custom.Nodes[0].Approval = true
	for _, d := range []Definition{custom, CycleTemplate(), cycleChecks(CycleTemplate(), []string{"true"}, "check")} {
		w := b.save(d)
		if _, err := b.Start(t.Context(), StartRequest{ID: w.ID, Version: w.Version, RequestID: rand.Text(), Authorize: true, AutoChecks: true}); err == nil {
			t.Fatal("accepted an inapplicable grant")
		}
	}
}
