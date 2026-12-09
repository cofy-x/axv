package store

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"math"
	"strconv"
	"strings"

	"github.com/cofy-x/axv/apps/server/internal/githubreview/internal/reviewmodel"
)

// Job insertion order is stable while a review, checks or VM tests update.
// The scoped cursor cannot be carried between accounts or views.
func InboxCursor(account string, view reviewmodel.InboxView, rowID int64) string {
	key := string(view) + "/" + strings.ToLower(account) + "/" + strconv.FormatInt(rowID, 10)
	return base64.RawURLEncoding.EncodeToString([]byte(key))
}

func InboxBefore(account string, view reviewmodel.InboxView, cursor string) (int64, error) {
	if cursor == "" {
		return math.MaxInt64, nil
	}
	if len(cursor) > 130 {
		return 0, reviewmodel.ErrInvalid
	}
	data, err := base64.RawURLEncoding.DecodeString(cursor)
	if err != nil {
		return 0, reviewmodel.ErrInvalid
	}
	id, ok := strings.CutPrefix(string(data), string(view)+"/"+strings.ToLower(account)+"/")
	rowID, err := strconv.ParseInt(id, 10, 64)
	if !ok || err != nil || rowID <= 0 || strconv.FormatInt(rowID, 10) != id {
		return 0, reviewmodel.ErrInvalid
	}
	return rowID, nil
}

// A base-only change blocks the current PR only while it has no replacement.
// Determine that over the whole account, before selecting a page.
const inboxStaleBlocker = `(j.status='stale' AND j.selected_for_head=1 AND j.observed_base_sha<>'' AND NOT EXISTS (
	SELECT 1 FROM review_jobs newer WHERE newer.account=j.account AND newer.repository=j.repository AND newer.number=j.number
	AND newer.selected_for_head=1
	AND (newer.status<>'stale' OR newer.updated_at>j.updated_at OR (newer.updated_at=j.updated_at AND newer.rowid>j.rowid))
))`

const inboxCurrentCandidate = `c.account=j.account AND c.repository=j.repository AND c.number=j.number
	AND c.job_order=j.rowid AND c.head_sha=j.head_sha AND c.base_sha=j.base_sha AND c.review_key=COALESCE(j.evidence_key,'')`

// Narrow the action scan to jobs that can need attention. The final
// classification below uses the current settings and candidate annotations.
const inboxPossibleAction = inboxStaleBlocker + ` OR (j.status<>'stale' AND (
	j.status='failed' OR
	EXISTS (SELECT 1 FROM review_candidates c
		LEFT JOIN review_candidate_followups f ON f.id=c.id
		LEFT JOIN review_candidate_comment_drafts d ON d.candidate_id=c.id
		WHERE ` + inboxCurrentCandidate + ` AND (
			(c.status='pending' AND COALESCE(f.resolved,0)=0) OR (d.candidate_id IS NOT NULL AND d.reviewed_at IS NULL)
			OR (
				SELECT s.status<>'completed' OR json_extract(s.result,'$.outcome')='inconclusive'
				FROM review_candidate_comparisons s WHERE s.candidate_id=c.id ORDER BY s.rowid DESC LIMIT 1
			)
		)) OR
	(j.status NOT IN ('queued','reviewing') AND (j.policy IS NULL OR COALESCE(json_extract(j.review_stage,'$.status'),'')='')) OR
	(j.policy IS NOT NULL AND COALESCE(json_extract(j.review_stage,'$.status'),'') NOT IN
		('','queued','running','reviewing','publishing','pending','completed','passed','empty','not_applicable','not_configured','not_run')) OR
	(j.policy IS NOT NULL AND (json_extract(j.checks,'$.refreshErrorAt') IS NOT NULL OR
		COALESCE(json_extract(j.checks,'$.status'),'') NOT IN
		('queued','running','reviewing','publishing','pending','completed','passed','empty','not_applicable','not_configured','not_run'))) OR
	(j.policy IS NOT NULL AND json_array_length(j.tests)>0 AND
		(COALESCE(json_extract(j.tests,'$[#-1].status'),'') NOT IN
		('queued','running','reviewing','publishing','pending','completed','passed','empty','not_applicable','not_configured','not_run') OR
		COALESCE(json_extract(j.tests,'$[#-1].selectionBaseSha'),'') NOT IN ('',j.base_sha) OR
		(json_extract(j.tests,'$[#-1].status')='passed' AND COALESCE(json_extract(j.tests,'$[#-1].checkoutSha'),'')<>j.head_sha))) OR
	(j.policy IS NOT NULL AND j.status NOT IN ('queued','reviewing') AND json_array_length(j.tests)=0 AND
		(COALESCE(json_array_length(j.policy,'$.testProfiles'),0)>0 OR COALESCE(json_array_length(j.policy,'$.testCommand'),0)>0 OR
		lower(j.repository) IN (SELECT value FROM json_each(?))))
))`

