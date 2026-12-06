// Package reviewmodel defines shared domain types and sanitization helpers for githubreview adapters.
package reviewmodel

import (
	"errors"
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
)

var (
	ErrInvalid           = errors.New("review the repository list, polling interval, and daily limit")
	ErrReviewOutputLimit = errors.New("review command output limit exceeded")
	RepoName             = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_.-]{1,100}$`)
	CommitSHA            = regexp.MustCompile(`^[a-f0-9]{40}$`)
	AccountName          = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9-]{0,38}$`)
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
