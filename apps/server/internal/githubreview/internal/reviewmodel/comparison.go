package reviewmodel

import (
	"encoding/json"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/cofy-x/axv/apps/server/internal/compute"
)

var ComparisonRequestID = regexp.MustCompile(`^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$`)

type ComparisonLeg struct {
	TargetSHA string `json:"targetSha"`
	VMTestAttempt
}

type CandidateComparison struct {
	ScenarioID   string            `json:"scenarioId,omitempty"`
	ID           string            `json:"id"`
	CandidateID  string            `json:"candidateId"`
	Account      string            `json:"account"`
	Repository   string            `json:"repository"`
	Number       int               `json:"number"`
	BaseSHA      string            `json:"baseSha"`
	MergeBaseSHA string            `json:"mergeBaseSha"`
	HeadSHA      string            `json:"headSha"`
	Runtime      ComparisonRuntime `json:"runtime"`
	Assertion    string            `json:"assertion,omitempty"`
	Status       string            `json:"status"`
	Outcome      string            `json:"outcome,omitempty"`
	Error        string            `json:"error,omitempty"`
	Baseline     ComparisonLeg     `json:"baseline"`
	Head         ComparisonLeg     `json:"head"`
	CreatedAt    time.Time         `json:"createdAt"`
	UpdatedAt    time.Time         `json:"updatedAt"`
	Version      int               `json:"-"`
}

type ComparisonRequest struct {
	RetryRequest
	Account, CandidateID, RequestID, RuntimeID, Assertion string
}

func (q ComparisonRequest) ValidComparison() bool {
	if !q.Valid() || !AccountName.MatchString(q.Account) || !CandidateIDPattern.MatchString(q.CandidateID) || !ComparisonRequestID.MatchString(q.RequestID) || !TestProfileID.MatchString(q.RuntimeID) {
		return false
	}
	return ValidComparisonAssertion(q.Assertion)
}

type ApproveScenarioRequest struct {
	RetryRequest
	Account, CandidateID, ComparisonID, Name string
	Enable                                   bool
}

func ValidComparisonAssertion(assertion string) bool {
	return utf8.ValidString(assertion) && len(assertion) <= 8192 && strings.TrimSpace(assertion) != "" && strings.IndexFunc(assertion, func(r rune) bool { return unicode.IsControl(r) && r != '\t' && r != '\r' && r != '\n' }) < 0
}

func ComparisonEligible(j Job) bool {
	return (j.Status == "analyzed" || j.Status == "published" || j.Status == "clean") && j.Evidence != nil && j.EvidenceKey != "" && CommitSHA.MatchString(j.MergeBaseSHA)
}

func NewCandidateComparison(j Job, candidateID, id string, runtime ComparisonRuntime, assertion string, now time.Time) CandidateComparison {
	leg := func(sha string) ComparisonLeg {
		return ComparisonLeg{TargetSHA: sha, VMTestAttempt: VMTestAttempt{Status: "queued", UpdatedAt: now}}
	}
	return CandidateComparison{ID: id, CandidateID: candidateID, Account: j.Account, Repository: j.Repository, Number: j.Number, BaseSHA: j.BaseSHA, MergeBaseSHA: j.MergeBaseSHA, HeadSHA: j.HeadSHA,
		Runtime: runtime, Assertion: assertion, CreatedAt: now, UpdatedAt: now, Status: "queued", Baseline: leg(j.MergeBaseSHA), Head: leg(j.HeadSHA)}
}

func CompleteComparisonBinding(b *compute.ProjectBinding) bool {
	return b != nil && b.HostID != "" && b.ProjectID != "" && b.MachineID != "" && b.BootID != "" && b.InstanceID != ""
}

func NeedsAutomaticComparisonCheckout(run CandidateComparison) bool {
	if PendingComparisonLeg(run.Baseline) {
		return run.Baseline.TaskID == ""
	}
	return PendingComparisonLeg(run.Head) && run.Head.TaskID == ""
}

