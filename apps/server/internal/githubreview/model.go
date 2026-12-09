// Package githubreview schedules local Codex reviews of GitHub pull requests.
package githubreview

import (
	"github.com/cofy-x/axv/apps/server/internal/githubreview/internal/auth"
	"github.com/cofy-x/axv/apps/server/internal/githubreview/internal/codexrunner"
	"github.com/cofy-x/axv/apps/server/internal/githubreview/internal/ghcli"
	"github.com/cofy-x/axv/apps/server/internal/githubreview/internal/reviewmodel"
	reviewstore "github.com/cofy-x/axv/apps/server/internal/githubreview/internal/store"
	"github.com/cofy-x/axv/apps/server/internal/githubreview/internal/vmtest"
)

const (
	sourceRepository           = reviewmodel.SourceRepository
	sourceRequested            = reviewmodel.SourceRequested
	unrecognizedReviewScenario = reviewmodel.UnrecognizedReviewScenario
	inboxPageSize              = reviewmodel.InboxPageSize
	inboxAction                = reviewmodel.InboxAction
	inboxActive                = reviewmodel.InboxActive
	inboxHistory               = reviewmodel.InboxHistory
	maxCommentDraftBytes       = reviewmodel.MaxCommentDraftBytes
	reviewVMRegistryLimit      = vmtest.ReviewVMRegistryLimit
	defaultReviewVMName        = reviewmodel.DefaultReviewVMName
	reviewLogLimit             = vmtest.ReviewLogLimit
)

var (
	ErrInvalid                = reviewmodel.ErrInvalid
	ErrConflict               = reviewmodel.ErrConflict
	ErrInactive               = reviewmodel.ErrInactive
	ErrDailyLimit             = reviewmodel.ErrDailyLimit
	ErrRetryStale             = reviewmodel.ErrRetryStale
	ErrGitHubLoginRequired    = ghcli.ErrGitHubLoginRequired
	ErrGitHubAccountChange    = ghcli.ErrGitHubAccountChange
	ErrGitHubRateLimited      = ghcli.ErrGitHubRateLimited
	ErrGitHubForbidden        = ghcli.ErrGitHubForbidden
	ErrGitHubNotFound         = ghcli.ErrGitHubNotFound
	ErrCodexUsageLimited      = codexrunner.ErrCodexUsageLimited
	ErrCodexTransient         = codexrunner.ErrCodexTransient
	errStore                  = reviewmodel.ErrStore
	errOutdated               = reviewmodel.ErrOutdated
	errReviewJobNotFound      = reviewmodel.ErrReviewJobNotFound
	errComparisonBusy         = reviewmodel.ErrComparisonBusy
	errComparisonNotFound     = reviewmodel.ErrComparisonNotFound
	errComparisonVM           = reviewmodel.ErrComparisonVM
	errScenarioApproval       = reviewmodel.ErrScenarioApproval
	errCandidateConflict      = reviewmodel.ErrCandidateConflict
	errCandidateDraftConflict = reviewmodel.ErrCandidateDraftConflict
	errReviewDisconnected     = reviewmodel.ErrReviewDisconnected
	errReviewOutOfScope       = reviewmodel.ErrReviewOutOfScope
	errReviewNotReady         = reviewmodel.ErrReviewNotReady
	errReviewLookup           = reviewmodel.ErrReviewLookup

	repoName                     = reviewmodel.RepoName
	commitSHA                    = reviewmodel.CommitSHA
	githubAccountPattern         = reviewmodel.AccountName
	candidateIDPattern           = reviewmodel.CandidateIDPattern
	comparisonRequestID          = reviewmodel.ComparisonRequestID
	testProfileID                = reviewmodel.TestProfileID
	validRepository              = reviewmodel.ValidRepository
	validReviewPath              = reviewmodel.ValidReviewPath
	validTestPath                = reviewmodel.ValidTestPath
	targetKey                    = reviewmodel.TargetKey
	checksStatus                 = ghcli.ChecksStatus
	reviewDigest                 = reviewmodel.ReviewDigest
	candidateID                  = reviewmodel.CandidateID
	findingMatch                 = reviewmodel.FindingMatch
	quickTestEvidence            = reviewmodel.QuickTestEvidence
	validTestProfiles            = reviewmodel.ValidTestProfiles
	legacyTestEntry              = reviewmodel.LegacyTestEntry
	newTestAttempt               = reviewmodel.NewTestAttempt
	usesChangedPaths             = reviewmodel.UsesChangedPaths
	verifiedVMAssertion          = reviewmodel.VerifiedVMAssertion
	verifiedVMCheckout           = reviewmodel.VerifiedVMCheckout
	newCandidateComparison       = reviewmodel.NewCandidateComparison
	finishComparison             = reviewmodel.FinishComparison
	completeComparisonBinding    = reviewmodel.CompleteComparisonBinding
	needsAutoComparisonCheckout  = reviewmodel.NeedsAutomaticComparisonCheckout
	pendingComparisonLeg         = reviewmodel.PendingComparisonLeg
	comparisonLegKey             = reviewmodel.ComparisonLegKey
	validationReviewReason       = reviewmodel.ValidationReviewReason
	annotateCandidateValidations = reviewmodel.AnnotateCandidateValidations
	describeReviewQueue          = reviewmodel.DescribeReviewQueue
	reviewTaskLimits             = vmtest.ReviewTaskLimits
	failedAssertionExit          = vmtest.FailedAssertionExit
	reviewTaskSpec               = vmtest.ReviewTaskSpec
	boundReviewRequestID         = vmtest.BoundReviewRequestID
	bindVMTestAttempt            = vmtest.BindVMTestAttempt
	vmSetupFailure               = vmtest.VMSetupFailure
	reviewVMConfigured           = vmtest.Configured
	LoadReviewVMConfig           = vmtest.LoadReviewVMConfig
	readExactJob                 = reviewstore.ReadExactJob
	approvedComparisonScenarios  = reviewstore.ApprovedComparisonScenarios
	comparisonByID               = reviewstore.ComparisonByID
)

