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
	"sync"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/platform/sqlitemigrate"
	"github.com/cofy-x/axv/apps/server/internal/storage"
	"github.com/cofy-x/axv/apps/server/internal/workflows/internal/localgit"
)

type Service struct {
	db        *sql.DB
	id, dir   string
	lock      *os.File
	projects  *storage.Store
	executor  Executor
	ctx       context.Context
	cancel    context.CancelFunc
	wg        sync.WaitGroup
	wake      chan struct{}
	mu        sync.Mutex
	workers   map[string]context.CancelFunc
	live      liveAttempts
	designers chan struct{}
}

func capabilities() []string {
	caps := []string{"Host projects only", "Local workspace edits", "No Git publication", "Owner-approved host commands", "Token totals when reported · cost unavailable"}
	if _, err := exec.LookPath("codex"); err != nil {
		return append(caps, "Codex CLI unavailable")
	}
	return append(caps, "Codex CLI installed · sign-in and sandbox required")
}
func toolsAvailable(n Node) error {
	if len(n.Command) > 0 {
		executable := n.Command[0]
		if strings.Contains(executable, "/") && !filepath.IsAbs(executable) {
			return Problem("Use an absolute path or an installed executable.")
		}
		if _, err := exec.LookPath(executable); err != nil {
			return Problem("Trusted executable unavailable. Use an absolute path or an installed executable.")
		}
	}
	for _, name := range n.Tools {
		if _, err := exec.LookPath(name); err != nil {
			return Problem("Required host executable unavailable: " + name)
		}
	}
	return nil
}

// Recheck downstream prerequisites before writing, including on owner
// retries after a blocked start. A missing check must not strand new edits.
func executionTools(d Definition, n Node) error {
	if n.Kind == "work" || n.Kind == "improve" {
		for _, stage := range d.Nodes {
			if err := toolsAvailable(stage); err != nil {
				return err
			}
		}
		return nil
	}
	return toolsAvailable(n)
}

type ProjectStatus struct {
	CanCommit bool   `json:"canCommit"`
	Reason    string `json:"reason"`
}

func (s *Service) ProjectStatus(ctx context.Context, id string) (ProjectStatus, error) {
	p, err := s.project(ctx, id)
	if err != nil {
		return ProjectStatus{}, err
	}
	if err := localgit.Preflight(ctx, p.RootPath); err != nil {
		return ProjectStatus{Reason: err.Error()}, nil
	}
	return ProjectStatus{CanCommit: true}, nil
}

type StartRequest struct {
	Budget     *RunBudget `json:"budget,omitzero"`
	RepairOf   string     `json:"repairOf,omitzero"`
	ID         string     `json:"id"`
	Version    int        `json:"version"`
	RequestID  string     `json:"requestId"`
	Authorize  bool       `json:"authorize"`
	AutoChecks bool       `json:"autoChecks,omitzero"`
}