func PendingComparisonLeg(leg ComparisonLeg) bool {
	return leg.Status == "queued" || leg.Status == "running"
}

func ComparisonLegKey(run *CandidateComparison, side string) string {
	return ReviewDigest("candidate-comparison", run.Account, run.Repository, run.Number, run.CandidateID, run.ID, side)
}

func FinishComparison(run *CandidateComparison) {
	run.Outcome = "inconclusive"
	b, h := run.Baseline, run.Head
	if b.Status == "canceled" || h.Status == "canceled" {
		run.Status = "canceled"
		return
	}
	run.Status = "error"
	if (b.Status != "passed" && b.Status != "failed") || (h.Status != "passed" && h.Status != "failed") {
		if run.Error == "" {
			run.Error = "The VM could not complete both assertions."
		}
		return
	}
	if !CompleteComparisonBinding(b.Binding) || !CompleteComparisonBinding(h.Binding) || *b.Binding != *h.Binding ||
		b.TaskID == "" || h.TaskID == "" || b.AttemptID == "" || h.AttemptID == "" || b.TaskID == h.TaskID ||
		b.CheckoutSHA != run.MergeBaseSHA || h.CheckoutSHA != run.HeadSHA || b.TargetSHA != b.CheckoutSHA || h.TargetSHA != h.CheckoutSHA {
		run.Error = "The two original guest checkouts and their common VM binding could not be verified."
		return
	}
	run.Status, run.Error = "completed", ""
	switch {
	case b.Status == "passed" && h.Status == "passed":
		run.Outcome = "both_passed"
	case b.Status == "failed" && h.Status == "failed":
		run.Outcome = "both_failed"
	case h.Status == "failed":
		run.Outcome = "head_only_failed"
	default:
		run.Outcome = "baseline_only_failed"
	}
}

func ScenarioFindingSide(side string) string {
	if side == "base" {
		return "base"
	}
	return "head"
}

func ScenarioFindingKey(f Finding) string {
	f.Side = ScenarioFindingSide(f.Side)
	return FindingMatch(f)
}

func FindScenarioCandidate(j Job, id string) *Candidate {
	for i := range j.Candidates {
		if j.Candidates[i].ID == id {
			return &j.Candidates[i]
		}
	}
	return nil
}

func ScenarioRuntimeMatches(policy RepositoryPolicy, original ComparisonRuntime) bool {
	runtime, ok := policy.ComparisonRuntime(original.ID)
	return ok && runtime.Name == original.Name && slices.Equal(runtime.Command, original.Command)
}

func ExactScenarioJob(j Job) bool {
	return j.Target.Valid() && ComparisonEligible(j) && (j.EquivalentBaseSHA == "" || j.EquivalentBaseSHA == j.BaseSHA) &&
		(j.ObservedBaseSHA == "" || j.ObservedBaseSHA == j.BaseSHA)
}

func ComparisonPairMatches(j Job, run CandidateComparison) bool {
	return strings.EqualFold(j.Account, run.Account) && strings.EqualFold(j.Repository, run.Repository) && j.Number == run.Number &&
		j.BaseSHA == run.BaseSHA && j.HeadSHA == run.HeadSHA && j.MergeBaseSHA == run.MergeBaseSHA
}

func VerifiedScenarioDifferential(run CandidateComparison) bool {
	if run.Status != "completed" || run.Outcome != "head_only_failed" {
		return false
	}
	verified := run
	FinishComparison(&verified)
	return verified.Status == "completed" && verified.Outcome == "head_only_failed" &&
		VerifiedVMAssertion(run.Baseline.VMTestAttempt) && VerifiedVMAssertion(run.Head.VMTestAttempt) &&
		run.Baseline.Binding.VolumeID != "" && run.Baseline.Binding.VolumeRevision > 0 && run.Baseline.Binding.ProjectRevision > 0
}

