package workflows

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func cycleGrant(w Workflow, iterations, repairs int) StartRequest {
	return StartRequest{
		ID: w.ID, Version: w.Version, RequestID: rand.Text(), Authorize: true,
		Budget: &RunBudget{Iterations: iterations, Seconds: 14400, Repairs: repairs},
	}
}

func rejection(id string) Result {
	return Result{Outcome: "fail", Summary: "Example failed.", Findings: []Finding{{
		Severity: "high", Output: "guide.md", CaseID: id, Evidence: "Unexpected output.",
		Uncertainty: "none", Action: "Correct the example.",
	}}}
}

func TestSharedBudgetAcrossTopics(t *testing.T) {
	b := newBench(t)
	d := cycleChecks(CycleTemplate(), []string{"test", "-s", "guide.md"}, "Check the file.")
	d.Limits = Limits{Iterations: 1, Seconds: 60, Failures: 1, Consecutive: 1, Rework: 1}
	d.Nodes[2].Approval, d.Nodes[7].Approval = true, true
	w := b.save(d)
	req := cycleGrant(w, 2, 7)
	req.AutoChecks = true
	b.executor = &withCommands{b.exec, NewExecutor(t.TempDir(), "")}
	rejections := [2]int{}
	b.exec.run = func(_ context.Context, in Invocation, i int) (Result, error) {
		topic := 0
		if strings.Contains(in.Prompt, "iteration 2 ·") {
			topic++
		}
		if in.Write {
			if !strings.Contains(in.Prompt, "of 7 shared repairs") {
				t.Error("writer lost the grant")
			}
			return passing(), os.WriteFile(filepath.Join(in.Root, "guide.md"), fmt.Append(nil, i), 0600)
		}
		if strings.Contains(in.Prompt, " · review (") {
			if strings.Contains(in.Prompt, "Run budget at dispatch") || strings.Contains(in.Prompt, "Unexpected output.") {
				t.Error("review saw budget pressure or earlier findings")
			}
			if rejections[topic] < []int{5, 2}[topic] {
				rejections[topic]++
				return rejection(fmt.Sprintf("case-%d", i)), nil
			}
		}
		return passing(), nil
	}
	r, err := b.Start(t.Context(), req)
	if err != nil {
		t.Fatal(err)
	}
	r = b.wait(r, "completed")
	if r.RepairsUsed != 7 || r.Failures != 0 || r.Consecutive != 0 || r.Iteration != 2 ||
		r.Iterations[0].Reworks != 5 || r.current().Reworks != 2 || r.current().Handoff == "" ||
		r.Definition.Limits != d.Limits || !sameBudget(req.Budget, r.Budget) {
		t.Fatal("grant changed, counted checks twice, skipped revalidation or reset at handoff", r.Summary, r.RepairsUsed)
	}
	for _, it := range r.Iterations {
		var checks int
		for _, a := range it.Attempts {
			if a.Thread == "command" && a.Status == "passed" {
				checks++
			}
		}
		if checks != it.Reworks+2 {
			t.Fatal("omitted a trusted check", checks)
		}
	}
}

func TestSharedBudgetAuthorization(t *testing.T) {
	b := newBench(t)
	d := CycleTemplate()
	d.Nodes[0].Approval = true
	w := b.save(d)
	ctx := t.Context()
	for _, limit := range []RunBudget{{0, 1, 0}, {101, 1, 0}, {1, 0, 0}, {1, 2592001, 0}, {1, 60, -1}, {1, 60, 101}} {
		req := cycleGrant(w, 1, 0)
		req.Budget = &limit
		if _, err := b.Start(ctx, req); err == nil {
			t.Fatal("invalid budget", limit)
		}
	}
	if _, err := b.Start(ctx, cycleGrant(b.save(Templates()[0]), 1, 1)); err == nil {
		t.Fatal("custom method accepted cycle authority")
	}
	req := cycleGrant(w, 1, 0)
	r, err := b.Start(ctx, req)
	if err != nil {
		t.Fatal(err)
	}
	r = b.wait(r, "approval")
	b.Close()
	b.open()
	for _, budget := range []*RunBudget{nil, {2, 14400, 0}, {1, 14401, 0}, {1, 14400, 1}} {
		changed := req
		changed.Budget = budget
		if _, err := b.Start(ctx, changed); !errors.Is(err, stale) {
			t.Fatal("request ID rebound", err)
		}
	}
	again, err := b.Start(ctx, req)
	if err != nil || again.ID != r.ID || again.StartedAt != r.StartedAt || !sameBudget(again.Budget, req.Budget) {
		t.Fatal("lost grant on restart", err)
	}
	b.act(again, "cancel")
}