func (s *Service) Start(ctx context.Context, in StartRequest) (Run, error) {
	var r Run
	if !in.Authorize || !singleLine(in.RequestID, 128) || in.Version < 1 {
		return r, Problem("Review and authorize a specific workflow version with a unique request ID.")
	}
	existing := func(db reader) error {
		var id, wid string
		var v int
		if err := db.QueryRow("SELECT id,workflow,authorized_version FROM runs WHERE request=?", in.RequestID).Scan(&id, &wid, &v); err != nil {
			return err
		}
		if wid != in.ID || v != in.Version {
			return stale
		}
		var err error
		r, err = loadRun(db, id)
		if err == nil && (r.AutoChecks != in.AutoChecks || r.RepairOf != in.RepairOf || !sameBudget(r.Budget, in.Budget)) {
			return stale
		}
		return err
	}
	if err := existing(s.db); !errors.Is(err, sql.ErrNoRows) {
		return r, err
	}
	w, err := flow(s.db, in.ID)
	if err != nil {
		return r, err
	}
	if w.Version != in.Version || !w.Enabled || w.Archived {
		return r, stale
	}
	if in.Budget != nil && (!w.Definition.Cycle || !in.Budget.valid()) {
		return r, Problem("For a project cycle choose 1–100 iterations, 1–2592000 seconds and 0–100 shared repairs.")
	}
	if in.AutoChecks && (!w.Definition.Cycle || !slices.ContainsFunc(w.Definition.Nodes, func(n Node) bool {
		return n.Kind == "command" && n.Approval
	})) {
		return r, Problem("Automatic checks require a project cycle with a trusted check that requires approval.")
	}
	p, err := s.project(ctx, w.ProjectID)
	if err != nil {
		return r, err
	}
	b, err := baseline(ctx, p)
	if err != nil {
		return r, err
	}
	var prior Run
	preflight := localgit.Preflight
	if in.RepairOf != "" {
		prior, err = loadRun(s.db, in.RepairOf)
		if err != nil {
			return r, err
		}
		if prior.WorkflowID != w.ID || prior.ProjectID != p.ID || prior.Root != p.RootPath ||
			prior.Version != w.Version || !prior.canRepair() {
			return r, Problem("Choose the unchanged cycle version with a failed check that exhausted its repair budget.")
		}
		if prior.Budget != nil && in.Budget == nil || in.Budget != nil && (in.Budget.Repairs == 0 ||
			in.Budget.Iterations < prior.Iteration || in.Budget.Iterations > prior.iterationLimit()) {
			return r, Problem("Authorize at least one repair within the remaining iterations of the failed run.")
		}
		if prior.Expected != b {
			return r, Problem("The project changed since the failed check. Restore the recorded files, revision and index before continuing.")
		}
		if err = verifyArtifacts(p, prior.current()); err != nil {
			return r, err
		}
		preflight = localgit.PreflightRepair
	}
	if w.Definition.LocalCommit {
		if err = preflight(ctx, p.RootPath); err != nil {
			return r, Problem(err.Error())
		}
	}
	err = sqlitemigrate.WithTransaction(ctx, s.db, func(tx *sql.Tx) error {
		if err := existing(tx); !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		current, err := flow(tx, in.ID)
		if err != nil {
			return err
		}
		if current.Version != w.Version {
			return stale
		}
		var busy bool
		if err = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM runs WHERE owner=?)", p.RootIdentity).Scan(&busy); err != nil {
			return err
		}
		if busy {
			return occupied
		}
		// Distinct registrations can overlap without sharing an inode.
		roots, err := tx.Query("SELECT json_extract(body,'$.root') FROM runs WHERE owner IS NOT NULL")
		if err != nil {
			return err
		}
		for roots.Next() {
			var path string
			if err = roots.Scan(&path); err != nil {
				roots.Close()
				return err
			}
			if containsPath(path, p.RootPath) || containsPath(p.RootPath, path) {
				roots.Close()
				return occupied
			}
		}
		if err = roots.Close(); err != nil {
			return err
		}
		if err = roots.Err(); err != nil {
			return err
		}
		r = Run{Summary: Summary{ID: rand.Text(), WorkflowID: w.ID, Version: w.Version, StartedAt: stamp()}, ProjectID: w.ProjectID, Root: p.RootPath, Definition: w.Definition, Expected: b, AutoChecks: in.AutoChecks, Budget: in.Budget}
		reason := "Authorized this version and its execution limits."
		if in.RepairOf == "" {
			r.begin()
		} else {
			// Recheck lineage under the writer lock. Concurrent start retries
			// can return the same grant but cannot branch a repair twice.
			var latest string
			if err := tx.QueryRow("SELECT id FROM runs WHERE workflow=? ORDER BY rowid DESC LIMIT 1", w.ID).Scan(&latest); err != nil {
				return err
			}
			if latest != in.RepairOf {
				return stale
			}
			previous, err := loadRun(tx, latest)
			if err != nil {
				return err
			}
			if previous.UpdatedAt != prior.UpdatedAt {
				return stale
			}
			// Keep prior evidence and topic numbers, never the old grant,
			// failure counters, stop requests or in-flight state.
			r.RepairOf = prior.ID
			r.Iteration, r.Iterations = prior.Iteration, prior.Iterations
			r.current().Reworks = 0
			r.scheduleRework(prior.Definition.Nodes[prior.Index])
			reason = "Authorized repair of run " + prior.ID + " with a new time and failure budget. Prior attempts retained."
		}
		if r.AutoChecks {
			reason += " Approved the trusted check for every iteration and retry of this run."
		}
		r.transition("running", reason)
		for _, node := range w.Definition.Nodes {
			if err := toolsAvailable(node); err != nil {
				r.transition("blocked", err.Error())
				break
			}
		}
		if _, err = tx.Exec("INSERT INTO runs VALUES(?,?,?,?,?,'{}','{}',x'')", r.ID, w.ID, w.Version, in.RequestID, p.RootIdentity); err != nil {
			return err
		}
		return persist(tx, &r, r.Status)
	})
	if err == nil {
		s.notifyRun(r.ID)
		s.signal()
	}
	return r, err
}