func CandidateScenario(j Job, c Candidate, policy RepositoryPolicy, approved []ApprovedScenario) (*ApprovedScenario, string) {
	if !policy.AutoCandidateValidation || c.OriginID != "" || (c.Status != "pending" && c.Status != "confirmed") {
		return nil, ""
	}
	var selected *ApprovedScenario
	for i := range approved {
		v := &approved[i]
		if !ClaimsScenario(c.Finding, *v) || (c.Status == "confirmed" && v.Source.CandidateID != c.ID) {
			continue
		}
		if selected != nil {
			return nil, "More than one approved scenario matches this candidate. Choose the intended assertion."
		}
		selected = v
	}
	if selected == nil {
		if c.Status == "pending" {
			if c.VerificationScenarioID != "" {
				return nil, "The suggested scenario is unavailable for this repository, path or diff side. Choose an approved test for this finding."
			}
			return nil, "No approved scenario matches this candidate's path, title and diff side. Choose a test and confirm its assertion."
		}
		return nil, ""
	}
	for _, other := range approved {
		if other.ID != selected.ID && other.MatchKey == selected.MatchKey {
			return nil, "More than one approved scenario matches this candidate. Choose the intended assertion."
		}
	}
	for _, other := range j.Candidates {
		if other.ID != c.ID && ClaimsScenario(other.Finding, *selected) {
			return nil, "More than one candidate claims this approved scenario. Choose which one the test addresses."
		}
	}
	if !ExactScenarioJob(j) || !CommitSHA.MatchString(CommentDraftAnchor(j, c.Finding)) {
		return nil, "The comparison or candidate location is unverified. Review the latest commits first."
	}
	if !ScenarioRuntimeMatches(policy, selected.Source.Runtime) || !ValidComparisonAssertion(selected.Source.Assertion) || !VerifiedScenarioDifferential(selected.Source) {
		return nil, "The saved runtime or approved receipt changed. Select a verified scenario using the current runtime."
	}
	return selected, ""
}

func ClaimsScenario(f Finding, scenario ApprovedScenario) bool {
	if f.VerificationScenarioID != "" {
		side := f.Side
		if side == "" {
			side = "head"
		}
		return f.VerificationScenarioID == scenario.ID && f.Path == scenario.Path && side == scenario.Side
	}
	return ScenarioFindingKey(f) == scenario.MatchKey
}

// ScenarioClaimSQL filters claimants from the same immutable review using explicit references or legacy title matching.
func ScenarioClaimSQL(alias string) string {
	ref := "COALESCE(json_extract(" + alias + ".finding,'$.verificationScenarioId'),'')"
	side := "COALESCE(NULLIF(json_extract(" + alias + ".finding,'$.side'),''),'head')"
	return "((" + ref + "='' AND " + alias + ".match_key IN (?3,?4)) OR (" + ref + "<>'' AND " + ref + "=?6 AND json_extract(" + alias + ".finding,'$.path')=?7 AND " + side + "=?8))"
}

func AnnotateCandidateValidations(jobs []Job, cfg *Config, byRepo map[string][]ApprovedScenario, vmReady func(string) bool) {
	for _, repository := range cfg.Repositories {
		approved := byRepo[strings.ToLower(repository)]
		if len(approved) == 0 {
			continue
		}
		policy := cfg.Policy(repository)
		for _, scenario := range approved {
			policy.ComparisonScenarios = append(policy.ComparisonScenarios, scenario.ComparisonScenario)
		}
		cfg.RepositoryPolicies[repository] = policy
	}
	AnnotateReviewJobs(jobs, *cfg, byRepo, vmReady)
}

