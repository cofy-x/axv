package workflows

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json/v2"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/storage"
	"github.com/cofy-x/axv/apps/server/internal/workflows/internal/localgit"
)

// The grant applies only to the fixed cycle's validated command pair.
// Keep the workflow definition and every other approval boundary intact.
func (r *Run) needsApproval(n Node) bool {
	return n.Approval && !r.Approved && !(r.AutoChecks && r.Definition.Cycle && n.Kind == "command")
}

func (s *Service) step(ctx context.Context, id string) bool {
	r, err := s.Run(id)
	if err != nil || r.Status != "running" && r.Status != "cancelling" {
		return false
	}
	if r.active() || r.Status == "cancelling" {
		// A previous worker exited without committing completion. Never replay.
		_, _ = s.update(id, func(_ *sql.Tx, v *Run) error {
			if r.UpdatedAt != v.UpdatedAt {
				return stale
			}
			v.interrupt()
			return nil
		})
		return false
	}
	p, err := s.project(ctx, r.ProjectID)
	var observed Baseline
	if err == nil {
		observed, err = baseline(ctx, p)
	}
	var gate, reason string
	switch {
	case ctx.Err() != nil:
		return false
	case r.remaining() <= 0:
		gate, reason = "failed", "Run elapsed time limit reached."
	case err != nil:
		gate, reason = "recovery", err.Error()
	case r.Root != p.RootPath || observed != r.Expected:
		gate, reason = "recovery", "Project files or revision changed outside the workflow. Inspect the differences."
	case s.interactive(ctx, p):
		gate, reason = "blocked", "End the overlapping interactive Codex session before retrying."
	case r.Index == len(r.Definition.Nodes):
		if err = verifyArtifacts(p, r.current()); err != nil {
			gate, reason = "recovery", err.Error()
		}
	}
	// Never hold the workflow writer transaction across filesystem reads.
	if gate == "" {
		index := r.Index
		if r.current().Handoff != "" {
			index = 0
			if r.Definition.Cycle {
				index = 1
				if r.Definition.LocalCommit {
					if err := localgit.Preflight(ctx, p.RootPath); err != nil {
						gate, reason = "recovery", err.Error()
					}
				}
			}
		}
		if index < len(r.Definition.Nodes) {
			n := r.Definition.Nodes[index]
			skipped := n.Kind == "improve" && len(engineeringFindings(r.Definition, *r.current())) == 0
			if n.Kind == "commit" {
				if err := verifyArtifacts(p, r.current()); err != nil {
					gate, reason = "recovery", err.Error()
				}
			}
			if !skipped && !r.needsApproval(n) {
				if _, err := evidence(p, n.Inputs); err != nil {
					gate, reason = "blocked", err.Error()
				}
			}
		}
	}
	var call Invocation
	r, err = s.update(id, func(tx *sql.Tx, v *Run) error {
		if r.UpdatedAt != v.UpdatedAt {
			return stale
		}
		if gate != "" {
			v.transition(gate, reason)
			return nil
		}
		if v.remaining() <= 0 {
			v.transition("failed", "Run elapsed time limit reached.")
			return nil
		}
		if v.current().Handoff != "" {
			if v.shortOnTime() {
				v.deferForTime()
				return nil
			}
			v.begin()
		}
		if v.Index == len(v.Definition.Nodes) {
			return v.seal(tx)
		}
		n := v.Definition.Nodes[v.Index]
		v.Node = n.Name
		if n.Kind == "improve" && len(engineeringFindings(v.Definition, *v.current())) == 0 {
			v.transition("running", "Skipped engineering changes without an eligible finding.")
			v.advance()
			return nil
		}
		if v.needsApproval(n) {
			v.transition("approval", "Approve "+n.Name+" before execution.")
			return nil
		}
		if err := executionTools(v.Definition, n); err != nil {
			v.transition("blocked", err.Error())
			return nil
		}
		var length int
		if err := tx.QueryRow("SELECT length(CAST(body AS BLOB)) FROM runs WHERE id=?", id).Scan(&length); err != nil {
			return err
		}
		if length >= 16<<20 {
			v.transition("failed", "Run evidence reached the 16 MiB safety limit.")
			return nil
		}
		call = v.invocation(n)
		if n.Context == "continue" && call.Resume == "" {
			call = Invocation{}
			v.transition("blocked", "The requested earlier thread cannot be verified.")
			return nil
		}
		a := Attempt{ID: call.ID, NodeID: n.ID, Kind: v.NextKind, Prompt: call.Prompt, Before: observed, Status: "reserved", StartedAt: stamp()}
		v.current().Attempts = append(v.current().Attempts, a)
		v.Approved = false
		v.Reason = "Reserved " + n.Name + "."
		return nil
	})
	if err != nil {
		return errors.Is(err, stale)
	}
	if call.ID == "" {
		return r.Status == "running"
	}
	return s.invoke(ctx, p, r, call)
}

