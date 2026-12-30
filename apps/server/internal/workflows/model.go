// Package workflows owns versioned host workflows and their durable execution.
package workflows

import (
	"slices"
	"strings"
	"time"
)

type Definition struct {
	Cycle           bool   `json:"cycle,omitzero"`
	LocalCommit     bool   `json:"localCommit,omitzero"`
	Model           string `json:"model,omitzero"`
	ReasoningEffort string `json:"reasoningEffort,omitzero"`

	Name        string   `json:"name"`
	Description string   `json:"description"`
	Objective   string   `json:"objective"`
	Scope       string   `json:"scope"`
	Tasks       []string `json:"tasks"`
	Nodes       []Node   `json:"nodes"`
	Limits      Limits   `json:"limits"`
	Engineering []string `json:"engineering"` // P0, P1, P2
	AutoImprove bool     `json:"autoImprove"`
}
type Limits struct {
	Iterations  int `json:"iterations"`
	Seconds     int `json:"seconds"`
	Failures    int `json:"failures"`
	Consecutive int `json:"consecutive"`
	Rework      int `json:"rework"`
}
type Node struct {
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	Kind     string   `json:"kind"`    // select, work, verify, review, retrospective, improve, commit, next, handoff, command
	Context  string   `json:"context"` // fresh, continue, independent, blind, verification
	From     string   `json:"from"`    // prior node ID to continue
	Prompt   string   `json:"prompt"`
	Inputs   []string `json:"inputs"`  // selected relative paths
	Outputs  []string `json:"outputs"` // required relative files
	Criteria string   `json:"criteria"`
	Command  []string `json:"command"` // argv on command nodes only
	Tools    []string `json:"tools"`
	Approval bool     `json:"approval"`
	Timeout  int      `json:"timeout"`
	Retries  int      `json:"retries"`
	ReworkTo string   `json:"reworkTo"`
}
type Finding struct {
	Severity    string `json:"severity"`
	Evidence    string `json:"evidence"`
	Uncertainty string `json:"uncertainty"`
	Action      string `json:"action"`
	Output      string `json:"output"`
	CaseID      string `json:"caseId,omitzero"`
}
type Result struct {
	Outcome   string    `json:"outcome"` // pass, fail, input, stop, defer (next topic only)
	Summary   string    `json:"summary"`
	Objective string    `json:"objective"`
	Rationale string    `json:"rationale"`
	Artifacts []string  `json:"artifacts"`
	Findings  []Finding `json:"findings"` // severity P0/P1/P2/Deferred for retrospective
	Next      string    `json:"next"`
	Proposal  *Proposal `json:"proposal"`
}
type Proposal struct {
	NodeID   string `json:"nodeId"`
	Prompt   string `json:"prompt"`
	Reason   string `json:"reason"`
	Evidence string `json:"evidence"`
}
type Workflow struct {
	ID         string     `json:"id"`
	ProjectID  string     `json:"projectId"`
	Enabled    bool       `json:"enabled"`
	Archived   bool       `json:"archived"`
	Version    int        `json:"version"`
	Definition Definition `json:"definition"`
	Latest     *Summary   `json:"latest,omitempty"`
}
type Version struct {
	Version    int        `json:"version"`
	Definition Definition `json:"definition"`
	Reason     string     `json:"reason"`
	CreatedAt  string     `json:"createdAt"`
}
type Summary struct {
	Activity   *Activity `json:"activity,omitzero"` // Read-only, never stored.
	ID         string    `json:"id"`
	WorkflowID string    `json:"workflowId"`
	Version    int       `json:"version"`
	Status     string    `json:"status"`
	Reason     string    `json:"reason"`
	Iteration  int       `json:"iteration"`
	Node       string    `json:"node"`
	StartedAt  string    `json:"startedAt"`
	UpdatedAt  string    `json:"updatedAt"`
}
type Baseline struct {
	Branch   string `json:"branch,omitzero"`
	Index    string `json:"index,omitzero"`
	Revision string `json:"revision"`
	Digest   string `json:"digest"`
}
type Artifact struct {
	Path   string `json:"path"`
	SHA256 string `json:"sha256"`
	Size   int64  `json:"size"`
}
type Attempt struct {
	ID        string     `json:"id"`
	NodeID    string     `json:"nodeId"`
	Kind      string     `json:"kind"`
	Status    string     `json:"status"`
	Thread    string     `json:"thread"`
	Prompt    string     `json:"prompt"`
	Before    Baseline   `json:"before"`
	After     Baseline   `json:"after"`
	Result    Result     `json:"result"`
	Artifacts []Artifact `json:"artifacts"`
	Error     string     `json:"error"`
	Tokens    int64      `json:"tokens"`
	StartedAt   string     `json:"startedAt"`
	EndedAt     string     `json:"endedAt"`
	Repair      string     `json:"repair,omitzero"`      // Decision on a completed negative check.
	CheckDigest string     `json:"checkDigest,omitzero"` // Normalized failure digest for command no-progress.
}
type Iteration struct {
	Commit        string    `json:"commit,omitzero"`
	NextObjective string    `json:"nextObjective,omitzero"`
	NextRationale string    `json:"nextRationale,omitzero"`
	Number        int       `json:"number"`
	Version       int       `json:"version"`
	Start         Baseline  `json:"start"`
	End           Baseline  `json:"end"`
	Objective     string    `json:"objective"`
	Rationale     string    `json:"rationale"`
	Attempts      []Attempt `json:"attempts"`
	Handoff       string    `json:"handoff"`
	Proposal      *Proposal `json:"proposal,omitempty"`
	Decision      string    `json:"decision"`
	Reworks       int       `json:"reworks"`
	Deferred      bool      `json:"deferred,omitzero"`
	AttemptCount  int       `json:"attemptCount,omitzero"` // Response-only metadata when compacted.
	HasHandoff    bool      `json:"hasHandoff,omitzero"`   // Response-only metadata when compacted.
	Compacted     bool      `json:"compacted,omitzero"`    // Response-only flag set by RunLatest.
}
type Run struct {
	Summary
	Budget      *RunBudget  `json:"budget,omitzero"`
	RepairsUsed int         `json:"repairsUsed,omitzero"`
	RepairOf    string      `json:"repairOf,omitzero"`
	CanRepair   bool        `json:"canRepair,omitzero"` // Derived for run details only.
	ProjectID   string      `json:"projectId"`
	Root        string      `json:"root"`
	Definition  Definition  `json:"definition"`
	Iterations  []Iteration `json:"iterations"`
	Index       int         `json:"index"`
	Input       string      `json:"input"`
	Stop        string      `json:"stop"`
	Failures    int         `json:"failures"`
	Consecutive int         `json:"consecutive"`
	History     []string    `json:"history"`
	Expected    Baseline    `json:"expected"`
	Retries     int         `json:"retries"`
	Approved    bool        `json:"approved"`
	AutoChecks  bool        `json:"autoChecks,omitzero"`
	NextKind    string      `json:"nextKind"`
}

