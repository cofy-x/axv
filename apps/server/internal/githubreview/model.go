// Package githubreview schedules local Codex reviews of GitHub pull requests.
package githubreview

import (
	"errors"
	"strings"
	"time"
	"unicode"

	"github.com/cofy-x/axv/apps/server/internal/githubreview/internal/auth"
	"github.com/cofy-x/axv/apps/server/internal/githubreview/internal/codexrunner"
	"github.com/cofy-x/axv/apps/server/internal/githubreview/internal/ghcli"
	"github.com/cofy-x/axv/apps/server/internal/githubreview/internal/reviewmodel"
)

const (
	sourceRepository           = reviewmodel.SourceRepository
	sourceRequested            = reviewmodel.SourceRequested
	unrecognizedReviewScenario = reviewmodel.UnrecognizedReviewScenario
)

var (
	ErrInvalid             = reviewmodel.ErrInvalid
	ErrConflict            = errors.New("review settings changed; reload them before saving")
	ErrInactive            = errors.New("connect GitHub and Codex and enable polling first")
	ErrDailyLimit          = errors.New("the daily review limit has been reached")
	ErrRetryStale          = errors.New("this pull request version is no longer available to retry")
	ErrGitHubLoginRequired = ghcli.ErrGitHubLoginRequired
	ErrGitHubAccountChange = ghcli.ErrGitHubAccountChange
	ErrGitHubRateLimited   = ghcli.ErrGitHubRateLimited
	ErrGitHubForbidden     = ghcli.ErrGitHubForbidden
	ErrGitHubNotFound      = ghcli.ErrGitHubNotFound
	ErrCodexUsageLimited   = codexrunner.ErrCodexUsageLimited
	ErrCodexTransient      = codexrunner.ErrCodexTransient
	repoName               = reviewmodel.RepoName
	commitSHA              = reviewmodel.CommitSHA
	githubAccountPattern   = reviewmodel.AccountName
	validRepository        = reviewmodel.ValidRepository
	validReviewPath        = reviewmodel.ValidReviewPath
	validTestPath          = reviewmodel.ValidTestPath
	targetKey              = reviewmodel.TargetKey
	checksStatus           = ghcli.ChecksStatus
)

type (
	Target              = reviewmodel.Target
	Finding             = reviewmodel.Finding
	CheckRun            = reviewmodel.CheckRun
	Checks              = reviewmodel.Checks
	AuthorContext       = reviewmodel.AuthorContext
	LoginAttempt        = reviewmodel.LoginAttempt
	Connection          = reviewmodel.Connection
	testEntryCheck      = reviewmodel.TestEntryCheck
	reviewScenarioOffer = reviewmodel.ReviewScenarioOffer
	GitHubCLI           = ghcli.Client
	CodexRunner         = codexrunner.Runner
	Auth                = auth.Manager
)

type RepositoryPolicy struct {
	AutoCandidateValidation bool                 `json:"autoCandidateValidation,omitempty"`
	ComparisonScenarios     []ComparisonScenario `json:"comparisonScenarios,omitempty"`
	ComparisonRuntimes      []ComparisonRuntime  `json:"comparisonRuntimes,omitempty"`
	TestProfiles            []TestProfile        `json:"testProfiles,omitempty"`
	Rules                   string               `json:"rules"`
	TestCommand             []string             `json:"testCommand"`
}

type Config struct {
	RepositoryPolicies  map[string]RepositoryPolicy `json:"repositoryPolicies"`
	RepositoryVMTargets map[string]ReviewVMTarget   `json:"repositoryVmTargets,omitempty"`
	Repositories        []string                    `json:"repositories"`
	PublishRepositories []string                    `json:"publishRepositories"`
	IntervalMinutes     int                         `json:"intervalMinutes"`
	DailyLimit          int                         `json:"dailyLimit"`
	Enabled             bool                        `json:"enabled"`
	WatchOnly           bool                        `json:"watchOnly,omitempty"`
	Revision            uint64                      `json:"revision"`
}