func (r *Run) invocation(n Node) Invocation {
	call := Invocation{ID: rand.Text(), Root: r.Root, Prompt: Render(r.Definition, n, *r), Schema: resultContract(n, r.Budget != nil).schema(), Write: n.Kind == "work" || n.Kind == "improve", Blind: n.Context == "blind", Command: n.Command, Materials: n.Inputs}
	if n.Kind != "command" {
		call.Model, call.ReasoningEffort = r.Definition.Model, r.Definition.ReasoningEffort
	}
	call.Retain = slices.ContainsFunc(r.Definition.Nodes, func(next Node) bool { return next.From == n.ID })
	if n.Context == "continue" {
		for _, a := range slices.Backward(r.current().Attempts) {
			if a.Status == "passed" && a.NodeID == n.From {
				call.Resume = a.Thread
				break
			}
		}
	}
	return call
}

func (r *Run) seenThread(id string) bool {
	for _, it := range r.Iterations {
		for _, a := range it.Attempts {
			if a.Thread == id {
				return true
			}
		}
	}
	return false
}

func (s *Service) invoke(ctx context.Context, p storage.ProjectRef, r Run, call Invocation) bool {
	n := r.Definition.Nodes[r.Index]
	call.Started = func(thread string) error {
		_, err := s.update(r.ID, func(_ *sql.Tx, v *Run) error {
			if v.Status != "running" || !v.active() || v.last().ID != call.ID {
				return stale
			}
			v.last().Thread = thread
			v.last().Status = "running"
			v.Reason = "Executing " + n.Name + "."
			return nil
		})
		return err
	}
	limited, cancel := context.WithTimeout(ctx, min(time.Duration(n.Timeout)*time.Second, r.remaining()))
	defer cancel()
	receipt, err := s.executeAttempt(limited, r.ID, call)
	expired := limited.Err()
	var result Result
	var artifacts []Artifact
	if err == nil && expired != nil {
		err = expired
	}
	if err == nil {
		switch {
		case n.Kind == "command":
			result = Result{Outcome: "pass", Summary: fmt.Sprintf("Exit 0 · output SHA-256 %s", receipt.Output)}
		case receipt.Thread == "" || call.Resume != "" && receipt.Thread != call.Resume || call.Resume == "" && r.seenThread(receipt.Thread):
			err = Problem("Provider context identity could not be confirmed.")
		default:
			result, err = parseResult(n, receipt.Output, r.Budget != nil)
		}
	}
	if err == nil && (result.Outcome == "pass" || result.Outcome == "defer") {
		artifacts, err = evidence(p, slices.Concat(n.Outputs, result.Artifacts))
	}
	observed, check := baseline(ctx, p)
	if check == nil && (observed.Revision != r.Expected.Revision || observed.Branch != r.Expected.Branch || observed.Index != r.Expected.Index || (!call.Write && observed != r.Expected)) {
		check = Problem("Unexpected project or revision change during execution. Recheck the baseline.")
	}
	if errors.Is(err, ErrInterrupted) || call.Write && err != nil && observed != r.Expected {
		check = Problem("Inspect interrupted execution before retrying. " + err.Error())
	}
	if check == nil && s.interactive(ctx, p) {
		check = Problem("An overlapping interactive Codex session appeared. Inspect the project.")
	}
	var committed string
	if err == nil && check == nil && result.Outcome == "pass" && n.Kind == "commit" && r.Definition.LocalCommit {
		committed, observed, check = s.commit(limited, p, r, result.Summary)
	}
	if n.Kind == "command" && err != nil && receipt.Diagnostic != "" {
		s.recordCheckOutput(r.ID, call.ID, receipt.Diagnostic)
	}
	next, commitErr := s.update(r.ID, func(_ *sql.Tx, v *Run) error {
		a := v.last()
		if !v.active() || a.ID != call.ID {
			return stale
		}
		a.EndedAt = stamp()
		a.Tokens = receipt.Tokens
		a.After = observed
		a.Result = result
		a.Artifacts = artifacts
		a.CheckDigest = receipt.CheckDigest
		if committed != "" {
			v.current().Commit = committed
		}
		if receipt.Thread != "" {
			a.Thread = receipt.Thread
		}
		switch {
		case v.Status == "cancelling":
			a.Status = "interrupted"
			v.transition("cancelled", "Owned execution ended after cancellation.")
		case ctx.Err() != nil:
			v.interrupt()
		case check != nil:
			a.Status = "interrupted"
			a.Error = check.Error()
			v.transition("recovery", check.Error())
		case v.remaining() <= 0:
			a.Status = "failed"
			a.Error = "Run elapsed time limit reached."
			v.transition("failed", a.Error)
		default:
			v.Expected = observed
			v.finishAttempt(n, a, err)
			if v.Stop == "stop-node" && !v.terminal() {
				v.Stop = ""
				v.transition("stopped", "Stopped after the current node.")
			}
			if v.Stop == "pause" {
				v.Stop = ""
				if v.Status == "running" {
					v.transition("paused", "Paused after the current node.")
				}
			}
		}
		return nil
	})
	return commitErr == nil && next.Status == "running"
}

