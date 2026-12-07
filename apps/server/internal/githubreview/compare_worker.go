package githubreview

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/compute"
)

func (s *Service) RequestComparison(ctx context.Context, q comparisonRequest) error {
	if !q.ValidComparison() {
		return ErrInvalid
	}
	cfg, replay, err := s.store.RequestComparisonCheck(ctx, q)
	if err != nil || replay {
		return err
	}
	if !reviewVMConfigured(s.vmForRepository(q.Repository)) {
		return errComparisonVM
	}
	target := Target{Repository: q.Repository, Number: q.Number, BaseSHA: q.BaseSHA, HeadSHA: q.HeadSHA}
	check, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	current, err := s.github.Current(check, target, cfg.Account)
	if err != nil {
		return err
	}
	return s.store.InsertComparisonForCurrent(ctx, q, current, matchesJob)
}

// ComparisonDetail keeps logs and runnable assertion text out of the polling snapshot.
func (s *Service) ComparisonDetail(ctx context.Context, id string) (CandidateComparison, error) {
	var v CandidateComparison
	if !comparisonRequestID.MatchString(id) {
		return v, ErrInvalid
	}
	s.authMu.Lock()
	defer s.authMu.Unlock()
	observation, known := s.observed["github"]
	view := observation.value
	if known && (!view.Connected || view.Account == "") {
		return v, errComparisonNotFound
	}
	return s.store.ComparisonDetail(ctx, id, view.Account)
}

func (s *Service) ApproveComparisonScenario(ctx context.Context, q approveScenarioRequest) error {
	s.policyMu.Lock()
	defer s.policyMu.Unlock()
	return s.store.ApproveComparisonScenario(ctx, q)
}

// observeComparison preserves the raw base of the original review while caching equivalence for this head.
func (s *Service) observeComparison(ctx context.Context, account string, target Target, now time.Time) error {
	state, found, err := s.store.LookupComparisonTarget(ctx, account, target)
	if err != nil || !found {
		return err
	}
	if (target.BaseSHA == state.Base || target.BaseSHA == state.Equivalent) && state.Observed == "" {
		return nil
	}
	reader, ok := s.github.(interface {
		MergeBase(context.Context, string, Target) (string, error)
	})
	same := target.BaseSHA == state.Base
	if !same && ok {
		if state.Merge == "" {
			old := target
			old.BaseSHA = state.Base
			state.Merge, err = reader.MergeBase(ctx, account, old)
		}
		if err == nil {
			var latest string
			latest, err = reader.MergeBase(ctx, account, target)
			same = err == nil && commitSHA.MatchString(state.Merge) && latest == state.Merge
		}
	}
	// Invalidation and the final quick-test submission check share this lock.
	// The GitHub lookup above does not hold it.
	s.policyMu.Lock()
	defer s.policyMu.Unlock()
	if same {
		return s.store.RestoreEquivalentBase(ctx, account, target, state)
	}
	reason := "The comparison base changed. Review this head again against the current target."
	if err != nil || !ok {
		reason = "The target changed and its comparison base could not be verified. Review this head again."
	}
	return errors.Join(err, s.store.RecordChangedBase(s.ctx, account, target, state.Base, state.EvidenceKey, state.Merge, reason, now))
}