type Budget struct {
	Used     int       `json:"used"`
	ResetsAt time.Time `json:"resetsAt"`
}

type RetryRequest struct {
	Repository string `json:"repository"`
	Number     int    `json:"number"`
	BaseSHA    string `json:"baseSha"`
	HeadSHA    string `json:"headSha"`
	Revision   uint64 `json:"revision"`
}

type reviewPRRequest struct {
	Repository string `json:"repository"`
	Number     int    `json:"number"`
	Revision   uint64 `json:"revision"`
}

func (r reviewPRRequest) valid() bool {
	return validRepository(r.Repository) && r.Number > 0 && r.Revision > 0
}

type selectedReview struct {
	Repository string `json:"repository"`
	Number     int    `json:"number"`
	BaseSHA    string `json:"baseSha"`
	HeadSHA    string `json:"headSha"`
	Status     string `json:"status"`
}

type ReviewMessage struct {
	At   time.Time `json:"at"`
	Text string    `json:"text"`
}

type ReviewStage struct {
	AuthorContext *AuthorContext  `json:"authorContext,omitempty"`
	Messages      []ReviewMessage `json:"messages"`
	Status        string          `json:"status"`
	StartedAt     time.Time       `json:"startedAt"`
	UpdatedAt     time.Time       `json:"updatedAt"`
	Error         string          `json:"error,omitempty"`
}
type Evidence struct {
	Review ReviewStage      `json:"review"`
	Policy RepositoryPolicy `json:"policy"`
	Checks Checks           `json:"checks"`
	Tests  []VMTestAttempt  `json:"tests"`
}
type Job struct {
	InboxGroup              string                   `json:"inboxGroup,omitempty"`
	QueueReason             string                   `json:"queueReason,omitempty"`
	QuickTestRecommendation *QuickTestRecommendation `json:"quickTestRecommendation,omitempty"`
	Followups               []Candidate              `json:"followups,omitempty"`
	Candidates              []Candidate              `json:"candidates,omitempty"`
	PreviousCandidates      []CandidateOccurrence    `json:"previousCandidates,omitempty"`
	EvidenceOptions         []EvidenceItem           `json:"evidenceOptions,omitempty"`
	MergeBaseSHA            string                   `json:"mergeBaseSha,omitempty"`
	ObservedBaseSHA         string                   `json:"observedBaseSha,omitempty"`
	equivalentBaseSHA       string
	manualReview            bool
	Evidence                *Evidence `json:"evidence,omitempty"`
	Target
	Status      string    `json:"status"`
	Findings    []Finding `json:"findings,omitempty"`
	CommentURL  string    `json:"commentUrl,omitempty"`
	Error       string    `json:"error,omitempty"`
	UpdatedAt   time.Time `json:"updatedAt"`
	account     string
	evidenceKey string
	attempts    int
}

type DiscoveryStatus struct {
	Scanning      bool       `json:"scanning"`
	NextScanAt    *time.Time `json:"nextScanAt,omitempty"`
	LastSuccessAt *time.Time `json:"lastSuccessAt,omitempty"`
	Error         string     `json:"error,omitempty"`
}

type Snapshot struct {
	CanConfigure           bool                           `json:"canConfigure"`
	ReviewAccount          string                         `json:"reviewAccount"`
	ComparisonReady        bool                           `json:"comparisonReady"`
	RepositoryEnvironments map[string]ReviewVMEnvironment `json:"repositoryEnvironments,omitempty"`
	Config                 Config                         `json:"config"`
	Budget                 Budget                         `json:"budget"`
	GitHub                 Connection                     `json:"github"`
	Codex                  Connection                     `json:"codex"`
	Jobs                   []Job                          `json:"jobs"`
	HasJobs                bool                           `json:"hasJobs"`
	Discovery              DiscoveryStatus                `json:"discovery"`
	LastPollAt             *time.Time                     `json:"lastPollAt,omitempty"`
	Error                  string                         `json:"error,omitempty"`
}