type (
	Target                        = reviewmodel.Target
	Finding                       = reviewmodel.Finding
	CheckRun                      = reviewmodel.CheckRun
	Checks                        = reviewmodel.Checks
	AuthorContext                 = reviewmodel.AuthorContext
	LoginAttempt                  = reviewmodel.LoginAttempt
	Connection                    = reviewmodel.Connection
	RepositoryPolicy              = reviewmodel.RepositoryPolicy
	Config                        = reviewmodel.Config
	Budget                        = reviewmodel.Budget
	RetryRequest                  = reviewmodel.RetryRequest
	ReviewMessage                 = reviewmodel.ReviewMessage
	ReviewStage                   = reviewmodel.ReviewStage
	Evidence                      = reviewmodel.Evidence
	Job                           = reviewmodel.Job
	DiscoveryStatus               = reviewmodel.DiscoveryStatus
	Snapshot                      = reviewmodel.Snapshot
	InboxPage                     = reviewmodel.InboxPage
	ReviewJobView                 = reviewmodel.ReviewJobView
	TestProfile                   = reviewmodel.TestProfile
	QuickTestRecommendation       = reviewmodel.QuickTestRecommendation
	QuickTestOrigin               = reviewmodel.QuickTestOrigin
	VMTestAttempt                 = reviewmodel.VMTestAttempt
	EvidenceItem                  = reviewmodel.EvidenceItem
	CandidateAutoValidation       = reviewmodel.CandidateAutoValidation
	CandidateValidationSuggestion = reviewmodel.CandidateValidationSuggestion
	CandidateOccurrence           = reviewmodel.CandidateOccurrence
	Candidate                     = reviewmodel.Candidate
	CandidateCommentDraft         = reviewmodel.CandidateCommentDraft
	ComparisonRuntime             = reviewmodel.ComparisonRuntime
	ComparisonLeg                 = reviewmodel.ComparisonLeg
	CandidateComparison           = reviewmodel.CandidateComparison
	ComparisonScenario            = reviewmodel.ComparisonScenario
	ReviewVMTarget                = reviewmodel.ReviewVMTarget
	ReviewVMEnvironment           = reviewmodel.ReviewVMEnvironment
	ReviewVMReadiness             = reviewmodel.ReviewVMReadiness
	VMTestRunner                  = vmtest.VMTestRunner
	ComputeVMTests                = vmtest.ComputeVMTests
	GitHubCLI                     = ghcli.Client
	CodexRunner                   = codexrunner.Runner
	Auth                          = auth.Manager

	testEntryCheck               = reviewmodel.TestEntryCheck
	reviewScenarioOffer          = reviewmodel.ReviewScenarioOffer
	store                        = reviewstore.Store
	savedSettings                = reviewmodel.SavedSettings
	inboxView                    = reviewmodel.InboxView
	candidateDecision            = reviewmodel.CandidateDecision
	candidateCommentDraftRequest = reviewmodel.CandidateCommentDraftRequest
	comparisonRequest            = reviewmodel.ComparisonRequest
	approveScenarioRequest       = reviewmodel.ApproveScenarioRequest
	reviewPRRequest              = reviewmodel.ReviewPRRequest
	selectedReview               = reviewmodel.SelectedReview
	approvedScenario             = reviewmodel.ApprovedScenario
	candidateValidationWork      = reviewstore.CandidateValidationWork
	scenarioBindingProvider      = vmtest.ScenarioBindingProvider
	connectionError              = reviewmodel.ConnectionError
)