// RunBudget belongs to one explicit cycle authorization. Iterations is the
// last allowed topic number, including earlier topics retained on renewal.
// Older grants without a budget keep their original per-iteration rules.
type RunBudget struct {
	Iterations int `json:"iterations"`
	Seconds    int `json:"seconds"`
	Repairs    int `json:"repairs"`
}

func (b RunBudget) valid() bool {
	return b.Iterations >= 1 && b.Iterations <= 100 && b.Seconds >= 1 && b.Seconds <= 2592000 &&
		b.Repairs >= 0 && b.Repairs <= 100
}

func sameBudget(a, b *RunBudget) bool {
	return a == b || a != nil && b != nil && *a == *b
}

func (r *Run) iterationLimit() int {
	if r.Budget != nil {
		return r.Budget.Iterations
	}
	return r.Definition.Limits.Iterations
}

func (r *Run) remaining() time.Duration {
	start, _ := time.Parse(time.RFC3339Nano, r.StartedAt)
	seconds := r.Definition.Limits.Seconds
	if r.Budget != nil {
		seconds = r.Budget.Seconds
	}
	return time.Until(start.Add(time.Duration(seconds) * time.Second))
}

// Use one observed pass through the last topic as a guard at the handoff.
// Exclude selection, waits, failures and repeated work. Recheck on resume,
// since a sealed handoff may have waited before the next dispatch.
func (r *Run) shortOnTime() bool {
	if r.Budget == nil {
		return false
	}
	var cost time.Duration
	seen := map[string]bool{}
	for _, a := range r.current().Attempts {
		if a.Status != "passed" || seen[a.NodeID] || a.NodeID == "select" {
			continue
		}
		start, err := time.Parse(time.RFC3339Nano, a.StartedAt)
		end, endErr := time.Parse(time.RFC3339Nano, a.EndedAt)
		if err == nil && endErr == nil && end.After(start) {
			cost += end.Sub(start)
			seen[a.NodeID] = true
		}
	}
	return r.remaining() < cost
}

