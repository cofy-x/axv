package reviewmodel

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"time"
	"unicode"

	"github.com/cofy-x/axv/apps/server/internal/compute"
)

const MaxCommentDraftBytes = 8 << 10

var CandidateIDPattern = regexp.MustCompile(`^[0-9a-f]{64}$`)

type VMTestAttempt struct {
	Attempt           int                     `json:"attempt"`
	TestID            string                  `json:"testId,omitempty"`
	TestName          string                  `json:"testName,omitempty"`
	EntryPath         string                  `json:"entryPath,omitempty"`
	Selection         string                  `json:"selection,omitempty"`
	SelectionReason   string                  `json:"selectionReason,omitempty"`
	SelectionBaseSHA  string                  `json:"selectionBaseSha,omitempty"`
	ReceiptBaseSHA    string                  `json:"receiptBaseSha,omitempty"`
	ExactComparison   bool                    `json:"exactComparison,omitempty"`
	ReusedFrom        *QuickTestOrigin        `json:"reusedFrom,omitempty"`
	PlanHash          string                  `json:"planHash,omitempty"`
	Status            string                  `json:"status"`
	Command           []string                `json:"command,omitempty"`
	RequestID         string                  `json:"requestId,omitempty"`
	VMID              string                  `json:"vmId,omitempty"`
	ProjectID         string                  `json:"projectId,omitempty"`
	TaskID            string                  `json:"taskId,omitempty"`
	AttemptID         string                  `json:"attemptId,omitempty"`
	CheckoutSHA       string                  `json:"checkoutSha,omitempty"`
	ExitCode          *int                    `json:"exitCode,omitempty"`
	AssertionExitCode *int                    `json:"assertionExitCode,omitempty"`
	Log               string                  `json:"log,omitempty"`
	Truncated         bool                    `json:"truncated,omitempty"`
	Error             string                  `json:"error,omitempty"`
	UpdatedAt         time.Time               `json:"updatedAt"`
	Binding           *compute.ProjectBinding `json:"binding,omitempty"`
	ObserveOnly       bool                    `json:"observeOnly,omitempty"`
}

type QuickTestOrigin struct {
	BaseSHA string `json:"baseSha"`
	Attempt int    `json:"attempt"`
}

type QuickTestRecommendation struct {
	ID              string   `json:"id"`
	Status          string   `json:"status"`
	Reason          string   `json:"reason"`
	TestID          string   `json:"testId,omitempty"`
	TestName        string   `json:"testName"`
	EntryPath       string   `json:"entryPath,omitempty"`
	Command         []string `json:"command,omitempty"`
	BaseSHA         string   `json:"baseSha"`
	HeadSHA         string   `json:"headSha"`
	LatestAttempt   int      `json:"latestAttempt"`
	ReusableAttempt int      `json:"reusableAttempt,omitempty"`
	ReusableStatus  string   `json:"reusableStatus,omitempty"`
}

type EvidenceItem struct {
	ID     string `json:"id"`
	Kind   string `json:"kind"`
	Label  string `json:"label"`
	Status string `json:"status"`
	SHA    string `json:"sha,omitempty"`
	Detail string `json:"detail,omitempty"`
	URL    string `json:"url,omitempty"`
}

type CandidateAutoValidation struct {
	State        string                         `json:"state"`
	Reason       string                         `json:"reason"`
	ScenarioID   string                         `json:"scenarioId,omitempty"`
	ScenarioName string                         `json:"scenarioName,omitempty"`
	ComparisonID string                         `json:"comparisonId,omitempty"`
	Reused       bool                           `json:"reused,omitempty"`
	Suggestion   *CandidateValidationSuggestion `json:"suggestion,omitempty"`
}

type CandidateValidationSuggestion struct {
	Status string `json:"status"`
}

type CandidateOccurrence struct {
	AutoValidation *CandidateAutoValidation `json:"autoValidation,omitempty"`
	CommentDraft   *CandidateCommentDraft   `json:"commentDraft,omitempty"`
	Comparisons    []CandidateComparison    `json:"comparisons,omitempty"`
	OriginID       string                   `json:"originId,omitempty"`
	OriginHeadSHA  string                   `json:"originHeadSha,omitempty"`
	OriginBaseSHA  string                   `json:"originBaseSha,omitempty"`
	ReviewKey      string                   `json:"-"`
	ID             string                   `json:"id"`
	TrackID        string                   `json:"trackId"`
	HeadSHA        string                   `json:"headSha"`
	BaseSHA        string                   `json:"baseSha"`
	Finding
	Status   string         `json:"status"`
	Note     string         `json:"note"`
	Revision int            `json:"revision"`
	Evidence []EvidenceItem `json:"evidence"`
	Order    int64          `json:"-"`
}

type Candidate struct {
	CandidateOccurrence
	Index   int                   `json:"index"`
	History []CandidateOccurrence `json:"history"`
}

type CandidateDecision struct {
	Account string
	Target
	CandidateID string
	Revision    int
	Status      string
	Note        string
	EvidenceIDs []string
	PreviousID  string
}

