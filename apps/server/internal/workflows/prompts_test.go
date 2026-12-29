package workflows

import (
	"strings"
	"testing"
	"unicode/utf8"
)

func TestCycleTopicDirection(t *testing.T) {
	d := CycleTemplate()
	d.Objective = "Deliver a distinct example each round. Preserve published examples."
	for _, n := range d.Nodes {
		got := Render(d, n, Run{})
		if !strings.Contains(got, d.Objective) {
			t.Fatal("missing project goal", n.ID)
		}
		if strings.Contains(got, "per-iteration deliverable") != (n.Kind == "select" || n.Kind == "next") {
			t.Fatal("unexpected selection role", n.ID)
		}
		if n.Kind == "handoff" && !strings.Contains(got, "deliverable and exclusions") {
			t.Fatal("lost topic direction at handoff")
		}
	}
}

func TestCycleCarriesTopicChecksIntoFreshContexts(t *testing.T) {
	d := CycleTemplate()
	it := Iteration{Number: 1, Objective: "Describe discoveries", Rationale: "Check initial discovery, reversal and trip reset."}
	r := Run{Iterations: []Iteration{it}}
	for _, n := range d.Nodes {
		got := strings.Contains(Render(d, n, r), it.Rationale)
		if got != (n.Kind != "select") {
			t.Errorf("%s: includes selection rationale = %v", n.ID, got)
		}
	}
	n := templateNode("review")
	n.Context = "blind"
	if strings.Contains(Render(d, n, r), it.Rationale) {
		t.Fatal("blind review included selection rationale")
	}
}

func TestReviewEvidenceSeparation(t *testing.T) {
	d := Templates()[0]
	d.Objective = "protected-contract"
	d.Nodes = append(d.Nodes, Node{
		ID: "tests", Kind: "command", Name: "Compatibility assertions",
		Command:  []string{"/owner-private/bin/python3", "private-script-path.py"},
		Criteria: "Includes all original examples",
	})
	it := Iteration{
		Number: 2, Objective: "current-objective",
		Attempts: []Attempt{
			{NodeID: "work", Status: "passed", Prompt: "full-private-prompt", Result: Result{Summary: "writer-claim"}, Artifacts: []Artifact{{Path: "work.txt", SHA256: "observed-digest"}}},
			{NodeID: "tests", Status: "passed", Result: Result{Summary: "output-digest"}, Before: Baseline{Digest: "command-before"}, After: Baseline{Digest: "command-after"}},
		},
	}
	r := Run{Input: "owner-clarification", Iterations: []Iteration{{Handoff: "prior-lesson"}, it}}
	check := func(prompt string, required, excluded []string) {
		t.Helper()
		for _, s := range required {
			if !strings.Contains(prompt, s) {
				t.Fatalf("missing %q in prompt %q", s, prompt)
			}
		}
		for _, s := range excluded {
			if strings.Contains(prompt, s) {
				t.Fatalf("unnecessary context %q in prompt", s)
			}
		}
	}
	private := []string{"full-private-prompt", "owner-private", "private-script-path"}
	check(Render(d, d.Nodes[1], r), []string{"prior-lesson", "writer-claim", "owner-clarification"}, private)
	receipts := []string{"observed-digest", "command-before", "command-after", "output-digest", "python3", "Compatibility assertions", "Includes all original examples"}
	for _, i := range []int{2, 3} {
		check(Render(d, d.Nodes[i], r), append(receipts, "protected-contract", "current-objective"), append(private, "writer-claim", "prior-lesson"))
	}
	n := d.Nodes[3]
	n.Prompt, n.Context, n.Criteria = "What is represented?", "blind", "desired-answer"
	blind := Render(d, n, r)
	check(blind, []string{n.Prompt}, append(append(private, receipts...), "writer-claim", "prior-lesson", "protected-contract", "current-objective", "owner-clarification", "desired-answer"))
	if blind != Render(Definition{}, n, Run{}) {
		t.Fatal("blind prompt depends on external state")
	}
}

