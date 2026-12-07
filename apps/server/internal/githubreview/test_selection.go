package githubreview

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/githubreview/internal/reviewmodel"
)

// The provider checks an immutable Git tree. Transport and authentication
// failures are errors; neither can prove that an entry is absent.
type testEntryProvider interface {
	TestEntryCheck(context.Context, string, Target) (testEntryCheck, error)
}
type testChangeProvider interface {
	ChangedTestPaths(context.Context, string, Target) ([]string, error)
}

func (s *Service) selectTest(ctx context.Context, job Job, policy RepositoryPolicy, a *VMTestAttempt) error {
	profiles := policy.TestProfiles
	legacy := len(profiles) == 0
	if legacy {
		if a.EntryPath == "" {
			return nil
		}
		profiles = []TestProfile{{EntryPath: a.EntryPath, Command: a.Command}}
	}
	head := job.HeadSHA[:12]
	var check testEntryCheck
	var changes []string
	checkedChanges := false
	var reasons []string
	for _, profile := range profiles {
		if a.Selection == "manual" && profile.ID != a.TestID {
			continue
		}
		scope := ""
		if a.Selection != "manual" && len(profile.AppliesTo) > 0 {
			if !checkedChanges {
				provider, ok := s.github.(testChangeProvider)
				if !ok {
					return errors.New("Changed paths are unavailable for test selection.")
				}
				var err error
				changes, err = provider.ChangedTestPaths(ctx, job.Account, job.Target)
				if err != nil {
					return fmt.Errorf("Could not verify changes for test selection: %w", err)
				}
				checkedChanges = true
			}
			scope = reviewmodel.MatchedTestScope(profile.AppliesTo, changes)
			if scope == "" {
				reasons = append(reasons, profile.Name+" did not match the changed paths.")
				continue
			}
		}
		if check == nil {
			provider, ok := s.github.(testEntryProvider)
			if !ok {
				return errors.New("The test entry could not be checked at the PR head.")
			}
			var err error
			check, err = provider.TestEntryCheck(ctx, job.Account, job.Target)
			if err != nil {
				return fmt.Errorf("Could not verify the test entry at %s: %w", head, err)
			}
		}
		exists, err := check(profile.EntryPath, legacy)
		if err != nil {
			return fmt.Errorf("Could not verify %s at %s: %w", profile.EntryPath, head, err)
		}
		if !exists {
			reasons = append(reasons, fmt.Sprintf("No matching entry %s at %s.", profile.EntryPath, head))
			continue
		}
		a.TestID, a.TestName, a.EntryPath, a.Command = profile.ID, profile.Name, profile.EntryPath, profile.Command
		if scope != "" {
			reasons = append(reasons, "Changes matched "+scope+".")
		}
		reasons = append(reasons, fmt.Sprintf("Selected %s at %s.", profile.EntryPath, head))
		a.SelectionReason = strings.Join(reasons, " ")
		return nil
	}
	a.Status = "not_applicable"
	a.SelectionReason = strings.Join(reasons, " ")
	return nil
}

// reuseHeadOnlyTest shares a verified result after a base change when a test was selected only from head.
// A queued review never submits or polls the original task itself.
func (s *Service) reuseHeadOnlyTest(ctx context.Context, job Job, attempt VMTestAttempt) (VMTestAttempt, bool, error) {
	vm, ok := s.vmForRepository(job.Repository).(scenarioBindingProvider)
	if !ok || usesChangedPaths(job.Evidence.Policy) {
		return attempt, false, nil
	}
	prior, err := s.store.PriorHeadTests(ctx, job, attempt)
	if err != nil || len(prior) == 0 {
		return attempt, false, err
	}
	check, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	binding, err := vm.CurrentReviewBinding(check)
	if err != nil {
		return attempt, false, nil
	}
	pending := false
	for _, old := range prior {
		if old.Binding == nil || *old.Binding != binding {
			continue
		}
		if old.Status == "running" && (old.RequestID != "" || old.TaskID != "") {
			pending = true
			continue
		}
		if old.CheckoutSHA != job.HeadSHA || old.TaskID == "" || old.AttemptID == "" ||
			old.ProjectID != binding.ProjectID || old.VMID != binding.MachineID || !verifiedVMAssertion(old) {
			continue
		}
		old.ReusedFrom = &QuickTestOrigin{BaseSHA: old.ReceiptBaseSHA, Attempt: old.Attempt}
		old.SelectionBaseSHA = attempt.SelectionBaseSHA
		return old, true, nil
	}
	if pending {
		attempt.Status = "running"
	}
	return attempt, pending, nil
}

func lastQuickTestAttempt(tests []VMTestAttempt) (number int, idle bool) {
	for _, test := range tests {
		if test.Status == "queued" || test.Status == "running" {
			return 0, false
		}
		number = max(number, test.Attempt)
	}
	return number, true
}

