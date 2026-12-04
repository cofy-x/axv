package githubreview

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"
)

const jobFields = "account, repository, number, title, base_sha, head_sha, source, status, findings, comment_url, error, attempts, updated_at, policy, checks, tests, COALESCE(evidence_key, ''), review_stage, merge_base_sha, observed_base_sha, equivalent_base_sha, manual_review"

func (s *store) nextJob(ctx context.Context, account string, retryBefore time.Time, allowAnalysis, pollingEnabled bool) (Job, error) {
	return scanJob(s.db.QueryRowContext(ctx, "SELECT "+jobFields+`
	FROM review_jobs WHERE account=? AND status='queued' AND selected_for_head=1 AND (? OR manual_review=1) AND
		? AND (attempts=0 OR updated_at<=?)
		AND (manual_review=1 OR (SELECT watch_only=0 FROM review_settings WHERE singleton=1) OR
			EXISTS (SELECT 1 FROM json_each((SELECT repositories FROM review_settings WHERE singleton=1)) WHERE value=review_jobs.repository COLLATE NOCASE))
		ORDER BY manual_review DESC, (source='requested') DESC, updated_at ASC, repository, number LIMIT 1
	`, account, pollingEnabled, allowAnalysis, retryBefore.UnixMilli()))
}

func (s *store) budget(ctx context.Context, now time.Time) (Budget, error) {
	return readBudget(ctx, s.db, now)
}

func readBudget(ctx context.Context, db rowQuerier, now time.Time) (Budget, error) {
	start := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	budget := Budget{ResetsAt: start.AddDate(0, 0, 1)}
	err := db.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM review_attempts WHERE started_at>=? AND started_at<?
	`, start.UnixMilli(), budget.ResetsAt.UnixMilli()).Scan(&budget.Used)
	return budget, err
}

func (s *store) job(ctx context.Context, account, repository string, number int, headSHA string) (Job, error) {
	return readJob(ctx, s.db, account, repository, number, headSHA)
}

func readJob(ctx context.Context, db rowQuerier, account, repository string, number int, headSHA string) (Job, error) {
	return scanJob(db.QueryRowContext(ctx, "SELECT "+jobFields+`
		FROM review_jobs WHERE account=? AND repository=? AND number=? AND head_sha=? AND selected_for_head=1
	`, account, repository, number, headSHA))
}

func readExactJob(ctx context.Context, db rowQuerier, account string, target Target) (Job, error) {
	return scanJob(db.QueryRowContext(ctx, "SELECT "+jobFields+`
        FROM review_jobs WHERE account=? AND repository=? AND number=? AND head_sha=? AND base_sha=?
    `, account, target.Repository, target.Number, target.HeadSHA, target.BaseSHA))
}

func (s *store) history(ctx context.Context, account string) ([]Job, error) {
	jobs := []Job{}
	if account == "" {
		return jobs, nil
	}
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	rows, err := tx.QueryContext(ctx, "SELECT "+jobFields+` FROM review_jobs WHERE account=?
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
		job, err := scanJob(rows)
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
		if err := loadCandidateView(ctx, tx, &jobs[i]); err != nil {
			return nil, err
		}
	}
	return jobs, tx.Commit()
}

func scanJob(row interface{ Scan(...any) error }, extra ...any) (Job, error) {
	var job Job
	var findings, checks, tests, stage string
	var policy sql.NullString
	var updated int64
	fields := []any{&job.account, &job.Repository, &job.Number, &job.Title, &job.BaseSHA, &job.HeadSHA,
		&job.Source, &job.Status, &findings, &job.CommentURL, &job.Error, &job.attempts, &updated, &policy, &checks, &tests, &job.evidenceKey, &stage, &job.MergeBaseSHA, &job.ObservedBaseSHA, &job.equivalentBaseSHA, &job.manualReview}
	err := row.Scan(append(fields, extra...)...)
	if err == nil {
		job.UpdatedAt = time.UnixMilli(updated).UTC()
		err = json.Unmarshal([]byte(findings), &job.Findings)
	}
	if err == nil && policy.Valid {
		ev := new(Evidence)
		err = errors.Join(json.Unmarshal([]byte(policy.String), &ev.Policy), json.Unmarshal([]byte(checks), &ev.Checks), json.Unmarshal([]byte(tests), &ev.Tests), json.Unmarshal([]byte(stage), &ev.Review))
		job.Evidence = ev
	}
	return job, err
}