func (r *Run) begin() {
	r.Iteration++
	i := Iteration{Number: r.Iteration, Version: r.Version, Start: r.Expected, Objective: r.Definition.Objective}
	if len(r.Definition.Tasks) >= r.Iteration {
		i.Objective = r.Definition.Tasks[r.Iteration-1]
		i.Rationale = "Selected from the authorized task list."
	}
	r.Index = 0
	if r.Definition.Cycle && len(r.Iterations) > 0 {
		prior := r.current()
		i.Objective, i.Rationale = prior.NextObjective, prior.NextRationale
		r.Index = 1
	}
	r.Iterations = append(r.Iterations, i)
	r.Node = r.Definition.Nodes[r.Index].Name
	r.Approved = false
	r.Retries = 0
	r.NextKind = "new"
}
func (r *Run) active() bool {
	a := r.last()
	return a != nil && (a.Status == "reserved" || a.Status == "running")
}

func (s *Service) signal() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}
func (s *Service) owners() ([]Summary, error) {
	return collect[Summary](s.db, "SELECT summary FROM runs WHERE owner IS NOT NULL ORDER BY rowid")
}

// A committed cursor without an in-flight attempt is safe to dispatch.
// Reservation alone cannot prove that a provider never saw the prompt.
func (s *Service) reconcile() error {
	runs, err := s.owners()
	if err != nil {
		return err
	}
	for _, summary := range runs {
		r, err := s.Run(summary.ID)
		if err != nil || r.Summary != summary {
			return damaged
		}
		if r.active() || r.Status == "cancelling" {
			if _, err = s.update(r.ID, func(_ *sql.Tx, v *Run) error {
				v.interrupt()
				return nil
			}); err != nil {
				return err
			}
		}
	}
	return nil
}

func (r *Run) interrupt() {
	if r.active() {
		a := r.last()
		a.Status = "interrupted"
		a.EndedAt = stamp()
		a.Error = "Completion could not be confirmed."
	}
	r.transition("recovery", "Execution was interrupted. Inspect project changes and the attempt before authorizing a new invocation.")
}

func (s *Service) schedule() {
	ticker := time.NewTicker(3 * time.Second)
	defer ticker.Stop()
	s.signal()
	for {
		select {
		case <-s.ctx.Done():
			return
		case <-ticker.C:
		case <-s.wake:
		}
		runs, err := s.owners()
		if err != nil {
			continue
		}
		for _, r := range runs {
			if r.Status != "running" && r.Status != "cancelling" {
				continue
			}
			s.mu.Lock()
			if _, ok := s.workers[r.ID]; !ok && len(s.workers) < 4 && s.ctx.Err() == nil {
				ctx, cancel := context.WithCancel(s.ctx)
				s.workers[r.ID] = cancel
				s.wg.Go(func() {
					defer func() {
						cancel()
						s.mu.Lock()
						delete(s.workers, r.ID)
						s.mu.Unlock()
					}()
					// A single worker advances this run until it yields ownership or waits.
					for ctx.Err() == nil {
						if !s.step(ctx, r.ID) {
							break
						}
					}
				})
			}
			s.mu.Unlock()
		}
	}
}

type Control struct {
	Iteration int    `json:"iteration"`
	Action    string `json:"action"`
	Input     string `json:"input"`
	UpdatedAt string `json:"updatedAt"`
}

