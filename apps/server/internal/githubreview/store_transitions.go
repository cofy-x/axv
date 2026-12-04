package githubreview

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

func (s *store) enqueue(ctx context.Context, account string, observations, targets []Target, now time.Time) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := enqueueJobs(ctx, tx, account, observations, targets, now); err != nil {
		return err
	}
	return tx.Commit()
}

func enqueueJobs(ctx context.Context, tx *sql.Tx, account string, observations, targets []Target, now time.Time) error {
	// A newer head also invalidates older evidence if this particular PR is
	// currently a draft and therefore cannot enter the analysis queue.
	for _, t := range observations {
		if !t.valid() {
			continue
		}
		if _, err := tx.ExecContext(ctx, `
    UPDATE review_jobs SET status='stale', error='Newer pull request version discovered.', updated_at=?
    WHERE account=? AND repository=? AND number=? AND head_sha<>? AND status<>'stale' AND selected_for_head=1
   `, now.UnixMilli(), account, t.Repository, t.Number, t.HeadSHA); err != nil {
			return err
		}
	}
	for _, t := range targets {
		var base string
		var canRetarget, manual bool
		err := tx.QueryRowContext(ctx, `
            UPDATE review_jobs SET title=?, source=?,
                checks_due=CASE WHEN policy IS NOT NULL AND status<>'stale' AND checks_due IS NULL THEN ? ELSE checks_due END,
                status=CASE WHEN status='stale' AND observed_base_sha='' AND findings='[]' AND policy IS NULL THEN 'queued' ELSE status END,
                error=CASE WHEN status='stale' AND observed_base_sha='' AND findings='[]' AND policy IS NULL THEN '' ELSE error END
            WHERE account=? AND repository=? AND number=? AND head_sha=? AND selected_for_head=1
            RETURNING base_sha, status='queued' AND policy IS NULL, manual_review
        `, t.Title, t.Source, now.UnixMilli(), account, t.Repository, t.Number, t.HeadSHA).Scan(&base, &canRetarget, &manual)
		if errors.Is(err, sql.ErrNoRows) {
			err = selectReviewComparison(ctx, tx, account, "", t, false, now)
		} else if err == nil && canRetarget && base != t.BaseSHA {
			err = selectReviewComparison(ctx, tx, account, base, t, manual, now)
		}
		if err != nil {
			return err
		}
	}
	return nil
}

func (s *store) startReview(ctx context.Context, job Job, now time.Time) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	settings, err := readSettings(ctx, tx)
	if err != nil {
		return err
	}
	if !settings.connected() || (!settings.Enabled && !job.manualReview) || !strings.EqualFold(settings.account, job.account) {
		return ErrInactive
	}
	if settings.WatchOnly && !job.manualReview && !settings.watches(job.Repository) {
		return ErrInactive
	}
	if !settings.watches(job.Repository) && !job.Requested {
		return ErrConflict
	}
	budget, err := readBudget(ctx, tx, now)
	if err != nil {
		return err
	}
	if budget.Used >= settings.DailyLimit {
		return ErrDailyLimit
	}
	stage, err := json.Marshal(ReviewStage{AuthorContext: job.authorContext, Status: "running", StartedAt: now.UTC(), UpdatedAt: now.UTC(), Messages: []ReviewMessage{{At: now.UTC(), Text: "Reserved a local Codex review for this revision."}}})
	if err != nil {
		return err
	}
	result, err := tx.ExecContext(ctx, `
  UPDATE review_jobs SET status='reviewing', error='', updated_at=?, review_stage=?
		WHERE account=? AND repository=? AND number=? AND base_sha=? AND head_sha=? AND status='queued' AND selected_for_head=1
	`, now.UnixMilli(), string(stage), job.account, job.Repository, job.Number, job.BaseSHA, job.HeadSHA)
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if count != 1 {
		return ErrConflict
	}
	if err := seedEvidence(ctx, tx, job, settings.policy(job.Repository), now); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO review_attempts (started_at) VALUES (?)`, now.UnixMilli()); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *store) retry(ctx context.Context, account string, request RetryRequest, current Target, now time.Time) error {
	if !request.valid() {
		return ErrInvalid
	}
	if !current.valid() || current.Closed || current.Draft || !strings.EqualFold(request.Repository, current.Repository) ||
		request.Number != current.Number || request.HeadSHA != current.HeadSHA {
		return ErrRetryStale
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	settings, err := readSettings(ctx, tx)
	if err != nil {
		return err
	}
	if settings.Revision != request.Revision {
		return ErrConflict
	}
	if !settings.active() || !strings.EqualFold(settings.account, account) {
		return ErrInactive
	}
	if !settings.watches(current.Repository) && !current.Requested {
		return ErrRetryStale
	}
	job, err := readJob(ctx, tx, account, request.Repository, request.Number, request.HeadSHA)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrRetryStale
	}
	if err != nil {
		return err
	}
	if !job.canRetryReview() || job.BaseSHA != request.BaseSHA {
		return ErrRetryStale
	}
	if err := resetReviewForRetry(ctx, tx, settings, job, current, job.manualReview, now); err != nil {
		return err
	}
	return tx.Commit()
}

func resetReviewForRetry(ctx context.Context, tx *sql.Tx, settings savedSettings, job Job, current Target, manual bool, now time.Time) error {
	current.Source = sourceRepository
	if current.Requested {
		current.Source = sourceRequested
	}
	if job.BaseSHA != current.BaseSHA {
		if err := selectReviewComparison(ctx, tx, job.account, job.BaseSHA, current, manual, now); err != nil {
			return err
		}
		// Keep observing already submitted tests on the original comparison.
		// Path-scoped tests can select a new command while analysis is queued.
		policy := settings.policy(current.Repository)
		if job.Evidence != nil && usesChangedPaths(policy) {
			return seedEvidence(ctx, tx, Job{Target: current, account: job.account}, policy, now)
		}
		return nil
	}
	status, findings := "queued", "[]"
	if job.Status == "failed" && len(job.Findings) > 0 {
		status = "analyzed"
		encoded, err := json.Marshal(job.Findings)
		if err != nil {
			return err
		}
		findings = string(encoded)
	}
	_, err := tx.ExecContext(ctx, `
		UPDATE review_jobs SET title=?, source=?, status=?, findings=?, comment_url='', error='',
        observed_base_sha='', equivalent_base_sha='',comparison_saved_status='',
		manual_review=?, attempts=0, updated_at=?
		WHERE account=? AND repository=? AND number=? AND head_sha=? AND base_sha=? AND selected_for_head=1
	`, current.Title, current.Source, status, findings, manual, now.UnixMilli(), job.account, job.Repository, job.Number, job.HeadSHA, job.BaseSHA)
	return err
}

// Selecting another base changes the queue target without rewriting the older
// row. A previously completed exact comparison can be selected again.
func selectReviewComparison(ctx context.Context, tx *sql.Tx, account, previousBase string, current Target, manual bool, now time.Time) error {
	if previousBase != "" {
		if _, err := tx.ExecContext(ctx, `
            UPDATE review_jobs SET selected_for_head=0, status='stale',
                comparison_saved_status=CASE WHEN status IN ('clean','analyzed','published') THEN status ELSE comparison_saved_status END,
                error='The pull request has a different comparison base.', observed_base_sha=?, equivalent_base_sha='', updated_at=?
            WHERE account=? AND repository=? AND number=? AND head_sha=? AND base_sha=? AND selected_for_head=1
        `, current.BaseSHA, now.UnixMilli(), account, current.Repository, current.Number, current.HeadSHA, previousBase); err != nil {
			return err
		}
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO review_jobs (account,repository,number,title,base_sha,head_sha,source,status,updated_at,manual_review)
		VALUES (?,?,?,?,?,?,?,'queued',?,?)
		ON CONFLICT(account,repository,number,head_sha,base_sha) DO UPDATE SET
			selected_for_head=1, title=excluded.title, source=excluded.source,
			status=COALESCE(NULLIF(review_jobs.comparison_saved_status,''),'queued'),
			comparison_saved_status='', observed_base_sha='', equivalent_base_sha='', error='',
			attempts=0, updated_at=excluded.updated_at, manual_review=excluded.manual_review,
			checks_due=CASE WHEN review_jobs.policy IS NOT NULL THEN COALESCE(review_jobs.checks_due,excluded.updated_at) ELSE review_jobs.checks_due END
	`, account, current.Repository, current.Number, current.Title, current.BaseSHA, current.HeadSHA, current.Source, now.UnixMilli(), manual)
	return err
}