func AnnotateReviewJobs(jobs []Job, cfg Config, byRepo map[string][]ApprovedScenario, vmReady func(string) bool) {
	for i := range jobs {
		j := &jobs[i]
		policy := cfg.Policy(j.Repository)
		approved := byRepo[strings.ToLower(j.Repository)]
		ready := vmReady != nil && vmReady(j.Repository)
		for n := range j.Candidates {
			c := &j.Candidates[n]
			if c.AutoValidation != nil {
				switch {
				case (c.AutoValidation.State == "queued" || c.AutoValidation.State == "running") && !policy.AutoCandidateValidation:
					c.AutoValidation.State = "needs_review"
					c.AutoValidation.Reason = "Automatic validation is disabled. Review the retained comparison before deciding whether to run again."
				case (c.AutoValidation.State == "queued" || c.AutoValidation.State == "running") && c.Status != "pending":
					c.AutoValidation.State = "needs_review"
					c.AutoValidation.Reason = "The candidate's assessment changed. Review the retained comparison before deciding whether to run again."
				case c.AutoValidation.State == "verified" && policy.AutoCandidateValidation:
					scenario, reason := CandidateScenario(*j, *c, policy, approved)
					if scenario == nil && reason != "" {
						c.AutoValidation.State = "needs_review"
						c.AutoValidation.Reason = reason
						c.AutoValidation.Suggestion = nil
					}
				}
				continue
			}
			if j.Status == "stale" {
				continue
			}
			scenario, reason := CandidateScenario(*j, *c, policy, approved)
			if scenario == nil {
				if reason != "" {
					c.AutoValidation = &CandidateAutoValidation{State: "needs_review", Reason: reason}
				}
				continue
			}
			v := &CandidateAutoValidation{State: "queued", Reason: "Waiting to verify the current commits and VM binding.", ScenarioID: scenario.ID, ScenarioName: scenario.Name}
			if !ready {
				v.State, v.Reason = "needs_review", "Connect the dedicated review VM before using the approved scenario."
			} else if slices.ContainsFunc(c.Comparisons, func(run CandidateComparison) bool { return run.Status == "running" || run.Status == "queued" }) {
				v.State, v.Reason = "running", "The existing comparison is still running. Automatic validation will look at its original receipt when it finishes."
			}
			c.AutoValidation = v
		}
	}
}

func SameValidation(a, b *CandidateAutoValidation) bool {
	if a == nil || b == nil {
		return a == b
	}
	return a.State == b.State && a.ScenarioID == b.ScenarioID && a.ComparisonID == b.ComparisonID
}

func SourceMatchesRun(source, run CandidateComparison) bool {
	return source.Assertion == run.Assertion && source.Runtime.ID == run.Runtime.ID && source.Runtime.Name == run.Runtime.Name && slices.Equal(source.Runtime.Command, run.Runtime.Command)
}

func IncludedValidationComparison(jsonSummary string, c *CandidateOccurrence) error {
	if jsonSummary == "" || c.AutoValidation == nil || c.AutoValidation.ComparisonID == "" || slices.ContainsFunc(c.Comparisons, func(run CandidateComparison) bool { return run.ID == c.AutoValidation.ComparisonID }) {
		return nil
	}
	var run CandidateComparison
	if err := json.Unmarshal([]byte(jsonSummary), &run); err != nil {
		return err
	}
	c.Comparisons = append(c.Comparisons, run)
	return nil
}

func ValidationReviewReason(run CandidateComparison) string {
	switch run.Outcome {
	case "both_passed":
		return "The assertion passed on both commits. Decide whether it exercises the reported behavior."
	case "both_failed":
		return "The assertion failed on both commits. Check the assertion and determine whether the behavior predates the PR."
	case "baseline_only_failed":
		return "Only the common ancestor failed. Check whether the assertion represents the reported regression."
	default:
		return "A verified PR-head-only failure is missing. Inspect the original checkouts, execution exits and VM receipts before deciding."
	}
}

func InboxHasQuickTest(policy RepositoryPolicy) bool {
	return len(policy.TestCommand) != 0 || len(policy.TestProfiles) != 0
}

type InboxStage string