func (s *Service) Control(ctx context.Context, id string, in Control) (Run, error) {
	if !validText(in.Input, 64<<10, false) {
		return Run{}, Problem("Remove credentials and keep input under 64 KiB.")
	}
	var observed Baseline
	if in.Action == "recover" {
		r, err := s.Run(id)
		if err != nil {
			return r, err
		}
		if r.Status != "recovery" || r.UpdatedAt != in.UpdatedAt {
			return r, stale
		}
		p, err := s.project(ctx, r.ProjectID)
		if err != nil {
			return r, err
		}
		observed, err = baseline(ctx, p)
		if err != nil {
			return r, err
		}
		// Never accept a new baseline for an already sealed iteration.
		if r.current().Handoff != "" && observed != r.Expected {
			return r, Problem("Restore the accepted handoff baseline, or cancel and start a new run.")
		}
	}
	r, err := s.update(id, func(tx *sql.Tx, r *Run) error {
		if in.UpdatedAt != r.UpdatedAt {
			return stale
		}
		it := r.current()
		if r.Status == "recovery" && (in.Action == "cancel" || in.Action == "recover") {
			if a := r.last(); a != nil {
				busy, err := s.executor.Busy(a.ID)
				if err != nil || busy {
					return Problem("The prior execution may still be active. Inspect it before releasing this project.")
				}
			}
		}
		switch in.Action {
		case "cancel":
			if r.terminal() || r.Status == "cancelling" {
				return stale
			}
			if r.active() {
				r.transition("cancelling", "Ending the owned execution.")
			} else {
				r.transition("cancelled", "Cancelled by the owner.")
			}
		case "pause", "stop-node", "stop-iteration":
			if r.Status != "running" {
				return stale
			}
			if in.Action == "stop-iteration" && it.Handoff != "" && !r.active() {
				r.Stop = ""
				r.transition("paused", "Stopped at the iteration boundary. Review the handoff before resuming.")
				break
			}
			if in.Action == "pause" && !r.active() {
				r.transition("paused", "Paused before the next node.")
				break
			}
			if in.Action == "stop-node" && !r.active() {
				r.transition("stopped", "Stopped between nodes.")
				break
			}
			r.Stop = in.Action
			r.transition("running", "Requested "+in.Action+".")
		case "resume", "approve", "input", "recover", "retry":
			status := map[string]string{"resume": "paused", "approve": "approval", "input": "input", "recover": "recovery", "retry": "blocked"}[in.Action]
			if r.Status != status {
				return stale
			}
			if in.Action == "input" && strings.TrimSpace(in.Input) == "" {
				return Problem("Supply the requested input.")
			}
			if in.Input != "" {
				r.Input = in.Input
			}
			if in.Action == "approve" {
				r.Approved = true
			}
			if in.Action == "recover" {
				if observed != r.Expected && (r.Definition.LocalCommit || r.Index >= len(r.Definition.Nodes) || r.checked()) {
					return Problem("Restore the validated project before completing this iteration.")
				}
				r.Expected = observed
				r.Approved = false
			}
			last := r.last()
			switch {
			case in.Action == "input" && r.Budget != nil && last != nil && last.Repair == "stalled":
				// Owner guidance permits one more strategy within the existing grant.
				if r.remaining() <= 0 {
					r.transition("failed", "Run elapsed time limit reached.")
					return nil
				}
				r.scheduleRework(r.Definition.Nodes[r.Index])
			case r.NextKind == "rework" && last != nil && last.NodeID != r.Definition.Nodes[r.Index].ID:
				// A pause or missing tool may precede the reserved repair.
			case in.Action == "retry":
				if r.Iteration == 1 && len(it.Attempts) == 0 {
					for _, n := range r.Definition.Nodes {
						if err := toolsAvailable(n); err != nil {
							return err
						}
					}
				}
				r.NextKind = "retry"
			case in.Action != "approve":
				r.NextKind = "resumed"
			}
			r.transition("running", "Owner action: "+in.Action+".")
		case "edit-handoff":
			if it.Handoff == "" || !validText(in.Input, 64<<10, true) || (!r.terminal() && r.Status != "paused") {
				return stale
			}
			it.Handoff = in.Input
			r.transition(r.Status, "Owner edited the handoff.")
		case "accept", "reject":
			if in.Iteration != 0 {
				if in.Iteration < 1 || in.Iteration > len(r.Iterations) {
					return stale
				}
				it = &r.Iterations[in.Iteration-1]
			}
			if it.Proposal == nil || it.Decision != "" || it.Handoff == "" {
				return stale
			}
			if in.Action == "reject" {
				it.Decision = "Rejected"
				return nil
			}
			return applyProposal(tx, r, it, false)
		default:
			return Problem("Unknown workflow action.")
		}
		return nil
	})
	if err == nil {
		if r.Status == "cancelling" {
			s.mu.Lock()
			if cancel := s.workers[id]; cancel != nil {
				cancel()
			}
			s.mu.Unlock()
		}
		s.signal()
	}
	return r, err
}

func applyProposal(tx *sql.Tx, r *Run, it *Iteration, automatic bool) error {
	p := it.Proposal
	w, err := flow(tx, r.WorkflowID)
	if err != nil {
		return err
	}
	if w.Version != it.Version {
		return stale
	}
	for i, n := range w.Definition.Nodes {
		if n.ID != p.NodeID || n.Kind == "command" {
			continue
		}
		if automatic && (!w.Definition.AutoImprove || !slices.Contains([]string{"select", "retrospective", "handoff"}, n.Kind)) {
			return stale
		}
		w.Definition.Nodes[i].Prompt = p.Prompt
		if err := putVersion(tx, &w, p.Reason+"\n"+p.Evidence); err != nil {
			return err
		}
		it.Decision = "Approved by owner"
		if automatic {
			it.Decision = "Applied under automatic prompt policy"
		}
		if !r.terminal() && r.current() == it {
			r.Version = w.Version
			r.Definition = w.Definition
		}
		return nil
	}
	return stale
}

// Changing files after an independent check invalidates its verdict. An
// explicit recovery cannot silently transfer it to a different baseline.
func (r *Run) checked() bool {
	for _, a := range slices.Backward(r.current().Attempts) {
		if a.Status != "passed" {
			continue
		}
		for _, n := range r.Definition.Nodes {
			if n.ID != a.NodeID {
				continue
			}
			switch n.Kind {
			case "work", "improve":
				return false
			case "review", "verify", "command":
				return true
			}
		}
	}
	return false
}