// Keep the attempt reserved across the Git transaction. A crash or changed
// baseline leaves recovery evidence instead of replaying the commit.
func (s *Service) commit(ctx context.Context, p storage.ProjectRef, r Run, subject string) (string, Baseline, error) {
	ctx, cancel := context.WithTimeout(ctx, min(30*time.Second, r.remaining()))
	defer cancel()
	verify := func() error {
		latest, err := s.Run(r.ID)
		if err != nil || latest.Status != "running" || !latest.active() || latest.last().ID != r.last().ID || s.interactive(ctx, p) {
			return Problem("Execution ownership changed before the local commit.")
		}
		b, err := baseline(ctx, p)
		if err != nil || b != r.Expected {
			return Problem("Restore the verified files before committing.")
		}
		return verifyArtifacts(p, r.current())
	}
	revision, err := localgit.Commit(ctx, p.RootPath, r.Expected.Revision, subject, verify)
	if err != nil {
		after, _ := baseline(ctx, p)
		return revision, after, Problem("Local commit stopped. " + err.Error())
	}
	after, err := baseline(ctx, p)
	if revision == r.Expected.Revision {
		revision = ""
	}
	if err != nil || after.Digest != r.Expected.Digest || after.Branch != r.Expected.Branch || revision != "" && after.Revision != revision || revision == "" && after != r.Expected {
		return revision, after, Problem("Inspect the branch and files after local commit.")
	}
	if err = localgit.Preflight(ctx, p.RootPath); err != nil {
		return revision, after, Problem("Inspect the local commit. " + err.Error())
	}
	return revision, after, nil
}