func TestRepairStallAndOwnerGuidance(t *testing.T) {
	b := newBench(t)
	w := b.save(CycleTemplate())
	req := cycleGrant(w, 1, 8)
	b.exec.run = func(_ context.Context, in Invocation, i int) (Result, error) {
		if in.Write {
			return passing(), os.WriteFile(filepath.Join(in.Root, "guide.md"), fmt.Append(nil, i), 0600)
		}
		if strings.Contains(in.Prompt, " · review (") {
			res := rejection("missing-index")
			res.Summary = fmt.Sprint("Wording changes on attempt ", i)
			return res, nil
		}
		return passing(), nil
	}
	r, err := b.Start(t.Context(), req)
	if err != nil {
		t.Fatal(err)
	}
	r = b.wait(r, "input")
	if r.RepairsUsed != 3 || r.Failures != 0 || r.last().Repair != "stalled" || r.CanRepair || r.current().Commit != "" || !strings.Contains(r.Reason, "No progress") {
		t.Fatal("expected owner input after a strategy change", r.Summary)
	}
	var changes int
	for _, a := range r.current().Attempts {
		if strings.Contains(a.Prompt, "Change approach now") {
			changes++
		}
	}
	if changes != 1 {
		t.Fatal("wrong number of strategy changes", changes)
	}
	b.Close()
	b.open()
	r, err = b.Run(r.ID)
	if err != nil || r.Status != "input" || r.RepairsUsed != 3 {
		t.Fatal("lost stall on restart", err)
	}
	if _, err := b.Control(t.Context(), r.ID, Control{Action: "resume", UpdatedAt: r.UpdatedAt}); err == nil {
		t.Fatal("resumed without guidance")
	}
	b.exec.run = nil
	continued, err := b.Control(t.Context(), r.ID, Control{Action: "input", Input: "Use the public index.", UpdatedAt: r.UpdatedAt})
	if err != nil {
		t.Fatal(err)
	}
	finished := b.wait(continued, "completed")
	next := finished.current().Attempts[len(r.current().Attempts)]
	if next.Kind != "rework" || next.NodeID != "work" || !strings.Contains(next.Prompt, "Use the public index.") || !strings.Contains(next.Prompt, r.last().ID) || finished.RepairsUsed != 4 {
		t.Fatal("owner input bypassed the repair")
	}
}

func TestSharedGrantExhaustionAndRenewal(t *testing.T) {
	b := newBench(t)
	w := b.save(CycleTemplate())
	req := cycleGrant(w, 1, 0)
	b.exec.run = func(_ context.Context, in Invocation, _ int) (Result, error) {
		if strings.Contains(in.Prompt, " · verify (") {
			return rejection("missing-entry"), nil
		}
		return passing(), nil
	}
	r, err := b.Start(t.Context(), req)
	if err != nil {
		t.Fatal(err)
	}
	r = b.wait(r, "failed")
	if !r.CanRepair || r.RepairsUsed != 0 || r.Failures != 0 || r.last().Repair != "exhausted" {
		t.Fatal("wrong exhaustion", r.Summary)
	}
	renew := cycleGrant(w, 1, 1)
	renew.RepairOf = r.ID
	for _, limit := range []*RunBudget{nil, {1, 20, 0}, {2, 20, 1}} {
		bad := renew
		bad.Budget = limit
		if _, err = b.Start(t.Context(), bad); err == nil {
			t.Fatal("accepted unauthorized extension", limit)
		}
	}
	b.exec.run = nil
	fixed, err := b.Start(t.Context(), renew)
	if err != nil {
		t.Fatal(err)
	}
	fixed = b.wait(fixed, "completed")
	if fixed.RepairsUsed != 1 || fixed.ID == r.ID || fixed.RepairOf != r.ID || fixed.current().Attempts[len(r.current().Attempts)].Kind != "rework" {
		t.Fatal("invalid grant renewal")
	}
}