func TestImprovementOnlyUsesAuthorizedFindings(t *testing.T) {
	d := Templates()[0]
	d.Engineering = []string{"P1"}
	a := Attempt{NodeID: "retrospective", Status: "passed", Result: Result{Findings: []Finding{
		{Severity: "P0", Action: "blocked-fix"}, {Severity: "P1", Action: "authorized-fix"}, {Severity: "Deferred", Action: "unsupported-fix"},
	}}}
	it := Iteration{Attempts: []Attempt{a}}
	prompt := Render(d, templateNode("improve"), Run{Iterations: []Iteration{it}})
	if !strings.Contains(prompt, "authorized-fix") || strings.Contains(prompt, "blocked-fix") || strings.Contains(prompt, "unsupported-fix") {
		t.Fatal(prompt)
	}
	it.Attempts = append(it.Attempts, Attempt{NodeID: "retrospective", Status: "passed"})
	if len(engineeringFindings(d, it)) > 0 {
		t.Fatal("obsolete findings reused")
	}
}

func TestBoundedHandoffAndMeasuredBaseline(t *testing.T) {
	d := Templates()[0]
	d.Tasks = []string{"One", "Two"}
	it := Iteration{
		Number: 1, Version: 3, Start: Baseline{Revision: "abc", Digest: "start-digest"}, End: Baseline{Revision: "abc", Digest: "accepted-digest"},
		Objective: "One", Rationale: "A missing assertion.",
	}
	for range 50 {
		it.Attempts = append(it.Attempts, Attempt{NodeID: "review", Status: "failed", Result: Result{Summary: strings.Repeat("δ", 4000)}})
	}
	it.Attempts = append(it.Attempts, Attempt{NodeID: "handoff", ID: "final-evidence", Status: "passed", Result: Result{Summary: "Preserve the wrapper", Next: "Try the fallback."}})
	r := Run{ProjectID: "project-1", Root: "/selected", Expected: it.End, Iterations: []Iteration{it}}
	got := ComposeHandoff(d, r)
	if !utf8.ValidString(got) || len(got) > 64<<10 {
		t.Fatalf("invalid handoff, %d bytes", len(got))
	}
	for _, s := range []string{"project-1", "/selected", "start-digest", "accepted-digest", "A missing assertion.", "Two", "final-evidence", "Preserve the wrapper", "Try the fallback."} {
		if !strings.Contains(got, s) {
			t.Fatalf("missing %q", s)
		}
	}
	r.Expected.Digest = "drift"
	if ComposeHandoff(d, r) != "" {
		t.Fatal("accepted an unverified project baseline")
	}
	r.Iterations[0].Handoff = got
	r.Iterations = append(r.Iterations, Iteration{Number: 2, Objective: "Two"})
	if !strings.Contains(Render(d, d.Nodes[0], r), got) {
		t.Fatal("new context missed measured handoff")
	}
}