// Only a completed negative check is eligible for a new repair grant.
// Interrupted writes, timeout errors and missing evidence require inspection.
func (r *Run) canRepair() bool {
	d := r.Definition
	if r.Status != "failed" || !d.Cycle || r.Index >= len(d.Nodes) {
		return false
	}
	n, a, it := d.Nodes[r.Index], r.last(), r.current()
	if a == nil || a.NodeID != n.ID || a.Status != "failed" || n.ReworkTo == "" ||
		it.Handoff != "" || it.Commit != "" || it.Version != r.Version || a.Before != r.Expected || a.After != r.Expected {
		return false
	}
	if r.Budget != nil {
		if a.Repair != "exhausted" || r.RepairsUsed != r.Budget.Repairs {
			return false
		}
	} else if d.Limits.Rework == 0 || it.Reworks < d.Limits.Rework && r.Failures < d.Limits.Failures && r.Consecutive < d.Limits.Consecutive {
		return false
	}
	return (n.Kind == "verify" || n.Kind == "review") && a.Result.Outcome == "fail" ||
		n.Kind == "command" && strings.HasPrefix(a.Error, ErrCheckFailed.Error()+" (exit ")
}

func (r *Run) scheduleRework(n Node) {
	it := r.current()
	it.Reworks++
	if r.Budget != nil {
		r.RepairsUsed++
	}
	target := n.ReworkTo
	// If refinement was skipped, only the original implementation can
	// correct a final integrated check. Repeat every independent gate.
	if r.Definition.Cycle && target == "improve" && len(engineeringFindings(r.Definition, *it)) == 0 {
		target = "work"
	}
	r.Index = slices.IndexFunc(r.Definition.Nodes, func(v Node) bool { return v.ID == target })
	r.NextKind = "rework"
	r.Approved = false
	r.Retries = 0
	r.Node = r.Definition.Nodes[r.Index].Name
}

func (r *Run) finishAttempt(n Node, a *Attempt, err error) {
	result := a.Result
	it := r.current()
	switch {
	case err != nil || result.Outcome == "fail":
		a.Status = "failed"
		a.Error = result.Summary
		if err != nil {
			a.Error = err.Error()
		}
		negative := n.ReworkTo != "" && (errors.Is(err, ErrCheckFailed) || err == nil)
		if r.Budget != nil && negative {
			r.rejected(n, a)
			return
		}
		r.Failures++
		r.Consecutive++
		limits := r.Definition.Limits
		switch {
		case r.Failures >= limits.Failures || r.Consecutive >= limits.Consecutive:
			r.transition("failed", "Failure limit reached. "+a.Error)
		case negative:
			if it.Reworks >= limits.Rework {
				r.transition("failed", "Rework limit reached. "+a.Error)
				return
			}
			r.scheduleRework(n)
			r.transition("running", "Rework required. "+a.Error)
		case r.Retries < n.Retries:
			r.NextKind = "retry"
			r.Retries++
			r.transition("running", "Retrying. "+a.Error)
		default:
			r.transition("blocked", "Automatic retries exhausted. "+a.Error)
		}
	case result.Outcome == "input":
		a.Status = "input"
		r.transition("input", result.Summary)
	case result.Outcome == "stop" && n.Kind == "next":
		a.Status = "stopped"
		it.NextRationale = result.Summary
		r.Index = len(r.Definition.Nodes)
		r.Node = "Check handoff"
		r.Reason = result.Summary
	case result.Outcome == "stop":
		a.Status = "stopped"
		r.transition("stopped", result.Summary)
	default:
		a.Status = "passed"
		r.Consecutive = 0
		if n.Kind == "select" {
			if len(r.Definition.Tasks) == 0 {
				it.Objective = result.Objective
			}
			it.Rationale = result.Rationale
		}
		if n.Kind == "next" {
			it.Deferred = result.Outcome == "defer" && it.Number < r.iterationLimit() && (len(r.Definition.Tasks) == 0 || it.Number < len(r.Definition.Tasks))
			it.NextObjective, it.NextRationale = result.Objective, result.Rationale
			if it.Number < len(r.Definition.Tasks) {
				it.NextObjective = r.Definition.Tasks[it.Number]
			}
		}
		if n.Kind == "retrospective" {
			it.Proposal = result.Proposal
		}
		r.advance()
	}
}
func (r *Run) advance() {
	r.Index++
	r.NextKind = "new"
	r.Retries = 0
	r.Approved = false
	r.Node = "Check handoff"
	if r.Index < len(r.Definition.Nodes) {
		r.Node = r.Definition.Nodes[r.Index].Name
	}
	r.Reason = "Next: " + r.Node
}