func TestBudgetedTechnicalFailure(t *testing.T) {
	b := newBench(t)
	d := CycleTemplate()
	d.Nodes[2].Retries = 1
	w := b.save(d)
	b.exec.run = func(_ context.Context, in Invocation, _ int) (Result, error) {
		if strings.Contains(in.Prompt, " · verify (") {
			return Result{}, errors.New("provider unavailable")
		}
		return passing(), nil
	}
	r, err := b.Start(t.Context(), cycleGrant(w, 1, 8))
	if err != nil {
		t.Fatal(err)
	}
	r = b.wait(r, "failed")
	if r.CanRepair || r.RepairsUsed != 0 || r.Failures != 2 || r.last().Kind != "retry" {
		t.Fatal("incorrect technical limits", r.Summary)
	}
}

func TestBudgetProgressEvidence(t *testing.T) {
	original := Attempt{Result: rejection("first"), After: Baseline{Digest: "a"}}
	changed := Attempt{Result: rejection("second"), After: Baseline{Digest: "b"}}
	if sameFailure(original, changed) {
		t.Error("different defects on the same output")
	}
	original.Result.Findings = append(original.Result.Findings, changed.Result.Findings...)
	if sameFailure(original, changed) {
		t.Error("closing a case was ignored")
	}
	changed.After = original.After
	if !sameFailure(original, changed) {
		t.Error("unchanged project treated as progress")
	}
	first := Attempt{After: Baseline{Digest: "a"}, Error: "exit 1, digest A"}
	second := Attempt{After: Baseline{Digest: "b"}, Error: first.Error}
	if !sameFailure(first, second) {
		t.Error("identical command outcome treated as progress")
	}
	second.Error = "exit 1, digest B"
	if sameFailure(first, second) {
		t.Error("different command evidence ignored")
	}
	first.CheckDigest, second.CheckDigest = "exit:1:same-normalized", "exit:1:same-normalized"
	if !sameFailure(first, second) {
		t.Error("normalized command digest should treat volatile output as no progress")
	}
	second.CheckDigest = "exit:1:different-normalized"
	if sameFailure(first, second) {
		t.Error("distinct normalized command digest should count as progress")
	}
}

func TestBudgetHandoff(t *testing.T) {
	b := newBench(t)
	w := b.save(CycleTemplate())
	b.exec.run = func(_ context.Context, in Invocation, _ int) (Result, error) {
		r := passing()
		if strings.Contains(in.Prompt, " · next (") {
			if !strings.Contains(in.Prompt, "use defer") {
				t.Error("missing decision guidance")
			}
			r.Outcome = "defer"
		}
		return r, nil
	}
	r, err := b.Start(t.Context(), cycleGrant(w, 2, 8))
	if err != nil {
		t.Fatal(err)
	}
	r = b.wait(r, "completed")
	if r.Iteration != 1 || !r.current().Deferred || !strings.Contains(r.current().Handoff, passing().Next) {
		t.Fatal("deferred topic lost its prompt")
	}
	deferral := passing()
	deferral.Outcome = "defer"
	for _, node := range w.Definition.Nodes {
		if _, err := parseResult(node, []byte(compact(deferral)), true); (err == nil) != (node.Kind == "next") {
			t.Fatal("unscoped defer", node.ID, err)
		}
	}
	check := w.Definition.Nodes[2]
	if _, err := parseResult(check, []byte(compact(rejection("bad case"))), true); err == nil {
		t.Fatal("accepted unstable case ID")
	}
	r.StartedAt = stamp()
	r.Budget.Seconds = 60
	r.current().Attempts = []Attempt{{NodeID: "work", Status: "passed", StartedAt: time.Now().Add(-65 * time.Second).Format(time.RFC3339Nano), EndedAt: stamp()}}
	if !r.shortOnTime() {
		t.Fatal("allowed another topic with insufficient time")
	}
	r.Budget.Seconds = 120
	r.current().Attempts = append(r.current().Attempts, r.current().Attempts[0])
	if r.shortOnTime() {
		t.Fatal("repeated passes inflated the estimate")
	}
}
