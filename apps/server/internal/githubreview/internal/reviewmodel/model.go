// Package reviewmodel defines shared domain types and sanitization helpers for githubreview adapters.
package reviewmodel

import (
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	SourceRepository           = "repository"
	SourceRequested            = "requested"
	UnrecognizedReviewScenario = "unrecognized"
	CodexCredentialStore       = `cli_auth_credentials_store="auto"`
	InboxPageSize              = 25
	InboxScanLimit             = 100
)

var (
	RepoName    = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_.-]{1,100}$`)
	CommitSHA   = regexp.MustCompile(`^[a-f0-9]{40}$`)
	AccountName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9-]{0,38}$`)
)

// TestEntryCheck reports whether a test entry path exists in a pinned commit tree.
type TestEntryCheck func(path string, legacy bool) (bool, error)

// Target identifies a GitHub pull request revision for review or verification.
type Target struct {
	AuthorContext *AuthorContext `json:"-"`
	Repository    string         `json:"repository"`
	Number        int            `json:"number"`
	Title         string         `json:"title,omitempty"`
	BaseSHA       string         `json:"baseSha"`
	HeadSHA       string         `json:"headSha"`
	Source        string         `json:"source"`
	Draft         bool           `json:"-"`
	Closed        bool           `json:"-"`
	Requested     bool           `json:"-"`
}

// Valid reports whether the target names a valid repository, PR number, and commit SHAs.
func (t Target) Valid() bool {
	return ValidRepository(t.Repository) && t.Number > 0 && CommitSHA.MatchString(t.BaseSHA) && CommitSHA.MatchString(t.HeadSHA)
}

// AuthorContext captures GitHub metadata returned with the verified PR head.
type AuthorContext struct {
	Title                string `json:"title"`
	Description          string `json:"description"`
	TitleTruncated       bool   `json:"titleTruncated,omitempty"`
	DescriptionTruncated bool   `json:"descriptionTruncated,omitempty"`
}

// Finding is a verified review comment anchored to a diff line.
type Finding struct {
	Path                   string `json:"path"`
	Line                   int    `json:"line"`
	Side                   string `json:"side,omitempty"`
	Severity               string `json:"severity"`
	Title                  string `json:"title"`
	Body                   string `json:"body"`
	VerificationScenarioID string `json:"verificationScenarioId,omitempty"`
}

// CheckRun records the observed status and provenance of one CI check run.
type CheckRun struct {
	ExecutionSHA  string `json:"executionSha,omitempty"`
	ExecutionRef  string `json:"executionRef,omitempty"`
	Scope         string `json:"scope,omitempty"`
	ProvenanceURL string `json:"provenanceUrl,omitempty"`

	Name       string `json:"name"`
	Status     string `json:"status"`
	Conclusion string `json:"conclusion,omitempty"`
	URL        string `json:"url,omitempty"`
}

// Checks aggregates check runs for a pull request head commit.
type Checks struct {
	RefreshErrorAt *time.Time `json:"refreshErrorAt,omitempty"`
	Status         string     `json:"status"`
	Runs           []CheckRun `json:"runs,omitempty"`
	Error          string     `json:"error,omitempty"`
	UpdatedAt      *time.Time `json:"updatedAt,omitempty"`
}

// LoginAttempt tracks an in-progress device-code authentication flow.
type LoginAttempt struct {
	Status string `json:"status"`
	URL    string `json:"url,omitempty"`
	Code   string `json:"code,omitempty"`
	Error  string `json:"error,omitempty"`
}

// Connection describes the authentication state of a review provider.
type Connection struct {
	Available bool          `json:"available"`
	Connected bool          `json:"connected"`
	Account   string        `json:"account,omitempty"`
	Attempt   *LoginAttempt `json:"attempt,omitempty"`
	Error     string        `json:"error,omitempty"`
}

// ReviewScenarioOffer describes an approved differential scenario offered to the reviewer.
type ReviewScenarioOffer struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Path  string `json:"path"`
	Title string `json:"title"`
	Side  string `json:"side"`
}

// TargetKey returns the canonical case-insensitive lookup key for a PR target.
func TargetKey(t Target) string {
	return strings.ToLower(t.Repository) + "#" + strconv.Itoa(t.Number)
}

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

type SavedSettings struct {
	Config
	Account string
	Codex   bool
}

func (s SavedSettings) Active() bool { return s.Enabled && s.Connected() }

func (s SavedSettings) Connected() bool { return s.Account != "" && s.Codex }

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

type ReviewPRRequest struct {
	Repository string `json:"repository"`
	Number     int    `json:"number"`
	Revision   uint64 `json:"revision"`
}

type SelectedReview struct {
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
	EquivalentBaseSHA       string                   `json:"-"`
	ManualReview            bool                     `json:"-"`
	Evidence                *Evidence                `json:"evidence,omitempty"`
	Target
	Status      string    `json:"status"`
	Findings    []Finding `json:"findings,omitempty"`
	CommentURL  string    `json:"commentUrl,omitempty"`
	Error       string    `json:"error,omitempty"`
	UpdatedAt   time.Time `json:"updatedAt"`
	Account     string    `json:"-"`
	EvidenceKey string    `json:"-"`
	Attempts    int       `json:"-"`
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

type InboxPage struct {
	Account    string `json:"account"`
	Jobs       []Job  `json:"jobs"`
	NextCursor string `json:"nextCursor,omitempty"`
}

type ReviewJobView struct {
	Account string `json:"account"`
	Job     Job    `json:"job"`
}

type InboxView string

const (
	InboxAction  InboxView = "action"
	InboxActive  InboxView = "active"
	InboxHistory InboxView = "history"
)

func (v InboxView) Valid() bool {
	return v == InboxAction || v == InboxActive || v == InboxHistory
}