const inboxPossibleActive = `j.status<>'stale' AND (
	j.status IN ('queued','reviewing','publishing') OR
	(j.policy IS NOT NULL AND (
		json_extract(j.review_stage,'$.status') IN ('queued','running','reviewing','publishing','pending') OR
		json_extract(j.checks,'$.status') IN ('queued','running','reviewing','publishing','pending') OR
		json_extract(j.tests,'$[#-1].status') IN ('queued','running','reviewing','publishing','pending')
	)) OR
	EXISTS (SELECT 1 FROM review_candidates c WHERE ` + inboxCurrentCandidate + ` AND (
		c.status='pending' OR EXISTS (SELECT 1 FROM review_candidate_comparisons s WHERE s.candidate_id=c.id AND s.status IN ('queued','running'))
		OR (c.status='confirmed' AND EXISTS (SELECT 1 FROM review_comparison_scenarios scenario
			JOIN review_candidate_comparisons source ON source.id=scenario.source_comparison_id
			WHERE scenario.account=c.account AND scenario.repository=c.repository AND source.candidate_id=c.id))
	))
)`

// Keep list polling independent of a PR's log sizes and revision history.
const inboxJobFields = `j.account,j.repository,j.number,j.title,j.base_sha,j.head_sha,j.source,j.status,
	j.findings,j.comment_url,j.error,j.attempts,j.updated_at,j.policy,
	json_remove(j.checks,'$.runs'),
	CASE WHEN json_array_length(j.tests)>0 THEN json_array(json_remove(json_extract(j.tests,'$[#-1]'),'$.log','$.command')) ELSE '[]' END,
	COALESCE(j.evidence_key,''),json_remove(j.review_stage,'$.messages','$.authorContext'),
	j.merge_base_sha,j.observed_base_sha,j.equivalent_base_sha,j.manual_review`

func (s *Store) InboxPage(ctx context.Context, view reviewmodel.InboxView, cursor string, vmReady func(string) bool) (reviewmodel.InboxPage, error) {
	page := reviewmodel.InboxPage{Jobs: []reviewmodel.Job{}}
	if !view.Valid() {
		return page, reviewmodel.ErrInvalid
	}
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return page, err
	}
	defer tx.Rollback()
	settings, err := ReadSettings(ctx, tx)
	if err != nil {
		return page, err
	}
	page.Account = settings.Account
	before, err := InboxBefore(settings.Account, view, cursor)
	if err != nil || settings.Account == "" {
		return page, err
	}
	entries, err := readInboxEntries(ctx, tx, view, settings, before)
	if err != nil {
		return page, err
	}
	scenarios, err := ApprovedComparisonScenarios(ctx, tx, settings.Account)
	if err != nil {
		return page, err
	}
	for i, entry := range entries {
		if i == reviewmodel.InboxScanLimit {
			page.NextCursor = InboxCursor(settings.Account, view, entries[i-1].RowID)
			break
		}
		if entry.Job.Status != "stale" {
			if err := loadInboxCandidates(ctx, tx, &entry.Job, entry.RowID); err != nil {
				return page, err
			}
			jobs := []reviewmodel.Job{entry.Job}
			reviewmodel.AnnotateReviewJobs(jobs, settings.Config, scenarios, vmReady)
			entry.Job = jobs[0]
		}
		group := reviewmodel.InboxGroup(entry, settings.Policy(entry.Job.Repository), view)
		if group == "" {
			continue
		}
		entry.Job.InboxGroup = group
		reviewmodel.DescribeReviewQueue(&entry.Job, settings.Config)
		page.Jobs = append(page.Jobs, entry.Job)
		if len(page.Jobs) == reviewmodel.InboxPageSize {
			if i+1 < len(entries) {
				page.NextCursor = InboxCursor(settings.Account, view, entry.RowID)
			}
			break
		}
	}
	return page, tx.Commit()
}

