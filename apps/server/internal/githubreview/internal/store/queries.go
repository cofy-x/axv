package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/githubreview/internal/reviewmodel"
)

const JobFields = "account, repository, number, title, base_sha, head_sha, source, status, findings, comment_url, error, attempts, updated_at, policy, checks, tests, COALESCE(evidence_key, ''), review_stage, merge_base_sha, observed_base_sha, equivalent_base_sha, manual_review"

func (s *Store) NextJob(ctx context.Context, account string, retryBefore time.Time, allowAnalysis, pollingEnabled bool) (reviewmodel.Job, error) {
	return ScanJob(s.db.QueryRowContext(ctx, "SELECT "+JobFields+`
	FROM review_jobs WHERE account=? AND status='queued' AND selected_for_head=1 AND (? OR manual_review=1) AND
		? AND (attempts=0 OR updated_at<=?)
		AND (manual_review=1 OR (SELECT watch_only=0 FROM review_settings WHERE singleton=1) OR
			EXISTS (SELECT 1 FROM json_each((SELECT repositories FROM review_settings WHERE singleton=1)) WHERE value=review_jobs.repository COLLATE NOCASE))
		ORDER BY manual_review DESC, (source='requested') DESC, updated_at ASC, repository, number LIMIT 1
	`, account, pollingEnabled, allowAnalysis, retryBefore.UnixMilli()))
}

func (s *Store) Budget(ctx context.Context, now time.Time) (reviewmodel.Budget, error) {
	return ReadBudget(ctx, s.db, now)
}

func ReadBudget(ctx context.Context, db RowQuerier, now time.Time) (reviewmodel.Budget, error) {
	start := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	budget := reviewmodel.Budget{ResetsAt: start.AddDate(0, 0, 1)}
	err := db.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM review_attempts WHERE started_at>=? AND started_at<?
	`, start.UnixMilli(), budget.ResetsAt.UnixMilli()).Scan(&budget.Used)
	return budget, err
}

func (s *Store) Job(ctx context.Context, account, repository string, number int, headSHA string) (reviewmodel.Job, error) {
	return ReadJob(ctx, s.db, account, repository, number, headSHA)
}

func ReadJob(ctx context.Context, db RowQuerier, account, repository string, number int, headSHA string) (reviewmodel.Job, error) {
	return ScanJob(db.QueryRowContext(ctx, "SELECT "+JobFields+`
		FROM review_jobs WHERE account=? AND repository=? AND number=? AND head_sha=? AND selected_for_head=1
	`, account, repository, number, headSHA))
}

func ReadExactJob(ctx context.Context, db RowQuerier, account string, target reviewmodel.Target) (reviewmodel.Job, error) {
	return ScanJob(db.QueryRowContext(ctx, "SELECT "+JobFields+`
        FROM review_jobs WHERE account=? AND repository=? AND number=? AND head_sha=? AND base_sha=?
    `, account, target.Repository, target.Number, target.HeadSHA, target.BaseSHA))
}

func (s *Store) HasAnyJob(ctx context.Context, account string) (bool, error) {
	if account == "" {
		return false, nil
	}
	var has bool
	err := s.db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM review_jobs WHERE account=?)", account).Scan(&has)
	return has, err
}

func (s *Store) History(ctx context.Context, account string) ([]reviewmodel.Job, error) {
	jobs := []reviewmodel.Job{}
	if account == "" {
		return jobs, nil
	}
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	rows, err := tx.QueryContext(ctx, "SELECT "+JobFields+` FROM review_jobs WHERE account=?
        ORDER BY (
            status<>'stale' AND (
                status='reviewing' OR test_due IS NOT NULL OR json_extract(checks,'$.status')='running'
                OR EXISTS (
                    SELECT 1 FROM review_candidates c JOIN review_candidate_comparisons v ON v.candidate_id=c.id
                    WHERE c.account=review_jobs.account AND c.repository=review_jobs.repository AND c.number=review_jobs.number
                    AND c.base_sha=review_jobs.base_sha AND c.head_sha=review_jobs.head_sha AND c.review_key=review_jobs.evidence_key
                    AND v.status IN ('queued','running')
                )
            )
        ) DESC, updated_at DESC, (status='stale'), repository, number, head_sha LIMIT 100`, account)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		job, err := ScanJob(rows)
		if err != nil {
			return nil, err
		}
		jobs = append(jobs, job)
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for i := range jobs {
		if err := LoadCandidateView(ctx, tx, &jobs[i]); err != nil {
			return nil, err
		}
	}
	return jobs, tx.Commit()
}

func ScanJob(row interface{ Scan(...any) error }, extra ...any) (reviewmodel.Job, error) {
	var job reviewmodel.Job
	var findings, checks, tests, stage string
	var policy sql.NullString
	var updated int64
	fields := []any{&job.Account, &job.Repository, &job.Number, &job.Title, &job.BaseSHA, &job.HeadSHA,
		&job.Source, &job.Status, &findings, &job.CommentURL, &job.Error, &job.Attempts, &updated, &policy, &checks, &tests, &job.EvidenceKey, &stage, &job.MergeBaseSHA, &job.ObservedBaseSHA, &job.EquivalentBaseSHA, &job.ManualReview}
	err := row.Scan(append(fields, extra...)...)
	if err == nil {
		job.UpdatedAt = time.UnixMilli(updated).UTC()
		err = json.Unmarshal([]byte(findings), &job.Findings)
	}
	if err == nil && policy.Valid {
		ev := new(reviewmodel.Evidence)
		err = errors.Join(json.Unmarshal([]byte(policy.String), &ev.Policy), json.Unmarshal([]byte(checks), &ev.Checks), json.Unmarshal([]byte(tests), &ev.Tests), json.Unmarshal([]byte(stage), &ev.Review))
		job.Evidence = ev
	}
	return job, err
}

func (s *Store) PriorHeadTests(ctx context.Context, job reviewmodel.Job, attempt reviewmodel.VMTestAttempt) ([]reviewmodel.VMTestAttempt, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT entry.value FROM review_jobs AS prior, json_each(prior.tests) AS entry
		WHERE prior.account=? AND prior.repository=? AND prior.number=? AND prior.head_sha=? AND prior.base_sha<>?
		AND json_extract(entry.value,'$.status') IN ('running','passed','failed')
		AND json_extract(entry.value,'$.receiptBaseSha')=prior.base_sha
		AND json_extract(entry.value,'$.reusedFrom') IS NULL
		AND COALESCE(json_extract(entry.value,'$.exactComparison'),0)=0
		AND json_extract(entry.value,'$.selection')='automatic'
		ORDER BY prior.updated_at DESC, prior.rowid DESC, entry.key DESC
	`, job.Account, job.Repository, job.Number, job.HeadSHA, job.BaseSHA)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var prior []reviewmodel.VMTestAttempt
	for rows.Next() {
		var payload string
		if err := rows.Scan(&payload); err != nil {
			return nil, err
		}
		var old reviewmodel.VMTestAttempt
		if err := json.Unmarshal([]byte(payload), &old); err != nil {
			return nil, err
		}
		if old.PlanHash == attempt.PlanHash && old.TestID == attempt.TestID && old.EntryPath == attempt.EntryPath && slices.Equal(old.Command, attempt.Command) {
			prior = append(prior, old)
		}
	}
	return prior, rows.Err()
}