func (s InboxStage) Active() bool {
	switch s {
	case "queued", "running", "reviewing", "publishing", "pending":
		return true
	}
	return false
}

func (s InboxStage) Attention() bool {
	switch s {
	case "completed", "passed", "empty", "not_applicable", "not_configured", "not_run":
		return false
	}
	return !s.Active()
}

func InboxJobStages(job Job, configured RepositoryPolicy) (review, checks, test InboxStage) {
	review, checks, test = "missing", "missing", "not_configured"
	switch job.Status {
	case "queued", "reviewing":
		review, checks = InboxStage(job.Status), "pending"
	case "failed":
		review = "failed"
	}
	expectsTest := InboxHasQuickTest(configured)
	if ev := job.Evidence; ev != nil {
		expectsTest = expectsTest || InboxHasQuickTest(ev.Policy)
		if ev.Review.Status != "" {
			review = InboxStage(ev.Review.Status)
		}
		if ev.Checks.Status != "" {
			checks = InboxStage(ev.Checks.Status)
		}
		if ev.Checks.RefreshErrorAt != nil {
			checks = "error"
		}
		if n := len(ev.Tests); n > 0 {
			a := ev.Tests[n-1]
			switch {
			case a.SelectionBaseSHA != "" && a.SelectionBaseSHA != job.BaseSHA:
				test = "stale"
			case a.Status == "passed" && a.CheckoutSHA == "":
				test = "missing"
			case a.Status == "passed" && a.CheckoutSHA != job.HeadSHA:
				test = "error"
			default:
				test = InboxStage(a.Status)
			}
			return review, checks, test
		}
	}
	if expectsTest {
		test = "missing"
		if job.Status == "queued" || job.Status == "reviewing" {
			test = "pending"
		}
	}
	return review, checks, test
}

type InboxEntry struct {
	Job          Job
	RowID        int64
	StaleBlocker bool
}

func InboxGroup(entry InboxEntry, configured RepositoryPolicy, view InboxView) string {
	job := entry.Job
	if job.Status == "stale" {
		switch {
		case entry.StaleBlocker && view == InboxAction:
			return "action"
		case !entry.StaleBlocker && view == InboxHistory:
			return "earlier"
		}
		return ""
	}
	var draft, pending, manual, autoRunning, comparisonActive, comparisonIssue bool
	for _, list := range [][]Candidate{job.Candidates, job.Followups} {
		for _, candidate := range list {
			if d := candidate.CommentDraft; d != nil && !d.Stale && d.ReviewedAt == nil {
				draft = true
			}
			validation := candidate.AutoValidation
			running := validation != nil && (validation.State == "queued" || validation.State == "running")
			autoRunning = autoRunning || running
			if candidate.Status == "pending" && !running {
				pending = true
				manual = manual || validation == nil || validation.State != "verified" || validation.Suggestion == nil
			}
			if n := len(candidate.Comparisons); n > 0 {
				run := candidate.Comparisons[n-1]
				comparisonActive = comparisonActive || run.Status == "queued" || run.Status == "running"
				comparisonIssue = comparisonIssue || run.Status != "completed" || run.Outcome == "inconclusive"
			}
		}
	}
	review, checks, test := InboxJobStages(job, configured)
	needsEvidence := len(job.Candidates)+len(job.Followups) == 0 || manual
	action := draft || pending || (comparisonIssue && !comparisonActive)
	for _, stage := range []InboxStage{review, checks, test} {
		if stage.Attention() && (stage != "missing" || needsEvidence && job.Evidence != nil) {
			action = true
		}
	}
	action = action || review == "missing" && needsEvidence
	active := autoRunning || comparisonActive || review.Active() || checks.Active() || test.Active()
	switch {
	case view == InboxAction && action:
		return "action"
	case view == InboxActive && active:
		return "active"
	case view == InboxHistory && !action && !active:
		return "recent"
	}
	return ""
}