func readInboxEntries(ctx context.Context, tx *sql.Tx, view reviewmodel.InboxView, settings reviewmodel.SavedSettings, before int64) ([]reviewmodel.InboxEntry, error) {
	args := []any{settings.Account, before}
	filter := ""
	switch view {
	case reviewmodel.InboxAction:
		watched := []string{}
		for repo, policy := range settings.RepositoryPolicies {
			if reviewmodel.InboxHasQuickTest(policy) {
				watched = append(watched, strings.ToLower(repo))
			}
		}
		encoded, _ := json.Marshal(watched)
		filter = " AND (" + inboxPossibleAction + ")"
		args = append(args, string(encoded))
	case reviewmodel.InboxActive:
		filter = " AND (" + inboxPossibleActive + ")"
	}
	args = append(args, reviewmodel.InboxScanLimit+1)
	rows, err := tx.QueryContext(ctx, "SELECT "+inboxJobFields+",j.rowid,"+inboxStaleBlocker+
		" FROM review_jobs j WHERE j.account=? AND j.rowid<?"+filter+" ORDER BY j.rowid DESC LIMIT ?", args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var entries []reviewmodel.InboxEntry
	for rows.Next() {
		var entry reviewmodel.InboxEntry
		entry.Job, err = ScanJob(rows, &entry.RowID, &entry.StaleBlocker)
		if err != nil {
			return nil, err
		}
		entries = append(entries, entry)
	}
	return entries, rows.Err()
}

func loadInboxCandidates(ctx context.Context, tx *sql.Tx, job *reviewmodel.Job, rowID int64) error {
	occurrences, err := QueryCandidateOccurrences(ctx, tx, *job, rowID)
	if err != nil {
		return err
	}
	positions := make(map[string]int, len(job.Findings))
	for i := range job.Findings {
		positions[reviewmodel.CandidateID(*job, i)] = i
	}
	inOrder := make([]reviewmodel.Candidate, len(job.Findings))
	for _, occurrence := range occurrences {
		if idx, ok := positions[occurrence.ID]; ok {
			inOrder[idx] = reviewmodel.Candidate{CandidateOccurrence: occurrence, Index: idx}
		} else if occurrence.OriginID != "" {
			job.Followups = append(job.Followups, reviewmodel.Candidate{CandidateOccurrence: occurrence, Index: -1})
		}
	}
	for _, item := range inOrder {
		if item.ID != "" {
			job.Candidates = append(job.Candidates, item)
		}
	}
	return nil
}

func (s *Store) InboxJob(ctx context.Context, target reviewmodel.Target, vmReady func(string) bool) (reviewmodel.ReviewJobView, error) {
	var view reviewmodel.ReviewJobView
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return view, err
	}
	defer tx.Rollback()
	settings, err := ReadSettings(ctx, tx)
	if err != nil {
		return view, err
	}
	if settings.Account == "" {
		return view, reviewmodel.ErrReviewJobNotFound
	}
	job, err := ReadExactJob(ctx, tx, settings.Account, target)
	if errors.Is(err, sql.ErrNoRows) {
		return view, reviewmodel.ErrReviewJobNotFound
	}
	if err != nil {
		return view, err
	}
	if err := LoadCandidateView(ctx, tx, &job); err != nil {
		return view, err
	}
	scenarios, err := ApprovedComparisonScenarios(ctx, tx, settings.Account)
	if err != nil {
		return view, err
	}
	jobs := []reviewmodel.Job{job}
	reviewmodel.AnnotateReviewJobs(jobs, settings.Config, scenarios, vmReady)
	reviewmodel.DescribeReviewQueue(&jobs[0], settings.Config)
	view.Account, view.Job = settings.Account, jobs[0]
	return view, tx.Commit()
}