func matchingQuickTest(t VMTestAttempt, policy RepositoryPolicy, baseSHA string) (TestProfile, bool) {
	if len(policy.TestProfiles) == 0 {
		profile := TestProfile{Name: "Repository quick test command", EntryPath: legacyTestEntry(policy.TestCommand), Command: policy.TestCommand}
		return profile, len(profile.Command) > 0 && t.TestID == "" && t.PlanHash == "" && t.ReceiptBaseSHA == baseSHA && t.EntryPath == profile.EntryPath && slices.Equal(t.Command, profile.Command)
	}
	if t.SelectionBaseSHA != baseSHA || !t.MatchesPolicy(policy, t.Command) {
		return TestProfile{}, false
	}
	for _, profile := range policy.TestProfiles {
		if t.TestID == profile.ID && t.EntryPath == profile.EntryPath && slices.Equal(t.Command, profile.Command) {
			return profile, true
		}
	}
	return TestProfile{}, false
}

func reusableQuickTest(t VMTestAttempt, j Job, vm ComputeVMTests) bool {
	binding := t.Binding
	if t.ReceiptBaseSHA != "" && t.ReceiptBaseSHA != j.BaseSHA {
		return false
	}
	if t.CheckoutSHA != j.HeadSHA || t.TaskID == "" || t.AttemptID == "" || t.Error != "" || binding == nil ||
		binding.HostID != vm.HostID || binding.ProjectID != vm.ProjectID || binding.MachineID != vm.MachineID ||
		t.ProjectID != binding.ProjectID || t.VMID != binding.MachineID || binding.ProjectRevision < 1 ||
		binding.VolumeID == "" || binding.VolumeRevision < 1 || binding.BootID == "" || binding.InstanceID == "" ||
		!verifiedVMAssertion(t) {
		return false
	}
	return true
}

// quickTestEvidenceRank gives candidates a ranking signal based on linked and compared evidence.
func quickTestEvidenceRank(j Job) map[string]int {
	ranks := map[string]int{}
	for _, candidates := range [][]Candidate{j.Candidates, j.Followups} {
		for _, candidate := range candidates {
			if candidate.Status != "pending" && candidate.Status != "confirmed" {
				continue
			}
			rank := 3
			for _, comparison := range candidate.Comparisons {
				if comparison.BaseSHA == j.BaseSHA && comparison.HeadSHA == j.HeadSHA && comparison.Status == "completed" && comparison.Outcome != "" && comparison.Outcome != "inconclusive" {
					rank = 4
					break
				}
			}
			for _, evidence := range candidate.Evidence {
				if evidence.Kind == "test" {
					ranks[evidence.ID] = max(ranks[evidence.ID], rank)
				}
			}
		}
	}
	return ranks
}

func needsQuickTestEvidence(j Job, policy RepositoryPolicy, vm ComputeVMTests) bool {
	checks := j.Evidence.Checks
	if checks.RefreshErrorAt != nil || checks.Status == "" || checks.Status == "error" || checks.Status == "failed" {
		return true
	}
	for _, candidates := range [][]Candidate{j.Candidates, j.Followups} {
		for _, candidate := range candidates {
			if n := len(candidate.Comparisons); n > 0 {
				latest := candidate.Comparisons[n-1]
				if latest.Status == "error" || latest.Status == "canceled" || latest.Outcome == "inconclusive" {
					return true
				}
			}
		}
	}
	tests := j.Evidence.Tests
	if len(tests) == 0 {
		return true
	}
	latest := tests[len(tests)-1]
	if latest.Status == "not_applicable" {
		return (latest.SelectionBaseSHA != "" && latest.SelectionBaseSHA != j.BaseSHA) || !latest.MatchesPolicy(policy, latest.Command)
	}
	if latest.Status != "passed" || latest.CheckoutSHA != j.HeadSHA {
		return true
	}
	if latest.Binding != nil && (latest.Binding.HostID != vm.HostID || latest.Binding.MachineID != vm.MachineID || latest.Binding.ProjectID != vm.ProjectID) {
		return true
	}
	if len(policy.TestProfiles) == 0 {
		return latest.TestID != "" || !slices.Equal(latest.Command, policy.TestCommand)
	}
	_, matches := matchingQuickTest(latest, policy, j.BaseSHA)
	return !matches
}