func (s *Service) runComparisons() {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for s.ctx.Err() == nil {
		if err := s.advanceComparison(s.ctx); err != nil && !errors.Is(err, sql.ErrNoRows) && s.ctx.Err() == nil {
			s.recordError(err)
		}
		select {
		case <-s.ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (s *Service) advanceComparison(ctx context.Context) error {
	before, err := s.store.NextComparison(ctx)
	if err != nil {
		return err
	}
	current, err := s.store.ComparisonCurrent(ctx, before)
	if err != nil {
		return err
	}
	run := before
	if !current {
		run.Error = "The candidate comparison is no longer current. Unsubmitted work was canceled."
	}
	stepCtx, cancel := context.WithTimeout(ctx, 35*time.Second)
	defer cancel()
	if current && run.ScenarioID != "" && run.Error == "" && needsAutoComparisonCheckout(run) {
		target := Target{Repository: run.Repository, Number: run.Number, BaseSHA: run.BaseSHA, HeadSHA: run.HeadSHA}
		live, err := s.github.Current(stepCtx, target, run.Account)
		if err != nil || !live.Valid() || live.Closed || live.Draft || !strings.EqualFold(live.Repository, target.Repository) || live.Number != target.Number || live.BaseSHA != target.BaseSHA || live.HeadSHA != target.HeadSHA {
			run.Error = "The PR's exact commits could not be verified before submitting the approved assertion."
		}
		if run.Error == "" {
			// Recheck local consent after the network read. Serialize a new
			// submission against changes to the approved configuration.
			s.policyMu.Lock()
			defer s.policyMu.Unlock()
			current, err = s.store.ComparisonCurrent(ctx, run)
			if err != nil {
				return err
			}
			if !current {
				run.Error = "The approved comparison changed before submission."
			}
		}
	}
	allowed := current && run.Error == ""
	s.advanceComparisonLeg(stepCtx, &run, allowed)
	if err := ctx.Err(); err != nil {
		// Compute may already have accepted the request. Replay with the same
		// persisted binding and side-specific request key on the next start.
		return err
	}
	run.UpdatedAt = time.Now().UTC()
	return s.store.SaveComparison(ctx, before, run)
}

func (s *Service) advanceComparisonLeg(ctx context.Context, run *CandidateComparison, allowed bool) {
	leg, side := &run.Baseline, "baseline"
	run.Status = "running"
	if !pendingComparisonLeg(*leg) {
		leg, side = &run.Head, "head"
	}
	if pendingComparisonLeg(*leg) {
		leg.UpdatedAt = time.Now().UTC()
		switch {
		case !allowed && leg.Binding == nil:
			leg.Status, leg.Error = "canceled", run.Error
		case side == "head" && !completeComparisonBinding(run.Baseline.Binding):
			leg.Status, leg.Error = "error", "The baseline did not establish a dedicated VM binding for the head."
		case side == "head" && leg.Binding == nil:
			// Make the pinned head dispatch durable before its first Compute
			// write. Revocation after a lost response must recover that receipt.
			bindVMTestAttempt(&leg.VMTestAttempt, *run.Baseline.Binding, comparisonLegKey(run, side))
			leg.Status = "running"
		case s.vm == nil:
			leg.Status, leg.Error = "error", "Configure a dedicated review VM on this workstation."
		default:
			var pin *compute.ProjectBinding
			if side == "head" {
				pin = run.Baseline.Binding
			}
			s.pollComparisonLeg(ctx, run, leg, side, pin, allowed)
		}
	}
	if !pendingComparisonLeg(run.Baseline) && !pendingComparisonLeg(run.Head) {
		finishComparison(run)
	}
}

func (s *Service) pollComparisonLeg(ctx context.Context, run *CandidateComparison, leg *ComparisonLeg, side string, pin *compute.ProjectBinding, allowed bool) {
	attempt := leg.VMTestAttempt
	if pin != nil {
		if attempt.Binding == nil || *attempt.Binding != *pin {
			leg.Status, leg.Error = "error", "The two comparison sides have different VM bindings."
			return
		}
	}
	attempt.ObserveOnly = !allowed
	target := Target{Repository: run.Repository, Number: run.Number, BaseSHA: run.BaseSHA, HeadSHA: leg.TargetSHA}
	command := append(slices.Clone(run.Runtime.Command), run.Assertion)
	key := comparisonLegKey(run, side)
	result, err := s.vmForRepository(run.Repository).Poll(ctx, target, command, key, attempt)
	if err != nil {
		leg.Error = safeError(err)
		if attempt.Binding != nil {
			// An unacknowledged write may have reached Compute.
			leg.Status = "running"
		} else {
			leg.Status = "error"
		}
		return
	}
	if (attempt.Binding != nil && (result.Binding == nil || *result.Binding != *attempt.Binding)) ||
		((result.TaskID != "" || result.Status == "running" || result.Status == "passed" || result.Status == "failed") &&
			(!completeComparisonBinding(result.Binding) || result.VMID != result.Binding.MachineID || result.ProjectID != result.Binding.ProjectID)) {
		leg.Status, leg.Error = "error", "Compute returned a different or incomplete VM binding."
		return
	}
	switch result.Status {
	case "running", "passed", "failed", "canceled", "error":
		result.ObserveOnly = false
		leg.VMTestAttempt = result
	default:
		leg.Status, leg.Error = "error", "Compute returned an unknown comparison task status."
	}
}
