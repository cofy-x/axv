package githubreview

import (
	"context"
	"strings"
	"time"
)

func (s *Service) observeLocked(ctx context.Context, provider string) (Connection, error) {
	cached := s.observed[provider]
	lifetime := 15 * time.Second
	if s.enrolling[provider] {
		lifetime = time.Second
	}
	if time.Since(cached.at) < lifetime {
		return cached.value, nil
	}
	check, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	view := s.auth.Inspect(check, provider)
	if err := ctx.Err(); err != nil {
		return Connection{}, err
	}
	if s.enrolling[provider] && (view.Attempt == nil || view.Attempt.Status != "pending") {
		if view.Connected && (view.Attempt == nil || view.Attempt.Status == "complete") {
			identity := view.Account
			if provider == "codex" {
				identity = "chatgpt"
			}
			if err := s.attach(ctx, provider, identity); err != nil {
				return Connection{}, err
			}
			delete(s.enrolling, provider)
			s.schedule()
		} else if view.Attempt != nil && view.Attempt.Status == "failed" {
			delete(s.enrolling, provider)
		}
	}
	s.observed[provider] = observedConnection{value: view, at: time.Now()}
	return view, nil
}

func (s *Service) snapshot(ctx context.Context) (Snapshot, error) {
	return s.readSnapshot(ctx, false)
}

func (s *Service) readSnapshot(ctx context.Context, summaryOnly bool) (Snapshot, error) {
	s.authMu.Lock()
	github, err := s.observeLocked(ctx, "github")
	if err != nil {
		s.authMu.Unlock()
		return Snapshot{}, err
	}
	codex, err := s.observeLocked(ctx, "codex")
	s.authMu.Unlock()
	if err != nil {
		return Snapshot{}, err
	}
	saved, err := s.store.settings(ctx)
	if err != nil {
		return Snapshot{}, err
	}
	s.setSavedVMTargets(saved.RepositoryVMTargets)
	if saved.account == "" {
		github.Connected = false
	} else if !strings.EqualFold(saved.account, github.Account) {
		github.Connected = false
		if github.Error == "" {
			github.Error = "The local GitHub login changed. Reconnect the intended account to continue."
		}
	}
	if !saved.codex {
		codex.Connected = false
	}
	jobs := []Job{}
	var hasJobs bool
	if summaryOnly {
		if saved.account != "" {
			err = s.store.db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM review_jobs WHERE account=?)", saved.account).Scan(&hasJobs)
		}
	} else {
		jobs, err = s.store.history(ctx, saved.account)
		hasJobs = len(jobs) > 0
	}
	if err != nil {
		return Snapshot{}, err
	}
	scenarios, err := approvedComparisonScenarios(ctx, s.store.db, saved.account)
	if err != nil {
		return Snapshot{}, err
	}
	annotateCandidateValidations(jobs, &saved.Config, scenarios, s.scenarioVMReady)
	if github.Connected {
		for i := range jobs {
			if vm, ok := s.vmForRepository(jobs[i].Repository).(ComputeVMTests); ok && vm.comparisonReady() {
				jobs[i].QuickTestRecommendation = recommendQuickTest(jobs[i], saved, vm)
			}
		}
	}
	budget, err := s.store.budget(ctx, time.Now())
	if err != nil {
		return Snapshot{}, err
	}
	result := Snapshot{ReviewAccount: saved.account, ComparisonReady: s.comparisonReady(), RepositoryEnvironments: s.repositoryEnvironments(saved.Repositories),
		Config: saved.Config, Budget: budget, GitHub: github, Codex: codex, Jobs: jobs, HasJobs: hasJobs}
	s.pollMu.Lock()
	result.Discovery = DiscoveryStatus{Scanning: s.discovery.scanning, Error: s.discovery.error}
	if saved.active() && github.Connected && codex.Connected {
		if next := s.discovery.nextScanAt(saved.IntervalMinutes); next.After(time.Now()) {
			result.Discovery.NextScanAt = &next
		}
	}
	if !s.discovery.successAt.IsZero() {
		at := s.discovery.successAt
		result.Discovery.LastSuccessAt = &at
	}
	if !s.pollAt.IsZero() {
		at := s.pollAt
		result.LastPollAt = &at
	}
	result.Error = s.pollError
	s.pollMu.Unlock()
	return result, nil
}

func (s *Service) exactReviewJob(ctx context.Context, target Target) (ReviewJobView, error) {
	view, err := s.store.inboxJob(ctx, target, s.scenarioVMReady)
	if err != nil || view.Job.Status == "stale" {
		return view, err
	}
	if vm, ok := s.vmForRepository(view.Job.Repository).(ComputeVMTests); ok && vm.comparisonReady() {
		s.authMu.Lock()
		github, err := s.observeLocked(ctx, "github")
		s.authMu.Unlock()
		if err != nil {
			return view, err
		}
		if github.Connected && strings.EqualFold(github.Account, view.Account) {
			settings, err := s.store.settings(ctx)
			if err != nil {
				return view, err
			}
			if strings.EqualFold(settings.account, view.Account) {
				view.Job.QuickTestRecommendation = recommendQuickTest(view.Job, settings, vm)
			}
		}
	}
	return view, nil
}