func TestCycleContinuationKeepsEvidenceWithoutReplayingAttempts(t *testing.T) {
	d := cycleChecks(CycleTemplate(), []string{"test", "-s", "guide.md"}, "Validate the guide.")
	d.LocalCommit = true
	d.Scope = "Keep the public interface."
	next := strings.Repeat("測", 5460) + "End."
	it := Iteration{
		Number: 1, Objective: "Write the reference guide", NextObjective: "Add a sample",
		NextRationale: "Preserve examples when adding the sample.",
		Start:         Baseline{Revision: "old-revision", Digest: "first-digest"},
		End:           Baseline{Revision: "new-revision", Digest: "final-digest"}, Commit: "new-revision",
		Proposal: &Proposal{NodeID: "select", Reason: "Recurring duplicate selection", Prompt: "proposed replacement"},
		Decision: "Rejected",
	}
	for range 8 {
		it.Attempts = append(it.Attempts, Attempt{NodeID: "review", Status: "failed", Result: Result{Summary: "obsolete blocker"}})
	}
	it.Attempts = append(it.Attempts,
		Attempt{NodeID: "work", ID: "work-id", Status: "passed", Artifacts: []Artifact{{Path: "guide.md", SHA256: "old-artifact-hash"}}},
		Attempt{NodeID: "verify", ID: "verify-id", Status: "passed", Result: Result{Summary: "Examples compile."}},
		Attempt{NodeID: "review", ID: "review-id", Status: "passed", Result: Result{Summary: "Third-party integration untested."}},
		Attempt{NodeID: "retrospective", Status: "passed", Result: Result{Findings: []Finding{{Severity: "P1", Action: "Exercise the public wrapper."}}}},
		Attempt{NodeID: "improve", Status: "passed", Artifacts: []Artifact{{Path: "wrapper_test.go"}}, Result: Result{Summary: "Verification pending."}},
		Attempt{NodeID: "retest", Status: "passed", After: it.End, Result: Result{Summary: "Exit 0 · output SHA-256 receipt-digest"}},
		Attempt{NodeID: "recheck", Status: "passed", Result: Result{Summary: "Verified all examples."}},
		Attempt{NodeID: "handoff", ID: "report-id", Status: "passed", Result: Result{Summary: "Keep original usage covered.", Next: next}},
	)
	r := Run{Expected: it.End, Iterations: []Iteration{it}}
	handoff := ComposeHandoff(d, r)
	for _, value := range []string{
		next, d.Objective, d.Scope, it.NextRationale, compact(it.Start), compact(it.End), "Local commit new-revision",
		"work-id", "guide.md", "review-id", "Third-party integration untested.", "Exercise the public wrapper.",
		"wrapper_test.go", "receipt-digest", "Verified all examples.", "Rejected", "report-id", "Keep original usage covered.",
	} {
		if strings.Count(handoff, value) != 1 {
			t.Errorf("lost or repeated %q", excerpt(value, 50))
		}
	}
	for _, value := range []string{"obsolete blocker", "old-artifact-hash", "Verification pending.", "proposed replacement"} {
		if strings.Contains(handoff, value) {
			t.Errorf("continuation replayed %q", value)
		}
	}
	if len(handoff) > 64<<10 || !utf8.ValidString(handoff) {
		t.Fatal("invalid handoff")
	}
	for _, stage := range d.Nodes {
		if stage.Kind != "commit" && stage.Kind != "next" && stage.Kind != "handoff" {
			continue
		}
		body := Render(d, stage, r)
		if !strings.Contains(body, "review-id") || !strings.Contains(body, "receipt-digest") ||
			strings.Contains(body, "obsolete blocker") || strings.Contains(body, "old-artifact-hash") {
			t.Errorf("%s received stale or incomplete evidence", stage.ID)
		}
	}
	r.Iterations[0].Handoff = handoff
	r.Iterations = append(r.Iterations, Iteration{Number: 2, Objective: it.NextObjective, Rationale: it.NextRationale})
	if !strings.Contains(Render(d, d.Nodes[1], r), handoff) {
		t.Fatal("cycle writer missed the exact accepted handoff")
	}
	r.Iterations[0].Handoff = "Use this owner-edited handoff."
	writer := Render(d, d.Nodes[1], r)
	if !strings.Contains(writer, r.Iterations[0].Handoff) || strings.Contains(writer, next) || !strings.Contains(writer, "Rejected") {
		t.Fatal("reconstructed an owner-edited handoff")
	}
}

func TestCycleRetrospectiveReassessesRecentLessons(t *testing.T) {
	d := CycleTemplate()
	r := Run{Iterations: []Iteration{
		{Number: 1, Handoff: "obsolete-history"},
		{Number: 2, Handoff: "legacy-lesson"},
		{Number: 3, Handoff: "long-request", Reworks: 1,
			Proposal: &Proposal{NodeID: "select", Prompt: "old-prompt", Reason: "redundant checks"}, Decision: "Rejected",
			Attempts: []Attempt{
				{NodeID: "work", Kind: "rework", Status: "passed"},
				{NodeID: "work", Kind: "rework", Status: "passed"},
				{NodeID: "retrospective", ID: "review-id", Status: "passed", Result: Result{Findings: []Finding{{Severity: "P1", Action: "Test transitions."}}}},
				{NodeID: "improve", Status: "passed", Artifacts: []Artifact{{Path: "transition_test.go"}}},
				{NodeID: "handoff", ID: "lesson-id", Status: "passed", Result: Result{Summary: "Protect reversal on arrival.", Next: "long-request"}},
			}},
		{Number: 4},
	}}
	prompt := Render(d, templateNode("retrospective"), r)
	for _, s := range []string{
		"legacy-lesson", "2 reworks", "review-id", "Test transitions.", "transition_test.go", "lesson-id",
		"Protect reversal on arrival.", "Rejected", "redundant checks", "superseded or conflicting", "recurring problem",
	} {
		if !strings.Contains(prompt, s) {
			t.Errorf("missing %q", s)
		}
	}
	for _, s := range []string{"obsolete-history", "long-request", "old-prompt"} {
		if strings.Contains(prompt, s) {
			t.Errorf("replayed %q", s)
		}
	}
	for _, id := range []string{"verify", "review", "improve"} {
		if strings.Contains(Render(d, templateNode(id), r), "Protect reversal on arrival.") {
			t.Errorf("%s received prior conclusions", id)
		}
	}
}