func (r *Run) deferForTime() {
	r.current().Deferred = true
	r.transition("completed", "Next topic saved. Less time remains than one pass through the last iteration.")
}

// A completed quality rejection spends only the shared repair allowance.
// Reserve the repair and its destination in the same transaction. Its
// rechecks can run with no repairs left, subject to the original deadline.
func (r *Run) rejected(n Node, a *Attempt) {
	r.Consecutive = 0
	problem := a.Error
	if n.Kind == "command" {
		// Keep the output digest in Evidence. Lead with the unmet requirement.
		problem = n.Name + " failed."
		if n.Criteria != "" {
			problem += " " + n.Criteria
		}
	}
	if r.RepairsUsed >= r.Budget.Repairs {
		a.Repair = "exhausted"
		r.transition("failed", "Shared repair budget exhausted. "+problem)
		return
	}
	a.Repair = r.repairDecision(a)
	if a.Repair == "stalled" {
		r.transition("input", "No progress after changing approach. "+problem+" Give guidance for a different fix or cancel.")
		return
	}
	r.scheduleRework(n)
	if a.Repair == "change" {
		r.transition("running", "Two repairs made no progress. Change approach. "+problem)
	} else {
		r.transition("running", "Rework required. "+problem)
	}
}

// Compare independent observations at the same gate, without feeding old
// diagnoses back to reviewers. An intervening successful write or a pass
// at an earlier gate does not prove that this particular defect went away.
func (r *Run) repairDecision(latest *Attempt) string {
	attempts := r.current().Attempts
	for _, a := range slices.Backward(attempts[:len(attempts)-1]) {
		if a.NodeID != latest.NodeID {
			continue
		}
		if a.Status == "passed" {
			break
		}
		if a.Repair == "" {
			continue
		}
		if !sameFailure(a, *latest) {
			break
		}
		switch a.Repair {
		case "change":
			return "stalled"
		case "repeat":
			return "change"
		default:
			return "repeat"
		}
	}
	return "repair"
}

func sameFailure(before, after Attempt) bool {
	if before.After.Digest == after.After.Digest {
		return true
	}
	if len(before.Result.Findings) == 0 {
		// Native checks prefer a normalized exit+output digest when present so
		// volatile timings do not defeat stall detection.
		if before.CheckDigest != "" && after.CheckDigest != "" {
			return before.CheckDigest == after.CheckDigest
		}
		return before.Error == after.Error
	}
	// Closing even one case is progress. Wording and order may vary.
	for _, old := range before.Result.Findings {
		if !slices.ContainsFunc(after.Result.Findings, func(f Finding) bool {
			return strings.EqualFold(f.CaseID, old.CaseID)
		}) {
			return false
		}
	}
	return true
}