func (s *store) update(ctx context.Context, job Job) error {
	if job.Findings == nil {
		job.Findings = []Finding{}
	}
	findings, err := json.Marshal(job.Findings)
	if err != nil {
		return err
	}
	// A slow model may finish after discovery observes a new head. Keep the
	// finding and stage evidence on the old row without reviving its job status.
	reviewStatus := ""
	switch job.Status {
	case "analyzed", "clean", "published":
		reviewStatus = "completed"
	case "failed":
		reviewStatus = "failed"
	case "queued":
		reviewStatus = "queued"
	}
	message := map[string]string{"completed": "Finished checking candidate findings against changed lines.", "failed": "The review stopped before completing.", "queued": "Scheduled another review attempt."}[reviewStatus]
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	result, err := tx.ExecContext(ctx, `
  UPDATE review_jobs SET status=CASE WHEN status='stale' THEN status ELSE ? END,
  findings=?,comment_url=?,error=CASE WHEN status='stale' THEN error ELSE ? END,attempts=?,updated_at=?,
  comparison_saved_status=CASE WHEN status='stale' AND observed_base_sha<>'' AND ? IN ('analyzed','clean','published')
    THEN ? ELSE comparison_saved_status END,
  review_stage=CASE WHEN ?<>'' AND json_extract(review_stage,'$.status') IN ('running','queued')
    THEN json_set(review_stage,'$.status',?,'$.updatedAt',?,'$.error',?,
     '$.messages[#]',json_object('at',?,'text',?)) ELSE review_stage END
  WHERE account=? AND repository=? AND number=? AND base_sha=? AND head_sha=?
  AND (status<>'stale' OR (?<>'' AND evidence_key=?))
  `, job.Status, string(findings), job.CommentURL, job.Error, job.attempts, job.UpdatedAt.UnixMilli(), job.Status, job.Status, reviewStatus, reviewStatus,
		job.UpdatedAt.UTC().Format(time.RFC3339Nano), job.Error, job.UpdatedAt.UTC().Format(time.RFC3339Nano), message, job.account, job.Repository, job.Number, job.BaseSHA, job.HeadSHA, job.evidenceKey, job.evidenceKey)
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if count == 1 && len(job.Findings) > 0 {
		persisted, err := readExactJob(ctx, tx, job.account, job.Target)
		if err != nil {
			return err
		}
		if err := indexCandidates(ctx, tx, persisted); err != nil {
			return err
		}
		if err := recordReviewNotification(ctx, tx, persisted, job.UpdatedAt); err != nil {
			return err
		}
	}
	return tx.Commit()
}
