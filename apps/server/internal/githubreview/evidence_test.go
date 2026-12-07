package githubreview

import (
	"context"
	"errors"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/compute"
)

type evidenceReviewer struct{ rules []string }

func (r *evidenceReviewer) Review(_ context.Context, _ Target, _, rules string, _ func(string) error) ([]Finding, error) {
	r.rules = append(r.rules, rules)
	return []Finding{{Path: "main.go", Line: 1, Title: "Candidate"}}, nil
}

type evidenceVM struct {
	keys    []string
	head    string
	command []string
}

func (v *evidenceVM) Poll(_ context.Context, target Target, command []string, key string, previous VMTestAttempt) (VMTestAttempt, error) {
	v.keys = append(v.keys, key)
	v.head = target.HeadSHA
	v.command = slices.Clone(command)
	if previous.TaskID == "" {
		previous.TaskID = "original-" + key
		previous.Status = "running"
		return previous, nil
	}
	previous.Status = "passed"
	previous.Log = "example package tests passed"
	return previous, nil
}

type quickTestPollFunc func(Target, []string, string, VMTestAttempt) VMTestAttempt

func (f quickTestPollFunc) Poll(_ context.Context, target Target, command []string, key string, previous VMTestAttempt) (VMTestAttempt, error) {
	return f(target, command, key, previous), nil
}

func TestQuickTestRevokedDuringPRLookupCanOnlyObserveOriginalReceipt(t *testing.T) {
	for _, alreadyAccepted := range []bool{false, true} {
		name := "missing receipt"
		if alreadyAccepted {
			name = "accepted receipt"
		}
		t.Run(name, func(t *testing.T) {
			ctx := t.Context()
			db := testReviewStore(t, filepath.Join(t.TempDir(), "run.sqlite"), true)
			target := workerTestTarget("owner/alpha", 7, sourceRepository)
			cfg := workerSettings(t, db).Config
			command := []string{"go", "test", "./pkg/api"}
			cfg.RepositoryPolicies = map[string]RepositoryPolicy{target.Repository: {TestCommand: command}}
			saved := configureWorker(t, db, cfg)
			github := &workerGitHub{targets: []Target{target}}
			service := newService(ctx, func() {}, db, github, connectedCLI{}, &evidenceReviewer{})
			binding := compute.ProjectBinding{MachineID: "vm-original", ProjectID: "project-original"}
			calls := 0
			service.vm = quickTestPollFunc(func(current Target, selected []string, key string, before VMTestAttempt) VMTestAttempt {
				calls++
				if current.HeadSHA != target.HeadSHA || !slices.Equal(selected, command) {
					t.Fatalf("changed quick test: %+v %v", current, selected)
				}
				if before.Binding == nil {
					bindVMTestAttempt(&before, binding, key)
					before.Status = "running"
					return before
				}
				if !before.ObserveOnly || before.RequestID != boundReviewRequestID(key, binding) {
					t.Fatalf("unapproved or substituted receipt: %+v", before)
				}
				if alreadyAccepted {
					before.Status, before.Error, before.TaskID = "passed", "", "original-task"
				}
				return before
			})
			now := time.Now()
			service.scan(ctx, saved, now)
			if err := service.processNext(ctx, saved, now); err != nil {
				t.Fatal(err)
			}
			if err := service.advanceEvidence(ctx, "test", now.Add(time.Second)); err != nil {
				t.Fatal(err)
			}
			github.current = func(current Target) (Target, error) {
				changed := saved.Config
				changed.RepositoryPolicies = nil
				if err := service.Configure(ctx, changed); err != nil {
					t.Fatal(err)
				}
				return current, nil
			}
			if err := service.advanceEvidence(ctx, "test", now.Add(time.Minute)); err != nil {
				t.Fatal(err)
			}
			test := workerJob(t, db, target, "analyzed").Evidence.Tests[0]
			if calls != 2 || test.RequestID == "" || (alreadyAccepted && (test.Status != "passed" || test.TaskID != "original-task")) ||
				(!alreadyAccepted && (test.Status != "canceled" || test.TaskID != "")) {
				t.Fatalf("unexpected observation after policy revocation: calls=%d attempt=%+v", calls, test)
			}
		})
	}
}