func (r RetryRequest) valid() bool {
	target := Target{Repository: r.Repository, Number: r.Number, BaseSHA: r.BaseSHA, HeadSHA: r.HeadSHA}
	return r.Revision > 0 && target.Valid()
}

func (c Config) normalized() (Config, error) {
	if c.Repositories == nil || c.PublishRepositories == nil || len(c.Repositories) > 100 || len(c.PublishRepositories) != 0 ||
		c.IntervalMinutes < 1 || c.IntervalMinutes > 1440 || c.DailyLimit < 1 || c.DailyLimit > 1000 {
		return Config{}, ErrInvalid
	}
	repositories := make([]string, 0, len(c.Repositories))
	watched := make(map[string]string, len(c.Repositories))
	for _, value := range c.Repositories {
		repo := strings.TrimSpace(value)
		if !validRepository(repo) {
			return Config{}, ErrInvalid
		}
		key := strings.ToLower(repo)
		if _, exists := watched[key]; !exists {
			repositories = append(repositories, repo)
			watched[key] = repo
		}
	}
	policies := make(map[string]RepositoryPolicy, len(c.RepositoryPolicies))
	for key, policy := range c.RepositoryPolicies {
		name, ok := watched[strings.ToLower(key)]
		if !ok || !policy.valid() {
			return Config{}, ErrInvalid
		}
		if _, duplicate := policies[name]; duplicate {
			return Config{}, ErrInvalid
		}
		policy.Rules = strings.TrimSpace(policy.Rules)
		policy.TestProfiles = normalizeTestProfiles(policy.TestProfiles)
		// Approved scenarios belong to the connected account and are managed by
		// their own admission path. Settings only accept the opt-in switch.
		policy.ComparisonScenarios = nil
		if policy.TestCommand == nil {
			policy.TestCommand = []string{}
		}
		policies[name] = policy
	}
	vmTargets := make(map[string]ReviewVMTarget, len(c.RepositoryVMTargets))
	for key, target := range c.RepositoryVMTargets {
		name, ok := watched[strings.ToLower(key)]
		if !ok || !target.valid() {
			return Config{}, ErrInvalid
		}
		if _, duplicate := vmTargets[name]; duplicate {
			return Config{}, ErrInvalid
		}
		vmTargets[name] = target
	}
	c.RepositoryPolicies = policies
	if len(vmTargets) > 0 {
		c.RepositoryVMTargets = vmTargets
	} else {
		c.RepositoryVMTargets = nil
	}
	c.Repositories = repositories
	return c, nil
}

func (c Config) watches(repository string) bool {
	return hasRepository(c.Repositories, repository)
}

func (c Config) holdsOutsideReview(job Job) bool {
	return c.WatchOnly && job.Status == "queued" && !job.manualReview && !c.watches(job.Repository)
}

func describeReviewQueue(job *Job, config Config) {
	if config.holdsOutsideReview(*job) {
		job.QueueReason = "Waiting: outside watched repositories"
	}
}

func hasRepository(repositories []string, repository string) bool {
	for _, watched := range repositories {
		if strings.EqualFold(watched, repository) {
			return true
		}
	}
	return false
}

func (p RepositoryPolicy) valid() bool {
	if len(p.Rules) > 4096 || strings.IndexFunc(p.Rules, func(r rune) bool { return unicode.IsControl(r) && r != '\n' && r != '\t' && r != '\r' }) >= 0 || !validTestCommand(p.TestCommand) {
		return false
	}
	return validTestProfiles(p.TestProfiles) && validComparisonRuntimes(p.ComparisonRuntimes)
}

func (c Config) policy(repository string) RepositoryPolicy {
	for name, policy := range c.RepositoryPolicies {
		if strings.EqualFold(name, repository) {
			return policy
		}
	}
	return RepositoryPolicy{TestCommand: []string{}}
}

func (j Job) canRetryReview() bool {
	return j.Status == "failed" || j.Status == "stale" || (j.Evidence == nil && (j.Status == "analyzed" || j.Status == "clean"))
}
