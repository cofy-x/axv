package githubreview

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"sync"
	"time"
)

func (d discoveryObservation) nextScanAt(interval int) time.Time {
	if d.requested || d.startedAt.IsZero() {
		return time.Time{}
	}
	return d.startedAt.Add(time.Duration(interval) * time.Minute)
}

func (s *Service) checkEnrollments(ctx context.Context) {
	s.authMu.Lock()
	defer s.authMu.Unlock()
	for provider := range s.enrolling {
		if _, err := s.observeLocked(ctx, provider); err != nil {
			s.recordError(err)
		}
	}
}

func (s *Service) run() {
	defer close(s.done)
	var workers sync.WaitGroup
	workers.Go(s.runDiscovery)
	workers.Go(s.runReviews)
	workers.Go(s.runEvidence)
	workers.Go(s.runComparisons)
	workers.Go(s.runCandidateValidations)
	workers.Wait()
}

func (s *Service) runDiscovery() {
	ticker := time.NewTicker(4 * time.Second)
	defer ticker.Stop()
	for s.ctx.Err() == nil {
		s.checkEnrollments(s.ctx)
		now := time.Now()
		settings, err := s.store.settings(s.ctx)
		if err != nil {
			s.recordError(errStore)
		} else if settings.active() && s.discoveryDue(now, settings.IntervalMinutes) {
			s.scan(s.ctx, settings, now)
			s.wakeReviews()
		}
		select {
		case <-s.ctx.Done():
			return
		case <-s.wake:
		case <-ticker.C:
		}
	}
}

func (s *Service) discoveryDue(now time.Time, interval int) bool {
	s.pollMu.Lock()
	defer s.pollMu.Unlock()
	if now.Before(s.discovery.nextScanAt(interval)) {
		return false
	}
	s.discovery.requested = false
	return true
}

func (s *Service) wakeReviews() {
	select {
	case s.retryWake <- struct{}{}:
	default:
	}
}

func (s *Service) runReviews() {
	ticker := time.NewTicker(4 * time.Second)
	defer ticker.Stop()
	var pauseUntil time.Time
	for s.ctx.Err() == nil {
		now := time.Now()
		saved, err := s.store.settings(s.ctx)
		if err != nil {
			s.recordError(errStore)
		} else if saved.connected() && !now.Before(pauseUntil) {
			err = s.processNext(s.ctx, saved, now)
			if err != nil && !errors.Is(err, sql.ErrNoRows) && s.ctx.Err() == nil {
				s.recordError(err)
				pauseUntil = retryTime(err, time.Now())
			}
		}
		select {
		case <-s.ctx.Done():
			return
		case <-s.retryWake:
		case <-ticker.C:
		}
	}
}

func retryTime(err error, at time.Time) time.Time {
	switch {
	case errors.Is(err, ErrCodexUsageLimited):
		return at.Add(10 * time.Minute)
	case githubConnectionError(err):
		return at.Add(time.Minute)
	default:
		return at
	}
}

func githubConnectionError(err error) bool {
	return errors.Is(err, ErrGitHubRateLimited) || errors.Is(err, ErrGitHubAccountChange) || errors.Is(err, ErrGitHubLoginRequired)
}

func (s *Service) scan(ctx context.Context, settings savedSettings, now time.Time) {
	s.discoveryMu.Lock()
	s.selectedDuringScan = make(map[string]bool)
	s.discoveryMu.Unlock()
	s.pollMu.Lock()
	s.discovery.startedAt = now
	s.discovery.scanning = true
	s.pollMu.Unlock()
	check, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	targets, err := s.github.Discover(check, settings.Repositories, settings.account, !settings.WatchOnly)
	s.discoveryMu.Lock()
	// A manual lookup during discovery was allowed to update its PR first.
	// Drop that PR from this scan so an earlier head cannot supersede it.
	filtered := make([]Target, 0, len(targets))
	for _, target := range targets {
		if !s.selectedDuringScan[targetKey(target)] {
			filtered = append(filtered, target)
		}
	}
	targets = filtered
	s.selectedDuringScan = nil
	for _, t := range targets {
		if t.valid() {
			err = errors.Join(err, s.observeComparison(check, settings.account, t, now))
		}
	}
	selected := chooseTargets(settings.Config, targets)
	s.policyMu.Lock()
	saveErr := s.store.enqueue(ctx, settings.account, targets, selected, now)
	s.policyMu.Unlock()
	if saveErr != nil {
		err = errStore
	}
	s.discoveryMu.Unlock()
	s.pollMu.Lock()
	s.discovery.scanning = false
	s.discovery.error = safeError(err)
	if err == nil {
		s.discovery.successAt = now
	}
	s.pollAt = now
	s.pollError = s.discovery.error
	s.pollMu.Unlock()
}

func chooseTargets(config Config, targets []Target) []Target {
	selected := make([]Target, 0, len(targets))
	keys := make(map[string]int, len(targets))
	for _, target := range targets {
		if !target.valid() || target.Closed || target.Draft {
			continue
		}
		if !config.WatchOnly && (target.Requested || target.Source == sourceRequested) {
			target.Source = sourceRequested
		} else if config.watches(target.Repository) {
			target.Source = sourceRepository
		} else {
			continue
		}
		key := targetKey(target)
		if index, ok := keys[key]; ok {
			if target.Source == sourceRequested {
				selected[index] = target
			}
			continue
		}
		keys[key] = len(selected)
		selected = append(selected, target)
	}
	return selected
}

var errStore = errors.New("GitHub Review could not save its state.")
var errOutdated = errors.New("The pull request changed or is no longer selected for review.")

func (s *Service) recordError(err error) {
	s.pollMu.Lock()
	defer s.pollMu.Unlock()
	s.pollError = safeError(err)
}

