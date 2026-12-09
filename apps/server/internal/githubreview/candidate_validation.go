package githubreview

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/compute"
	"github.com/cofy-x/axv/apps/server/internal/githubreview/internal/reviewmodel"
)

func (s *Service) runCandidateValidations() {
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for s.ctx.Err() == nil {
		err := s.advanceCandidateValidation(s.ctx)
		if err != nil && !errors.Is(err, sql.ErrNoRows) && !errors.Is(err, ErrRetryStale) && !errors.Is(err, errComparisonBusy) && s.ctx.Err() == nil {
			s.recordError(err)
		}
		select {
		case <-s.ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (s *Service) advanceCandidateValidation(ctx context.Context) error {
	if _, ok := s.vm.(scenarioBindingProvider); !ok {
		return nil
	}
	if vm, ok := s.vm.(ComputeVMTests); ok && !vm.ComparisonReady() && len(vm.RepositoryTargets) == 0 {
		return nil
	}
	w, err := s.store.NextCandidateValidation(ctx, s.scenarioVMReady)
	if err != nil || w.Candidate.ID == "" {
		return err
	}
	check, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	current, err := s.github.Current(check, w.Job.Target, w.Job.Account)
	if err != nil {
		return s.finishCandidateValidation(ctx, w, "needs_review", "GitHub could not confirm the current commits. Check PR access and refresh its review.", CandidateComparison{}, false)
	}
	if current.BaseSHA != w.Job.BaseSHA || !matchesJob(w.Policy.Config, w.Job, current) {
		return s.finishCandidateValidation(ctx, w, "needs_review", "The PR changed or is no longer reviewable. Review the latest commits before using this scenario.", CandidateComparison{}, false)
	}
	vm := s.vmForRepository(w.Job.Repository).(scenarioBindingProvider)
	bind, err := vm.CurrentReviewBinding(check)
	if err != nil {
		return s.finishCandidateValidation(ctx, w, "needs_review", "The dedicated VM binding could not be verified. Check the machine, project and guest before retrying.", CandidateComparison{}, false)
	}
	validation := w.Candidate.AutoValidation
	if validation != nil && validation.ComparisonID != "" {
		run, err := comparisonByID(ctx, s.store.DB(), validation.ComparisonID)
		if err != nil {
			return err
		}
		if reusableCandidateValidation(w, run, bind) {
			return s.finishCandidateValidation(ctx, w, "verified", "The approved assertion passed on the common ancestor and failed on the PR head. Both original checkouts and the VM binding were verified.", run, false)
		}
		return s.finishCandidateValidation(ctx, w, "needs_review", validationReviewReason(run), run, false)
	}
	for i := len(w.Candidate.Comparisons) - 1; i >= 0; i-- {
		if w.Candidate.Comparisons[i].Status != "completed" {
			continue
		}
		run, err := comparisonByID(ctx, s.store.DB(), w.Candidate.Comparisons[i].ID)
		if err != nil {
			return err
		}
		if reusableCandidateValidation(w, run, bind) {
			return s.finishCandidateValidation(ctx, w, "verified", "Reused a verified common-ancestor and PR-head receipt for the approved assertion and current VM binding.", run, true)
		}
		if sameCandidateValidationExecution(w, run, bind) {
			return s.finishCandidateValidation(ctx, w, "needs_review", validationReviewReason(run), run, false)
		}
	}
	if reusableCandidateValidation(w, w.Scenario.Source, bind) {
		return s.finishCandidateValidation(ctx, w, "verified", "Reused the approved receipt for these exact commits, runtime and current VM binding.", w.Scenario.Source, true)
	}
	if w.Candidate.Status != "pending" {
		return s.finishCandidateValidation(ctx, w, "needs_review", "The original receipt does not match the current VM binding. Decide whether to rerun the confirmed scenario.", CandidateComparison{}, false)
	}
	key := reviewDigest("automatic-comparison", w.Scenario.ID, w.Candidate.ID)
	id := strings.Join([]string{key[:8], key[8:12], key[12:16], key[16:20], key[20:32]}, "-")
	run := newCandidateComparison(w.Job, w.Candidate.ID, id, w.Scenario.Source.Runtime, w.Scenario.Source.Assertion, time.Now().UTC())
	run.ScenarioID = w.Scenario.ID
	bindVMTestAttempt(&run.Baseline.VMTestAttempt, bind, comparisonLegKey(&run, "baseline"))
	return s.finishCandidateValidation(ctx, w, "queued", "Queued the approved assertion for both commits on the verified VM binding.", run, false)
}

func sameCandidateValidationExecution(w candidateValidationWork, run CandidateComparison, bind compute.ProjectBinding) bool {
	return reviewmodel.ComparisonPairMatches(w.Job, run) && reviewmodel.SourceMatchesRun(w.Scenario.Source, run) &&
		run.Baseline.Binding != nil && *run.Baseline.Binding == bind && run.Head.Binding != nil && *run.Head.Binding == bind
}

func reusableCandidateValidation(w candidateValidationWork, run CandidateComparison, bind compute.ProjectBinding) bool {
	return sameCandidateValidationExecution(w, run, bind) && reviewmodel.VerifiedScenarioDifferential(run)
}

func (s *Service) finishCandidateValidation(ctx context.Context, w candidateValidationWork, state, reason string, run CandidateComparison, reused bool) error {
	return s.store.FinishCandidateValidation(ctx, w, state, reason, run, reused)
}