func TestReworkIncludesCompleteActiveFindingsAcrossRetry(t *testing.T) {
	d := CycleTemplate()
	for _, pair := range [][2]string{{"work", "review"}, {"improve", "recheck"}} {
		writer, check := pair[0], pair[1]
		findings := []Finding{
			{Evidence: strings.Repeat("a", 2048), Action: strings.Repeat("b", 2048)},
			{Severity: "high", Evidence: "Reproducible failure.", Action: "Restore the ignored boundary."},
		}
		it := Iteration{Attempts: []Attempt{
			{NodeID: check, Status: "failed", Result: Result{Summary: "stale error"}},
			{NodeID: writer, Status: "passed"},
			{NodeID: check, ID: "active-review", Status: "failed", Result: Result{Summary: "Current failure.", Findings: findings}},
		}}
		for _, kind := range []string{"rework", "retry", "resumed"} {
			out := Render(d, templateNode(writer), Run{NextKind: kind, Iterations: []Iteration{it}})
			for _, s := range []string{"active-review", "Current failure.", compact(findings)} {
				if strings.Count(out, s) != 1 {
					t.Errorf("%s %s lost or repeated active failure %q", writer, kind, excerpt(s, 40))
				}
			}
			if strings.Contains(out, "stale error") {
				t.Errorf("%s %s repeated an old failure", writer, kind)
			}
			it.Attempts = append(it.Attempts, Attempt{NodeID: writer, Status: "interrupted"})
		}
	}
}

func TestReworkUsesFailedCommandEvidenceWithoutArguments(t *testing.T) {
	d := cycleChecks(CycleTemplate(), []string{"private-binary", "private-argument"}, "Check the public contract.")
	it := Iteration{Attempts: []Attempt{
		{NodeID: "work", Status: "passed"},
		{NodeID: "test", ID: "check-id", Status: "failed", Before: Baseline{Digest: "measured-before"},
			After: Baseline{Digest: "measured-after"}, Error: "Exit 1 · output SHA-256 check-digest"},
	}}
	got := Render(d, d.Nodes[1], Run{Iterations: []Iteration{it}, NextKind: "rework"})
	for _, s := range []string{"check-id", "check-digest", "measured-before", "measured-after", "Check the public contract."} {
		if strings.Count(got, s) != 1 {
			t.Errorf("lost or repeated %q", s)
		}
	}
	if strings.Contains(got, "private-") {
		t.Fatal("exposed the host command")
	}
}

func TestRepeatedRepairsKeepBoundedRegressionTargets(t *testing.T) {
	d := CycleTemplate()
	it := Iteration{Number: 1, Reworks: 3}
	for _, name := range []string{"oldest", "a", "b", "c", "d", "e", "latest output", "latest output"} {
		it.Attempts = append(it.Attempts, Attempt{NodeID: "review", Status: "failed", Result: Result{
			Outcome: "fail", Findings: []Finding{{Output: name, Action: "superseded advice"}},
		}})
	}
	it.Attempts = append(it.Attempts,
		Attempt{NodeID: "work", Status: "passed"},
		Attempt{NodeID: "review", Status: "failed", Result: Result{
			Outcome: "fail", Findings: []Finding{{Output: "current output", Action: "Fix the active error."}},
		}})
	r := Run{Iterations: []Iteration{it}, NextKind: "rework"}
	got := Render(d, templateNode("work"), r)
	if !strings.Contains(got, "shared invariant") || strings.Count(got, "latest output") != 1 ||
		!strings.Contains(got, "Fix the active error.") || strings.Contains(got, "oldest") || strings.Contains(got, "superseded advice") {
		t.Fatal("repair omitted regression targets or replayed outdated instructions")
	}
	if !strings.Contains(Render(d, templateNode("retrospective"), r), "Affected outputs across failed checks") {
		t.Fatal("retrospective lost the cross-attempt pattern")
	}
	for _, id := range []string{"review", "verify"} {
		if strings.Contains(Render(d, templateNode(id), r), "latest output") {
			t.Fatal("disclosed past findings to an independent check")
		}
	}
}
