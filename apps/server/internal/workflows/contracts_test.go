package workflows

import (
	"strings"
	"testing"
)

func TestResultCompleteness(t *testing.T) {
	n := templateNode("work")
	good := compact(Result{Outcome: "pass", Summary: "Changed tests."})
	if _, err := ParseResult(n, []byte(good)); err != nil {
		t.Fatal(err)
	}
	for _, malformed := range []string{
		"", "{}", "null", "[]", good + good,
		strings.Replace(good, `"findings":[]`, `"findings":null`, 1),
		strings.Replace(good, `"proposal":null`, `"proposal":{}`, 1),
		strings.Replace(good, `"proposal":null`, `"proposal":null,"command":"launch"`, 1),
		strings.Replace(good, `"summary":`, `"summary":"extra","summary":`, 1),
		strings.Replace(good, `"next":"",`, "", 1),
		strings.Replace(good, "pass", "unknown", 1),
		strings.Replace(good, "Changed tests.", "Bearer abcdefghijklmnop", 1),
		strings.Replace(good, "Changed tests.", strings.Repeat("abc", 50000), 1),
	} {
		if _, err := ParseResult(n, []byte(malformed)); err == nil {
			t.Errorf("accepted invalid receipt %q", excerpt(malformed, 128))
		}
	}
}

func TestRoleSpecificResults(t *testing.T) {
	finding := Finding{Severity: "high", Evidence: "Bad result on zero", Uncertainty: "none", Output: "formatter", Action: "Handle zero"}
	engineering := finding
	engineering.Severity = "P1"
	proposal := &Proposal{NodeID: "select", Prompt: "Consider zero-value contracts.", Reason: "Frequent edge case", Evidence: "Attempt 5"}
	for _, tc := range []struct {
		name, kind string
		r          Result
		want       bool
	}{
		{"empty selection", "select", Result{Outcome: "pass", Summary: "Ready"}, false},
		{"selection", "select", Result{Outcome: "pass", Summary: "Ready", Objective: "Test zero", Rationale: "Uncovered"}, true},
		{"nothing left", "select", Result{Outcome: "stop", Summary: "Nothing remains."}, true},
		{"bypass validation", "work", Result{Outcome: "stop", Summary: "Done."}, false},
		{"owner input", "work", Result{Outcome: "input", Summary: "Choose a supported format."}, true},
		{"outside output", "work", Result{Outcome: "pass", Summary: "Done.", Artifacts: []string{"../file"}}, false},
		{"failed review", "review", Result{Outcome: "fail", Summary: "Regression.", Findings: []Finding{finding}}, true},
		{"inconsistent verdict", "review", Result{Outcome: "pass", Summary: "Regression.", Findings: []Finding{finding}}, false},
		{"absent evidence", "verify", Result{Outcome: "fail", Summary: "Something wrong."}, false},
		{"wrong priority", "retrospective", Result{Outcome: "pass", Summary: "Risk.", Findings: []Finding{finding}}, false},
		{"retrospective", "retrospective", Result{Outcome: "pass", Summary: "New reusable check.", Findings: []Finding{engineering}, Proposal: proposal}, true},
		{"no improvements", "retrospective", Result{Outcome: "pass", Summary: "No useful change."}, true},
		{"premature proposal", "review", Result{Outcome: "pass", Summary: "Risk.", Proposal: proposal}, false},
		{"missing next", "handoff", Result{Outcome: "pass", Summary: "Done."}, false},
		{"handoff", "handoff", Result{Outcome: "pass", Summary: "Done.", Next: "Check negatives."}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := ParseResult(templateNode(tc.kind), []byte(compact(tc.r)))
			if (err == nil) != tc.want {
				t.Fatalf("unexpected result validity: %v", err)
			}
		})
	}
}