// Seal only from measured state. A committed handoff is the cursor for
// beginning a fresh iteration, even if the service exits immediately.
func (r *Run) seal(tx *sql.Tx) error {
	it := r.current()
	it.End = r.Expected
	if it.Proposal != nil && r.Definition.AutoImprove {
		if err := applyProposal(tx, r, it, true); err != nil {
			var invalid Problem
			if !errors.As(err, &invalid) {
				return err
			}
		}
	}
	it.Handoff = ComposeHandoff(r.Definition, *r)
	if it.Handoff == "" {
		return damaged
	}
	r.Node = ""
	switch {
	case r.Definition.Cycle && it.NextObjective == "":
		r.transition("completed", it.NextRationale)
	case r.Iteration >= r.iterationLimit():
		r.transition("completed", "Authorized iterations completed.")
	case len(r.Definition.Tasks) > 0 && len(r.Definition.Tasks) <= r.Iteration:
		r.transition("completed", "Authorized task list completed.")
	case it.Deferred:
		r.transition("completed", "The agent saved the next topic for a later run.")
	case r.shortOnTime():
		r.deferForTime()
	case r.Stop == "stop-iteration":
		r.Stop = ""
		r.transition("paused", "Stopped at the iteration boundary. Review the handoff before resuming.")
	default:
		r.transition("running", "Iteration verified. Continuing from the accepted handoff.")
	}
	return nil
}

type DesignRequest struct {
	Cycle           bool        `json:"cycle"`
	Model           *string     `json:"model,omitzero"`
	ReasoningEffort *string     `json:"reasoningEffort,omitzero"`
	ProjectID       string      `json:"projectId"`
	Goal            string      `json:"goal"`
	Definition      *Definition `json:"definition"`
	NodeID          string      `json:"nodeId"`
	Feedback        string      `json:"feedback"`
}

func (s *Service) Design(ctx context.Context, in DesignRequest) (Definition, error) {
	p, err := s.project(ctx, in.ProjectID)
	if err != nil {
		return Definition{}, err
	}
	select {
	case s.designers <- struct{}{}:
		defer func() { <-s.designers }()
	default:
		return Definition{}, Problem("Two designs are already in progress. Try again later.")
	}
	limited, cancel := context.WithTimeout(ctx, 180*time.Second)
	defer cancel()
	stop := context.AfterFunc(s.ctx, cancel)
	defer stop()
	var evidence string
	items, err := collect[Summary](s.db, `SELECT r.summary FROM runs r JOIN workflows w ON w.id=r.workflow WHERE w.project=? ORDER BY r.rowid DESC LIMIT 4`, p.ID)
	if err != nil {
		return Definition{}, err
	}
	for _, summary := range items {
		r, err := s.Run(summary.ID)
		if err != nil {
			return Definition{}, err
		}
		for _, a := range slices.Backward(r.current().Attempts) {
			if in.NodeID != "" && a.NodeID != in.NodeID {
				continue
			}
			text, _ := json.Marshal([]string{a.ID, a.NodeID, a.Status, a.Error, a.Result.Summary})
			if len(evidence)+len(text) < 8192 {
				evidence += string(text) + "\n"
			}
		}
	}
	d, err := Design(limited, s.executor, p.RootPath, in, evidence)
	if err != nil {
		return d, Problem(err.Error())
	}
	return d, nil
}
func (s *Service) Preview(ctx context.Context, in DesignRequest) (string, error) {
	if in.Definition == nil {
		return "", Problem("Supply the definition first.")
	}
	d := *in.Definition
	if err := Validate(d); err != nil {
		return "", Problem(err.Error())
	}
	p, err := s.project(ctx, in.ProjectID)
	if err != nil {
		return "", err
	}
	b, err := baseline(ctx, p)
	if err != nil {
		return "", err
	}
	r := Run{ProjectID: p.ID, Root: p.RootPath, Definition: d, Expected: b}
	r.begin()
	for i, node := range d.Nodes {
		if node.ID == in.NodeID {
			r.Index = i
			return Render(d, node, r), nil
		}
	}
	return "", Problem("Select a node to preview.")
}
