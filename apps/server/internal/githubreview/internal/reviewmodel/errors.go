package reviewmodel

import "errors"

var (
	ErrInvalid                = errors.New("review the repository list, polling interval, and daily limit")
	ErrConflict               = errors.New("review settings changed; reload them before saving")
	ErrInactive               = errors.New("connect GitHub and Codex and enable polling first")
	ErrDailyLimit             = errors.New("the daily review limit has been reached")
	ErrRetryStale             = errors.New("this pull request version is no longer available to retry")
	ErrStore                  = errors.New("GitHub Review could not save its state.")
	ErrOutdated               = errors.New("The pull request changed or is no longer selected for review.")
	ErrReviewJobNotFound      = errors.New("This exact review revision is no longer available.")
	ErrComparisonBusy         = errors.New("This candidate already has a comparison running.")
	ErrComparisonNotFound     = errors.New("This comparison is unavailable for the connected GitHub account.")
	ErrComparisonVM           = errors.New("Configure a dedicated review VM before running a comparison.")
	ErrScenarioApproval       = errors.New("Choose a confirmed candidate with a verified PR-head-only failure and the same saved runtime.")
	ErrCandidateConflict      = errors.New("This candidate, its evidence, or its review changed. Reload the review before saving.")
	ErrCandidateDraftConflict = errors.New("This comment draft or its review changed. Reload the review before saving.")
	ErrReviewDisconnected     = errors.New("Connect GitHub and Codex to review the selected pull request.")
	ErrReviewOutOfScope       = errors.New("Add this repository in Settings or have a review requested from your connected GitHub account.")
	ErrReviewNotReady         = errors.New("Choose an open pull request that is ready for review.")
	ErrReviewLookup           = errors.New("AXV could not verify the pull request on GitHub. Check the connection and try again.")
	ErrVMRegistryUnavailable  = errors.New("GitHub Review could not load its VM registry. Check AXV_REVIEW_VM_CONFIG and restart AXV.")
	ErrReviewOutputLimit      = errors.New("review command output limit exceeded")
)

// ConnectionError wraps sanitized provider authentication failures.
type ConnectionError struct {
	Err error
}

func (e *ConnectionError) Error() string { return e.Err.Error() }

func (e *ConnectionError) Unwrap() error { return e.Err }