type CandidateCommentDraft struct {
	Body       string     `json:"body"`
	BaseSHA    string     `json:"baseSha"`
	HeadSHA    string     `json:"headSha"`
	AnchorSHA  string     `json:"anchorSha"`
	Path       string     `json:"path"`
	Line       int        `json:"line"`
	Side       string     `json:"side"`
	Revision   int        `json:"revision"`
	UpdatedAt  time.Time  `json:"updatedAt"`
	ReviewedAt *time.Time `json:"reviewedAt,omitempty"`
	Stale      bool       `json:"stale"`
}

type CandidateCommentDraftRequest struct {
	Target
	Account     string
	CandidateID string
	Revision    int
	Body        string
}

func (r CandidateCommentDraftRequest) Valid() bool {
	return r.Target.Valid() && AccountName.MatchString(r.Account) && CandidateIDPattern.MatchString(r.CandidateID) && r.Revision >= 0
}

func ReviewDigest(values ...any) string {
	data, _ := json.Marshal(values)
	digest := sha256.Sum256(data)
	return hex.EncodeToString(digest[:])
}

func CandidateID(j Job, index int) string {
	return ReviewDigest(strings.ToLower(j.Account), strings.ToLower(j.Repository), j.Number, j.HeadSHA, j.BaseSHA, j.EvidenceKey, index, j.Findings[index])
}

func FindingMatch(f Finding) string {
	return ReviewDigest(f.Path, f.Side, strings.ToLower(strings.Join(strings.Fields(f.Title), " ")))
}

func CandidateEvidence(j Job) []EvidenceItem {
	var out []EvidenceItem
	if j.Evidence != nil {
		for _, r := range j.Evidence.Checks.Runs {
			if r.Status != "completed" {
				continue
			}
			out = append(out, IdentifyEvidence(j, r.Name+" "+r.URL, EvidenceItem{Kind: "check", Label: r.Name, Status: r.Conclusion, SHA: r.ExecutionSHA, Detail: r.Scope, URL: r.URL}))
		}
		for _, a := range j.Evidence.Tests {
			if a.Status != "passed" && a.Status != "failed" && a.Status != "error" {
				continue
			}
			out = append(out, QuickTestEvidence(j, a, a.CheckoutSHA))
		}
	}
	return out
}

func IdentifyEvidence(j Job, key string, item EvidenceItem) EvidenceItem {
	// Preserve the exact observation if a provider reruns or replaces it.
	item.ID = ReviewDigest(strings.ToLower(j.Account), strings.ToLower(j.Repository), j.Number, j.BaseSHA, j.HeadSHA, j.EvidenceKey, key, item)
	return item
}

func QuickTestEvidence(j Job, a VMTestAttempt, sha string) EvidenceItem {
	name := a.TestName
	if name == "" {
		name = "Quick test"
	}
	item := EvidenceItem{Kind: "test", Label: fmt.Sprintf("%s · attempt %d", name, a.Attempt), Status: a.Status, SHA: sha, Detail: strings.Join(a.Command, " ")}
	return IdentifyEvidence(j, fmt.Sprintf("%d/%s/%s", a.Attempt, a.TaskID, a.AttemptID), item)
}

func ValidCandidateNote(note string) bool {
	return len(note) <= 4096 && strings.IndexFunc(note, func(r rune) bool {
		return unicode.IsControl(r) && r != '\n' && r != '\t'
	}) < 0
}

func CanDraftOnJob(j Job) bool {
	return j.Status == "analyzed" || j.Status == "clean" || j.Status == "published"
}

func CommentDraftAnchor(j Job, f Finding) string {
	if f.Line < 1 || !ValidReviewPath(f.Path) {
		return ""
	}
	switch f.Side {
	case "base":
		return j.MergeBaseSHA
	case "", "head":
		return j.HeadSHA
	default:
		return ""
	}
}

func VerifiedVMAssertion(t VMTestAttempt) bool {
	if t.ExitCode == nil || t.AssertionExitCode == nil || t.Error != "" {
		return false
	}
	return (t.Status == "passed" && *t.ExitCode == 0 && *t.AssertionExitCode == 0) ||
		(t.Status == "failed" && *t.ExitCode == 10 && *t.AssertionExitCode != 0 && *t.AssertionExitCode >= -127 && *t.AssertionExitCode <= 255 && !t.Truncated)
}

func VerifiedVMCheckout(prefix []byte, target Target) string {
	for len(prefix) != 0 {
		line, rest, complete := bytes.Cut(prefix, []byte("\n"))
		if !complete {
			break
		}
		prefix = rest
		if bytes.HasPrefix(line, []byte("sudo:")) {
			continue
		}
		if string(line) == "Preparing "+target.Repository+" at "+target.HeadSHA &&
			bytes.HasPrefix(prefix, []byte("Testing commit "+target.HeadSHA+"\n")) {
			return target.HeadSHA
		}
		break
	}
	return ""
}