func recommendQuickTest(j Job, saved savedSettings, vm ComputeVMTests) *QuickTestRecommendation {
	if j.Evidence == nil || j.EvidenceKey == "" || j.Account == "" || !strings.EqualFold(j.Account, saved.Account) || !saved.Watches(j.Repository) ||
		(j.ObservedBaseSHA != "" && j.ObservedBaseSHA != j.BaseSHA) || (j.EquivalentBaseSHA != "" && j.EquivalentBaseSHA != j.BaseSHA) ||
		!j.Target.Valid() || (j.Status != "analyzed" && j.Status != "clean" && j.Status != "published") || vm.HostID == "" || vm.MachineID == "" || vm.ProjectID == "" {
		return nil
	}
	policy := saved.Policy(j.Repository)
	if len(policy.TestProfiles) == 0 && len(policy.TestCommand) == 0 {
		return nil
	}
	tests := j.Evidence.Tests
	latest, idle := lastQuickTestAttempt(tests)
	if !idle {
		return nil
	}
	rec := QuickTestRecommendation{Status: "run", BaseSHA: j.BaseSHA, HeadSHA: j.HeadSHA, LatestAttempt: latest}
	var selected TestProfile
	selectedRank := 0
	linked := quickTestEvidenceRank(j)
	unavailable := map[string]bool{}
	for i := len(tests) - 1; i >= 0; i-- {
		test := tests[i]
		profile, ok := matchingQuickTest(test, policy, j.BaseSHA)
		if !ok || unavailable[profile.ID] {
			continue
		}
		if test.Status == "not_applicable" {
			unavailable[profile.ID] = true
			continue
		}
		if test.TaskID == "" || (test.Status != "passed" && test.Status != "failed" && test.Status != "error") {
			continue
		}
		rank := linked[quickTestEvidence(j, test, test.CheckoutSHA).ID]
		if test.CheckoutSHA == "" {
			// Earlier assessment snapshots could identify an attempt by its target.
			// The link is a relevance hint only. Reuse still requires recorded checkout.
			rank = max(rank, linked[quickTestEvidence(j, test, j.HeadSHA).ID])
		}
		if test.Selection == "automatic" {
			rank = max(rank, 2)
		} else if test.Selection == "manual" {
			rank = max(rank, 1)
		}
		if rank <= selectedRank {
			continue
		}
		selectedRank, selected = rank, profile
		if rank >= 3 {
			rec.Reason = fmt.Sprintf("A candidate links to this configured test in attempt %d.", test.Attempt)
		} else if test.Selection == "automatic" {
			rec.Reason = fmt.Sprintf("Repository rules selected this test for these commits in attempt %d.", test.Attempt)
		} else {
			rec.Reason = fmt.Sprintf("This configured test was selected for these commits in attempt %d.", test.Attempt)
		}
	}
	if selectedRank == 0 {
		if len(policy.TestProfiles) == 0 {
			selected = TestProfile{Name: "Repository quick test command", EntryPath: legacyTestEntry(policy.TestCommand), Command: policy.TestCommand}
			rec.Reason = "The repository configures this command for its quick test."
		} else {
			for i := len(tests) - 1; i >= 0; i-- {
				test := tests[i]
				if test.Selection == "automatic" && test.PlanHash == reviewDigest(policy.TestProfiles) && test.SelectionBaseSHA == j.BaseSHA {
					if test.Status == "not_applicable" {
						return nil
					}
					break
				}
			}
			if len(policy.TestProfiles) == 1 && len(policy.TestProfiles[0].AppliesTo) == 0 {
				selected = policy.TestProfiles[0]
				rec.Reason = "This is the single configured test. AXV will check its required file at the PR head."
			} else {
				selected.Name = "Automatic repository test"
				rec.Reason = "The saved repository rules will check changed paths and required files before starting a test."
			}
		}
	}
	if selected.ID != "" || len(policy.TestProfiles) == 0 {
		for i := len(tests) - 1; i >= 0; i-- {
			test := tests[i]
			profile, matches := matchingQuickTest(test, policy, j.BaseSHA)
			if !matches || profile.ID != selected.ID {
				continue
			}
			if test.Status == "not_applicable" {
				return nil
			}
			if reusableQuickTest(test, j, vm) {
				rec.Status, rec.ReusableAttempt, rec.ReusableStatus = "reuse", test.Attempt, test.Status
				rec.Reason += fmt.Sprintf(" Attempt %d already verified the same commits and saved test in the configured VM scope.", test.Attempt)
			} else {
				rec.Reason += " There is no reusable execution receipt for this test and these commits."
			}
			break
		}
	}
	if rec.Status == "run" && !needsQuickTestEvidence(j, policy, vm) {
		return nil
	}
	rec.TestID, rec.TestName, rec.EntryPath, rec.Command = selected.ID, selected.Name, selected.EntryPath, selected.Command
	rec.ID = reviewDigest(strings.ToLower(j.Account), strings.ToLower(j.Repository), j.Number, j.BaseSHA, j.HeadSHA, j.EvidenceKey, saved.Revision, vm.HostID, vm.MachineID, vm.ProjectID, rec)
	return &rec
}

func (s *Service) ConfirmQuickTest(ctx context.Context, req RetryRequest, recommendationID string) error {
	if !req.Valid() || !candidateIDPattern.MatchString(recommendationID) {
		return ErrInvalid
	}
	vm, ok := s.vmForRepository(req.Repository).(ComputeVMTests)
	if !ok || !vm.ComparisonReady() {
		return ErrRetryStale
	}
	recommend := func(j Job, saved savedSettings) *QuickTestRecommendation {
		return recommendQuickTest(j, saved, vm)
	}
	job, saved, err := s.store.PrepareQuickTestConfirm(ctx, req, recommendationID, recommend)
	if err != nil {
		return err
	}
	check, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	current, err := s.github.Current(check, job.Target, saved.Account)
	if err != nil {
		return err
	}
	if current.BaseSHA != job.BaseSHA || !matchesJob(saved.Config, job, current) {
		return ErrRetryStale
	}
	return s.store.CommitQuickTestConfirm(ctx, req, recommendationID, recommend)
}