func safeError(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}

func (s *Service) processNext(ctx context.Context, saved savedSettings, now time.Time) error {
	if s.deferredOutcome != nil {
		if err := s.store.update(ctx, *s.deferredOutcome); err != nil {
			return errStore
		}
		s.deferredOutcome = nil
	}
	budget, err := s.store.budget(ctx, now)
	if err != nil {
		return errStore
	}
	job, err := s.store.nextJob(ctx, saved.account, now.Add(-time.Minute), budget.Used < saved.DailyLimit, saved.Enabled)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return err
		}
		return errStore
	}
	// Connectivity is checked immediately before processing, rather than
	// relying on an earlier browser visit to the Connections pane.
	check, cancel := context.WithTimeout(ctx, 6*time.Second)
	login := s.auth.Inspect(check, "codex")
	cancel()
	if !login.Connected {
		return errors.New("Reconnect the local Codex CLI to continue reviewing.")
	}
	remote, cancel := context.WithTimeout(ctx, 40*time.Second)
	current, err := s.github.Current(remote, job.Target, saved.account)
	cancel()
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err != nil {
		return s.deferJob(ctx, job, err)
	}
	saved, err = s.store.settings(ctx)
	if err != nil {
		return errStore
	}
	if !saved.connected() || (!saved.Enabled && !job.manualReview) || !strings.EqualFold(saved.account, job.account) {
		return nil
	}
	if saved.holdsOutsideReview(job) {
		return nil
	}
	if !matchesJob(saved.Config, job, current) {
		return s.setOutcome(ctx, job, "stale", errOutdated)
	}
	job.Requested = current.Requested
	job.authorContext = current.authorContext
	return s.review(ctx, saved, job)
}

func (s *Service) deferJob(ctx context.Context, job Job, cause error) error {
	if githubConnectionError(cause) {
		return cause
	}
	job.attempts++
	status := job.Status
	if job.attempts >= 3 || errors.Is(cause, ErrGitHubForbidden) {
		status = "failed"
	}
	return s.setOutcome(ctx, job, status, cause)
}

func matchesJob(config Config, job Job, current Target) bool {
	return !current.Closed && !current.Draft &&
		strings.EqualFold(job.Repository, current.Repository) && job.Number == current.Number &&
		(job.BaseSHA == current.BaseSHA || job.equivalentBaseSHA == current.BaseSHA) && job.HeadSHA == current.HeadSHA &&
		(config.watches(current.Repository) || current.Requested)
}

func (s *Service) review(ctx context.Context, saved savedSettings, job Job) error {
	remote, cancel := context.WithTimeout(ctx, 30*time.Second)
	token, err := s.github.Token(remote, saved.account)
	cancel()
	if err != nil {
		return s.deferJob(ctx, job, err)
	}
	if err := s.store.startReview(ctx, job, time.Now()); err != nil {
		if errors.Is(err, ErrDailyLimit) || errors.Is(err, ErrInactive) || errors.Is(err, ErrConflict) {
			return sql.ErrNoRows
		}
		return errStore
	}
	started, err := readExactJob(ctx, s.store.db, job.account, job.Target)
	if err != nil || started.Evidence == nil {
		return errStore
	}
	if started.Status != "reviewing" {
		return nil
	}
	job.evidenceKey = started.evidenceKey
	run, cancel := context.WithTimeout(ctx, 12*time.Minute)
	runner := s.runner
	if local, ok := runner.(CodexRunner); ok {
		offers, err := s.store.reviewScenarioOffers(run, started)
		if err != nil {
			cancel()
			return s.setOutcome(ctx, job, "failed", errStore)
		}
		local.scenarios = offers
		local.recordMergeBase = func(sha string) error {
			_, err := s.store.db.ExecContext(run, `UPDATE review_jobs SET merge_base_sha=? WHERE account=? AND repository=? AND number=? AND head_sha=? AND base_sha=? AND evidence_key=?`, sha, job.account, job.Repository, job.Number, job.HeadSHA, job.BaseSHA, job.evidenceKey)
			return err
		}
		runner = local
	}
	findings, err := runner.Review(run, job.Target, token, started.Evidence.Policy.Rules, func(message string) error {
		at := time.Now().UTC().Format(time.RFC3339Nano)
		_, err := s.store.db.ExecContext(run, `UPDATE review_jobs SET review_stage=json_set(review_stage,
  '$.messages[#]',json_object('at',?,'text',?),'$.updatedAt',?) WHERE account=? AND repository=? AND number=? AND head_sha=? AND base_sha=? AND evidence_key=?`,
			at, message, at, job.account, job.Repository, job.Number, job.HeadSHA, job.BaseSHA, started.evidenceKey)
		if err != nil {
			return errStore
		}
		return nil
	})
	cancel()
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err != nil {
		if errors.Is(err, ErrCodexUsageLimited) {
			if saveErr := s.setOutcome(ctx, job, "queued", err); saveErr != nil {
				return saveErr
			}
			return err
		}
		if errors.Is(err, ErrCodexTransient) || errors.Is(err, context.DeadlineExceeded) {
			return s.deferJob(ctx, job, err)
		}
		return s.setOutcome(ctx, job, "failed", err)
	}
	job.attempts = 0
	job.Findings = findings
	if len(findings) == 0 {
		return s.setOutcome(ctx, job, "clean", nil)
	}
	return s.setOutcome(ctx, job, "analyzed", nil)
}

func (s *Service) setOutcome(ctx context.Context, job Job, status string, cause error) error {
	job.Status, job.UpdatedAt, job.Error = status, time.Now().UTC(), safeError(cause)
	if err := s.store.update(ctx, job); err != nil {
		if status != "reviewing" {
			s.deferredOutcome = &job
		}
		return errStore
	}
	return nil
}