func TestBaseSelectionOrdersAfterInFlightQuickTestAdmission(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	db := testReviewStore(t, filepath.Join(t.TempDir(), "run.sqlite"), true)
	first := workerTestTarget("owner/alpha", 7, sourceRepository)
	next := first
	next.BaseSHA = strings.Repeat("f", 40)
	cfg := workerSettings(t, db).Config
	cfg.RepositoryPolicies = map[string]RepositoryPolicy{first.Repository: {TestCommand: []string{"go", "test", "./pkg"}}}
	saved := configureWorker(t, db, cfg)
	dispatching, releaseDispatch, verifiedNextBase := make(chan struct{}), make(chan struct{}), make(chan struct{})
	g := &workerGitHub{
		targets: []Target{first},
		current: func(Target) (Target, error) {
			select {
			case <-dispatching:
				return next, nil
			default:
				return first, nil
			}
		},
		merge: func(target Target) (string, error) {
			if target.BaseSHA == next.BaseSHA {
				close(verifiedNextBase)
			}
			return target.BaseSHA, nil
		},
	}
	s := newService(ctx, func() {}, db, g, connectedCLI{}, &evidenceReviewer{})
	binding := compute.ProjectBinding{MachineID: "original-vm", ProjectID: "original-project"}
	s.vm = quickTestPollFunc(func(_ Target, _ []string, key string, attempt VMTestAttempt) VMTestAttempt {
		if attempt.Binding == nil {
			bindVMTestAttempt(&attempt, binding, key)
			attempt.Status = "running"
			return attempt
		}
		close(dispatching)
		select {
		case <-releaseDispatch:
		case <-ctx.Done():
		}
		attempt.TaskID = "original-task"
		return attempt
	})
	now := time.Now()
	s.scan(ctx, saved, now)
	if err := s.processNext(ctx, saved, now); err != nil {
		t.Fatal(err)
	}
	if err := s.advanceEvidence(ctx, "test", now.Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	dispatched := make(chan error, 1)
	go func() { dispatched <- s.advanceEvidence(ctx, "test", now.Add(time.Minute)) }()
	select {
	case <-dispatching:
	case <-ctx.Done():
		t.Fatal("the original test did not start dispatch")
	}
	selected := make(chan error, 1)
	go func() {
		_, err := s.ReviewLatest(ctx, latestReviewRef(first, saved.Revision))
		selected <- err
	}()
	select {
	case <-verifiedNextBase:
	case <-ctx.Done():
		close(releaseDispatch)
		t.Fatal("the new base was not verified")
	}
	select {
	case err := <-selected:
		close(releaseDispatch)
		<-dispatched
		t.Fatalf("the new comparison was selected during the original test dispatch: %v", err)
	case <-time.After(250 * time.Millisecond):
		close(releaseDispatch)
	}
	if err := <-dispatched; err != nil {
		t.Fatal(err)
	}
	if err := <-selected; err != nil {
		t.Fatal(err)
	}
	original, err := readExactJob(ctx, db.DB(), saved.Account, first)
	if err != nil || original.Status != "stale" || original.Evidence == nil || len(original.Evidence.Tests) != 1 || original.Evidence.Tests[0].TaskID != "original-task" {
		t.Fatalf("the accepted task did not stay with its original comparison: %+v, %v", original, err)
	}
	if current := workerJob(t, db, next, "queued"); current.BaseSHA != next.BaseSHA || current.Evidence != nil {
		t.Fatalf("new comparison inherited the old dispatch: %+v", current)
	}
}

func TestRepositoryEvidenceAndIsolatedTestRetrySurviveRestart(t *testing.T) {
	ctx := t.Context()
	filename := filepath.Join(t.TempDir(), "run.sqlite")
	db := testReviewStore(t, filename, true)
	target := workerTestTarget("owner/alpha", 7, sourceRepository)
	saved := workerSettings(t, db).Config
	saved.PublishRepositories = []string{}
	policy := RepositoryPolicy{Rules: "Trace cancellation.", TestCommand: []string{"go", "test", "./pkg/api"}}
	saved.RepositoryPolicies = map[string]RepositoryPolicy{"Owner/Alpha": policy}
	settings := configureWorker(t, db, saved)
	github := &workerGitHub{targets: []Target{target}}
	model, vm := &evidenceReviewer{}, &evidenceVM{}
	service := newService(ctx, func() {}, db, github, connectedCLI{}, model)
	service.vm = vm
	now := time.Now()
	service.scan(ctx, settings, now)
	if err := service.processNext(ctx, settings, now); err != nil {
		t.Fatal(err)
	}
	job := workerJob(t, db, target, "analyzed")
	if !slices.Equal(model.rules, []string{policy.Rules}) || job.Evidence.Review.Status != "completed" || len(job.Evidence.Tests) != 1 || job.Evidence.Tests[0].Status != "queued" {
		t.Fatalf("initial review and recipe: %+v", job)
	}
	for _, stage := range []string{"checks", "test"} {
		if err := service.advanceEvidence(ctx, stage, now.Add(time.Second)); err != nil {
			t.Fatal(err)
		}
	}
	if err := db.DB().Close(); err != nil {
		t.Fatal(err)
	}
	db = testReviewStore(t, filename, false)
	service = newService(ctx, func() {}, db, github, connectedCLI{}, model)
	service.vm = vm
	if err := service.advanceEvidence(ctx, "test", now.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	job = workerJob(t, db, target, "analyzed")
	if len(vm.keys) != 2 || vm.keys[0] != vm.keys[1] || vm.head != target.HeadSHA || !slices.Equal(policy.TestCommand, vm.command) || job.Evidence.Checks.Status != "empty" || job.Evidence.Tests[0].Status != "passed" {
		t.Fatalf("lost attempt or SHA evidence: %+v", job.Evidence)
	}
	settings.Enabled = false
	updatedCommand := []string{"go", "test", "./pkg/..."}
	settings.RepositoryPolicies[target.Repository] = RepositoryPolicy{Rules: policy.Rules, TestCommand: updatedCommand}
	settings = configureWorker(t, db, settings.Config)
	req := RetryRequest{Repository: target.Repository, Number: target.Number, BaseSHA: target.BaseSHA, HeadSHA: target.HeadSHA, Revision: settings.Revision}
	if err := service.RefreshChecks(ctx, req); err != nil {
		t.Fatalf("refresh while polling is paused: %v", err)
	}
	changed := req
	changed.BaseSHA = strings.Repeat("c", 40)
	if err := service.RefreshChecks(ctx, changed); !errors.Is(err, ErrRetryStale) {
		t.Fatalf("refresh with another base: %v", err)
	}
	changed = req
	changed.Revision++
	if err := service.RefreshChecks(ctx, changed); !errors.Is(err, ErrConflict) {
		t.Fatalf("refresh with another settings revision: %v", err)
	}
	if err := service.advanceEvidence(ctx, "checks", time.Now().Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	if err := service.retryTest(ctx, req, 1); err != nil {
		t.Fatal(err)
	}
	if err := service.retryTest(ctx, req, 1); !errors.Is(err, ErrRetryStale) {
		t.Fatalf("duplicate retry: %v", err)
	}
	for i := range 2 {
		if err := service.advanceEvidence(ctx, "test", now.Add(time.Duration(i+2)*time.Minute)); err != nil {
			t.Fatal(err)
		}
	}
	job = workerJob(t, db, target, "analyzed")
	if !slices.Equal(job.Evidence.Tests[0].Command, policy.TestCommand) || !slices.Equal(job.Evidence.Tests[1].Command, updatedCommand) || !slices.Equal(vm.command, updatedCommand) {
		t.Fatalf("each attempt must retain its own test command: %+v", job.Evidence.Tests)
	}
	if len(vm.keys) != 4 || vm.keys[1] == vm.keys[2] || vm.keys[2] != vm.keys[3] || len(job.Evidence.Tests) != 2 || job.Evidence.Tests[0].TaskID == job.Evidence.Tests[1].TaskID || len(job.Findings) != 1 || len(model.rules) != 1 {
		t.Fatalf("test retry changed review or original receipt: %+v", job)
	}
	if budget, _ := db.Budget(ctx, now); budget.Used != 1 {
		t.Fatal("test retry consumed review budget")
	}
	newer := target
	newer.HeadSHA = strings.Repeat("c", 40)
	github.targets = []Target{newer}
	service.scan(ctx, settings, now.Add(5*time.Minute))
	stale := workerJob(t, db, target, "stale")
	if len(stale.Evidence.Tests) != 2 || stale.Evidence.Review.Status != "completed" || len(stale.Findings) != 1 {
		t.Fatalf("lost superseded evidence: %+v", stale)
	}
	if err := service.retryTest(ctx, req, 2); !errors.Is(err, ErrRetryStale) {
		t.Fatalf("retry on superseded revision: %v", err)
	}
	if next := workerJob(t, db, newer, "queued"); next.Evidence != nil || len(next.Findings) != 0 {
		t.Fatal("a newer SHA inherited old evidence")
	}
}

func TestCheckRunConclusions(t *testing.T) {
	test := func(c string) CheckRun { return CheckRun{Status: "completed", Conclusion: c} }
	for _, c := range []struct {
		want string
		runs []CheckRun
	}{
		{"empty", nil}, {"neutral", []CheckRun{test("skipped"), test("neutral")}}, {"passed", []CheckRun{test("success"), test("skipped")}},
		{"failed", []CheckRun{test("success"), test("failure")}}, {"pending", []CheckRun{test("success"), {Status: "queued"}}},
	} {
		if got := checksStatus(c.runs); got != c.want {
			t.Errorf("checks = %s, want %s", got, c.want)
		}
	}
}

func TestPoliciesRequireWatchedRepositoryAndBoundedArgv(t *testing.T) {
	cfg := Config{Repositories: []string{"Owner/Repo"}, PublishRepositories: []string{}, DailyLimit: 5, IntervalMinutes: 10}
	for _, policies := range []map[string]RepositoryPolicy{
		{"other/repo": {}}, {"owner/repo": {}, "Owner/Repo": {}}, {"owner/repo": {Rules: strings.Repeat("a", 4097)}}, {"owner/repo": {TestCommand: []string{"go", "bad\nargument"}}},
	} {
		cfg.RepositoryPolicies = policies
		if _, err := cfg.Normalized(); !errors.Is(err, ErrInvalid) {
			t.Fatal(policies, err)
		}
	}
}

type duringReview func()

func (f duringReview) Review(_ context.Context, _ Target, _, _ string, progress func(string) error) ([]Finding, error) {
	if err := progress("Captured the original diff."); err != nil {
		return nil, err
	}
	f()
	return []Finding{{Title: "Finding on the original commit."}}, nil
}

func TestHeadChangeWhileModelRunningDoesNotReviveOrRunOldTest(t *testing.T) {
	ctx := t.Context()
	db := testReviewStore(t, filepath.Join(t.TempDir(), "jobs.sqlite"), true)
	target := workerTestTarget("owner/alpha", 1, sourceRepository)
	next := target
	next.HeadSHA = strings.Repeat("e", 40)
	cfg := workerSettings(t, db).Config
	cfg.PublishRepositories = []string{}
	cfg.RepositoryPolicies = map[string]RepositoryPolicy{target.Repository: {Rules: "Check lifecycle.", TestCommand: []string{"go", "test", "./pkg"}}}
	settings := configureWorker(t, db, cfg)
	github := &workerGitHub{targets: []Target{target}}
	service := newService(ctx, func() {}, db, github, connectedCLI{}, nil)
	vm := &evidenceVM{}
	service.vm = vm
	now := time.Now()
	service.scan(ctx, settings, now)
	service.runner = duringReview(func() {
		github.targets = []Target{next}
		service.scan(ctx, settings, now)
	})
	if err := service.processNext(ctx, settings, now); err != nil {
		t.Fatal(err)
	}
	if err := service.advanceEvidence(ctx, "test", now.Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	old := workerJob(t, db, target, "stale")
	if old.Evidence.Review.Status != "completed" || len(old.Evidence.Review.Messages) != 3 || len(old.Findings) != 1 || len(vm.keys) != 0 || old.Evidence.Tests[0].Status != "canceled" {
		t.Fatalf("incorrect supersession: %+v", old)
	}
	workerJob(t, db, next, "queued")
}

func TestAnalysisFinishingAfterBaseChangeKeepsItsOriginalComparison(t *testing.T) {
	ctx := t.Context()
	db := testReviewStore(t, filepath.Join(t.TempDir(), "jobs.sqlite"), true)
	first := workerTestTarget("owner/alpha", 1, sourceRepository)
	next := first
	next.BaseSHA = strings.Repeat("e", 40)
	current := first
	settings := workerSettings(t, db)
	g := &workerGitHub{
		current: func(Target) (Target, error) { return current, nil },
		merge:   func(t Target) (string, error) { return t.BaseSHA, nil },
		targets: []Target{first},
	}
	s := newService(ctx, func() {}, db, g, connectedCLI{}, nil)
	s.runner = duringReview(func() {
		current = next
		if selected, err := s.ReviewLatest(ctx, latestReviewRef(first, settings.Revision)); err != nil || selected.BaseSHA != next.BaseSHA {
			t.Fatalf("new base was not selected while analysis was running: %+v, %v", selected, err)
		}
	})
	now := time.Now()
	s.scan(ctx, settings, now)
	if err := s.processNext(ctx, settings, now); err != nil {
		t.Fatal(err)
	}
	prior, err := db.InboxJob(ctx, first, nil)
	if err != nil || prior.Job.Status != "stale" || prior.Job.Evidence == nil || prior.Job.Evidence.Review.Status != "completed" || len(prior.Job.Candidates) != 1 {
		t.Fatalf("late result lost its original comparison: %+v, %v", prior.Job, err)
	}
	if queued := workerJob(t, db, next, "queued"); queued.Evidence != nil || len(queued.Findings) != 0 {
		t.Fatalf("late result crossed to the new comparison: %+v", queued)
	}
	current = first
	if selected, err := s.ReviewLatest(ctx, latestReviewRef(next, settings.Revision)); err != nil || selected.BaseSHA != first.BaseSHA || selected.Status != "analyzed" {
		t.Fatalf("the original completed result could not be reused: %+v, %v", selected, err)
	}
}
