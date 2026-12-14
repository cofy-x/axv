package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/githubreview/internal/reviewmodel"
	"github.com/cofy-x/axv/apps/server/internal/platform/sqlitemigrate"
)

func (s *Store) Enqueue(ctx context.Context, account string, observations, targets []reviewmodel.Target, now time.Time) error {
	return sqlitemigrate.WithTransaction(ctx, s.db, func(tx *sql.Tx) error {
		return EnqueueJobs(ctx, tx, account, observations, targets, now)
	})
}

func EnqueueJobs(ctx context.Context, tx *sql.Tx, account string, observations, targets []reviewmodel.Target, now time.Time) error {
	// A newer head also invalidates older evidence if this particular PR is
	// currently a draft and therefore cannot enter the analysis queue.
	for _, t := range observations {
		if !t.Valid() {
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
			err = SelectReviewComparison(ctx, tx, account, "", t, false, now)
		} else if err == nil && canRetarget && base != t.BaseSHA {
			err = SelectReviewComparison(ctx, tx, account, base, t, manual, now)
		}
		if err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) StartReview(ctx context.Context, job reviewmodel.Job, now time.Time) error {
	return sqlitemigrate.WithTransaction(ctx, s.db, func(tx *sql.Tx) error {
		settings, err := ReadSettings(ctx, tx)
		if err != nil {
			return err
		}
		if !settings.Connected() || (!settings.Enabled && !job.ManualReview) || !strings.EqualFold(settings.Account, job.Account) {
			return reviewmodel.ErrInactive
		}
		if settings.WatchOnly && !job.ManualReview && !settings.Watches(job.Repository) {
			return reviewmodel.ErrInactive
		}
		if !settings.Watches(job.Repository) && !job.Requested {
			return reviewmodel.ErrConflict
		}
		budget, err := ReadBudget(ctx, tx, now)
		if err != nil {
			return err
		}
		if budget.Used >= settings.DailyLimit {
			return reviewmodel.ErrDailyLimit
		}
		stage, err := json.Marshal(reviewmodel.ReviewStage{AuthorContext: job.AuthorContext, Status: "running", StartedAt: now.UTC(), UpdatedAt: now.UTC(), Messages: []reviewmodel.ReviewMessage{{At: now.UTC(), Text: "Reserved a local Codex review for this revision."}}})
		if err != nil {
			return err
		}
		result, err := tx.ExecContext(ctx, `
  UPDATE review_jobs SET status='reviewing', error='', updated_at=?, review_stage=?
		WHERE account=? AND repository=? AND number=? AND base_sha=? AND head_sha=? AND status='queued' AND selected_for_head=1
	`, now.UnixMilli(), string(stage), job.Account, job.Repository, job.Number, job.BaseSHA, job.HeadSHA)
		if err != nil {
			return err
		}
		count, err := result.RowsAffected()
		if err != nil {
			return err
		}
		if count != 1 {
			return reviewmodel.ErrConflict
		}
		if err := SeedEvidence(ctx, tx, job, settings.Policy(job.Repository), now); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO review_attempts (started_at) VALUES (?)`, now.UnixMilli())
		return err
	})
}

func (s *Store) Retry(ctx context.Context, account string, request reviewmodel.RetryRequest, current reviewmodel.Target, now time.Time) error {
	if !request.Valid() {
		return reviewmodel.ErrInvalid
	}
	if !current.Valid() || current.Closed || current.Draft || !strings.EqualFold(request.Repository, current.Repository) ||
		request.Number != current.Number || request.HeadSHA != current.HeadSHA {
		return reviewmodel.ErrRetryStale
	}
	return sqlitemigrate.WithTransaction(ctx, s.db, func(tx *sql.Tx) error {
		settings, err := ReadSettings(ctx, tx)
		if err != nil {
			return err
		}
		if settings.Revision != request.Revision {
			return reviewmodel.ErrConflict
		}
		if !settings.Active() || !strings.EqualFold(settings.Account, account) {
			return reviewmodel.ErrInactive
		}
		if !settings.Watches(current.Repository) && !current.Requested {
			return reviewmodel.ErrRetryStale
		}
		job, err := ReadJob(ctx, tx, account, request.Repository, request.Number, request.HeadSHA)
		if errors.Is(err, sql.ErrNoRows) {
			return reviewmodel.ErrRetryStale
		}
		if err != nil {
			return err
		}
		if !job.CanRetryReview() || job.BaseSHA != request.BaseSHA {
			return reviewmodel.ErrRetryStale
		}
		return ResetReviewForRetry(ctx, tx, settings, job, current, job.ManualReview, now)
	})
}

func ResetReviewForRetry(ctx context.Context, tx *sql.Tx, settings reviewmodel.SavedSettings, job reviewmodel.Job, current reviewmodel.Target, manual bool, now time.Time) error {
	current.Source = reviewmodel.SourceRepository
	if current.Requested {
		current.Source = reviewmodel.SourceRequested
	}
	if job.BaseSHA != current.BaseSHA {
		if err := SelectReviewComparison(ctx, tx, job.Account, job.BaseSHA, current, manual, now); err != nil {
			return err
		}
		// Keep observing already submitted tests on the original comparison.
		// Path-scoped tests can select a new command while analysis is queued.
		policy := settings.Policy(current.Repository)
		if job.Evidence != nil && reviewmodel.UsesChangedPaths(policy) {
			return SeedEvidence(ctx, tx, reviewmodel.Job{Target: current, Account: job.Account}, policy, now)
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
	`, current.Title, current.Source, status, findings, manual, now.UnixMilli(), job.Account, job.Repository, job.Number, job.HeadSHA, job.BaseSHA)
	return err
}

// SelectReviewComparison updates the queue target without rewriting the older row.
func SelectReviewComparison(ctx context.Context, tx *sql.Tx, account, previousBase string, current reviewmodel.Target, manual bool, now time.Time) error {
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

func (s *Store) Update(ctx context.Context, job reviewmodel.Job) error {
	if job.Findings == nil {
		job.Findings = []reviewmodel.Finding{}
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
	return sqlitemigrate.WithTransaction(ctx, s.db, func(tx *sql.Tx) error {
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
  `, job.Status, string(findings), job.CommentURL, job.Error, job.Attempts, job.UpdatedAt.UnixMilli(), job.Status, job.Status, reviewStatus, reviewStatus,
			job.UpdatedAt.UTC().Format(time.RFC3339Nano), job.Error, job.UpdatedAt.UTC().Format(time.RFC3339Nano), message, job.Account, job.Repository, job.Number, job.BaseSHA, job.HeadSHA, job.EvidenceKey, job.EvidenceKey)
		if err != nil {
			return err
		}
		count, err := result.RowsAffected()
		if err != nil {
			return err
		}
		if count == 1 && len(job.Findings) > 0 {
			persisted, err := ReadExactJob(ctx, tx, job.Account, job.Target)
			if err != nil {
				return err
			}
			if err := IndexCandidates(ctx, tx, persisted); err != nil {
				return err
			}
			if err := RecordReviewNotification(ctx, tx, persisted, job.UpdatedAt); err != nil {
				return err
			}
		}
		return nil
	})
}

func (s *Store) RecordChangedBase(ctx context.Context, account string, target reviewmodel.Target, previousBase, evidenceKey, merge, reason string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE review_jobs SET comparison_saved_status=CASE WHEN status IN ('clean','analyzed','published') THEN status ELSE comparison_saved_status END,status='stale',error=?,updated_at=?,observed_base_sha=?,equivalent_base_sha='',
 merge_base_sha=CASE WHEN merge_base_sha='' THEN ? ELSE merge_base_sha END
 WHERE account=? AND repository=? AND number=? AND head_sha=? AND base_sha=? AND selected_for_head=1
 AND COALESCE(evidence_key,'')=? AND (observed_base_sha<>? OR status<>'stale')`,
		reason, now.UnixMilli(), target.BaseSHA, merge, account, target.Repository, target.Number, target.HeadSHA, previousBase, evidenceKey, target.BaseSHA)
	return err
}

func (s *Store) MarkStaleEvidence(ctx context.Context, job reviewmodel.Job, reason string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE review_jobs SET status='stale',error=?,updated_at=? WHERE account=? AND repository=? AND number=? AND head_sha=? AND base_sha=? AND evidence_key=?`,
		reason, now.UnixMilli(), job.Account, job.Repository, job.Number, job.HeadSHA, job.BaseSHA, job.EvidenceKey)
	return err
}

func (s *Store) RecordMergeBase(ctx context.Context, job reviewmodel.Job, sha string) error {
	_, err := s.db.ExecContext(ctx, `UPDATE review_jobs SET merge_base_sha=? WHERE account=? AND repository=? AND number=? AND head_sha=? AND base_sha=? AND evidence_key=?`,
		sha, job.Account, job.Repository, job.Number, job.HeadSHA, job.BaseSHA, job.EvidenceKey)
	return err
}

func (s *Store) AppendReviewStageMessage(ctx context.Context, job reviewmodel.Job, message string) error {
	at := time.Now().UTC().Format(time.RFC3339Nano)
	_, err := s.db.ExecContext(ctx, `UPDATE review_jobs SET review_stage=json_set(review_stage,
  '$.messages[#]',json_object('at',?,'text',?),'$.updatedAt',?) WHERE account=? AND repository=? AND number=? AND head_sha=? AND base_sha=? AND evidence_key=?`,
		at, message, at, job.Account, job.Repository, job.Number, job.HeadSHA, job.BaseSHA, job.EvidenceKey)
	if err != nil {
		return reviewmodel.ErrStore
	}
	return nil
}

func DisplayedReview(ctx context.Context, db RowQuerier, account string, req reviewmodel.RetryRequest) (reviewmodel.Job, error) {
	target := reviewmodel.Target{Repository: req.Repository, Number: req.Number, HeadSHA: req.HeadSHA, BaseSHA: req.BaseSHA}
	job, err := ReadExactJob(ctx, db, account, target)
	if errors.Is(err, sql.ErrNoRows) {
		return reviewmodel.Job{}, reviewmodel.ErrRetryStale
	}
	return job, err
}

func (s *Store) EnqueueSelected(ctx context.Context, account string, revision uint64, displayed *reviewmodel.RetryRequest, current reviewmodel.Target, now time.Time) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	settings, err := ReadSettings(ctx, tx)
	if err != nil {
		return err
	}
	if settings.Revision != revision || !strings.EqualFold(settings.Account, account) {
		return reviewmodel.ErrConflict
	}
	if !settings.Connected() {
		return reviewmodel.ErrReviewDisconnected
	}
	if displayed != nil {
		if _, err := DisplayedReview(ctx, tx, account, *displayed); err != nil {
			return err
		}
	}
	if current.Closed || current.Draft || (!settings.Watches(current.Repository) && !current.Requested) {
		// A newly observed draft/closed head still supersedes prior evidence.
		if err := EnqueueJobs(ctx, tx, account, []reviewmodel.Target{current}, nil, now); err != nil {
			return err
		}
		if err := tx.Commit(); err != nil {
			return err
		}
		return reviewmodel.ErrRetryStale
	}
	current.Source = reviewmodel.SourceRepository
	if current.Requested {
		current.Source = reviewmodel.SourceRequested
	}
	if err := EnqueueJobs(ctx, tx, account, []reviewmodel.Target{current}, []reviewmodel.Target{current}, now); err != nil {
		return err
	}
	job, err := ReadJob(ctx, tx, account, current.Repository, current.Number, current.HeadSHA)
	if err != nil {
		return err
	}
	if job.Status == "failed" || job.Status == "stale" {
		if err := ResetReviewForRetry(ctx, tx, settings, job, current, true, now); err != nil {
			return err
		}
	} else if job.Status == "queued" || job.Status == "reviewing" {
		if _, err := tx.ExecContext(ctx, `UPDATE review_jobs SET manual_review=1
 WHERE account=? AND repository=? AND number=? AND head_sha=? AND base_sha=? AND selected_for_head=1`, account, job.Repository, job.Number, job.HeadSHA, job.BaseSHA); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func SeedEvidence(ctx context.Context, tx *sql.Tx, job reviewmodel.Job, policy reviewmodel.RepositoryPolicy, now time.Time) error {
	encoded, err := json.Marshal(policy)
	if err != nil {
		return err
	}
	tests := []reviewmodel.VMTestAttempt{}
	var testDue any
	if len(policy.TestProfiles) > 0 || len(policy.TestCommand) > 0 {
		a, err := reviewmodel.NewTestAttempt(policy, "", job.BaseSHA, 1, now)
		if err != nil {
			return err
		}
		tests = append(tests, a)
		testDue = now.UnixMilli()
	}
	attempts, err := json.Marshal(tests)
	if err != nil {
		return err
	}
	var key [16]byte
	if _, err := rand.Read(key[:]); err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `UPDATE review_jobs SET policy=?,checks='{"status":"queued"}',tests=?,checks_due=?,test_due=?,evidence_key=?
  WHERE account=? AND repository=? AND number=? AND head_sha=? AND base_sha=? AND policy IS NULL`, string(encoded), string(attempts), now.UnixMilli(), testDue, hex.EncodeToString(key[:]), job.Account, job.Repository, job.Number, job.HeadSHA, job.BaseSHA)
	return err
}

func (s *Store) DueEvidenceJob(ctx context.Context, stage string, now time.Time) (reviewmodel.Job, error) {
	due := "test_due"
	if stage == "checks" {
		due = "checks_due"
	}
	return ScanJob(s.db.QueryRowContext(ctx, "SELECT "+JobFields+" FROM review_jobs WHERE account=(SELECT github_account FROM review_settings) AND "+due+"<=? ORDER BY "+due+", repository,number LIMIT 1", now.UnixMilli()))
}

func (s *Store) UpdateChecks(ctx context.Context, job reviewmodel.Job, key string, result reviewmodel.Checks, due any) error {
	encoded, err := json.Marshal(result)
	if err != nil {
		return err
	}
	_, err = s.db.ExecContext(ctx, `UPDATE review_jobs SET checks=?,checks_due=? WHERE account=? AND repository=? AND number=? AND head_sha=? AND base_sha=? AND evidence_key=?`,
		string(encoded), due, job.Account, job.Repository, job.Number, job.HeadSHA, job.BaseSHA, key)
	return err
}

func SaveTestAttempts(ctx context.Context, db EvidenceWriter, job reviewmodel.Job, key string, tests []reviewmodel.VMTestAttempt, due any) error {
	encoded, err := json.Marshal(tests)
	if err != nil {
		return err
	}
	_, err = db.ExecContext(ctx, `UPDATE review_jobs SET tests=?,test_due=? WHERE account=? AND repository=? AND number=? AND base_sha=? AND head_sha=? AND evidence_key=?`,
		string(encoded), due, job.Account, job.Repository, job.Number, job.BaseSHA, job.HeadSHA, key)
	return err
}

func QueueQuickTest(ctx context.Context, tx *sql.Tx, job reviewmodel.Job, policy reviewmodel.RepositoryPolicy, testID string, attempt int, exactComparison bool) error {
	now := time.Now().UTC()
	next, err := reviewmodel.NewTestAttempt(policy, testID, job.BaseSHA, attempt+1, now)
	if err != nil {
		return err
	}
	next.ExactComparison = exactComparison
	tests := append(job.Evidence.Tests, next)
	if err := SaveTestAttempts(ctx, tx, job, job.EvidenceKey, tests, now.UnixMilli()); err != nil {
		return reviewmodel.ErrStore
	}
	return nil
}

func (s *Store) RefreshChecks(ctx context.Context, req reviewmodel.RetryRequest) error {
	if !req.Valid() {
		return reviewmodel.ErrInvalid
	}
	err := sqlitemigrate.WithTransaction(ctx, s.db, func(tx *sql.Tx) error {
		settings, err := ReadSettings(ctx, tx)
		if err != nil {
			return reviewmodel.ErrStore
		}
		if settings.Revision != req.Revision {
			return reviewmodel.ErrConflict
		}
		job, err := ReadJob(ctx, tx, settings.Account, req.Repository, req.Number, req.HeadSHA)
		if errors.Is(err, sql.ErrNoRows) {
			return reviewmodel.ErrRetryStale
		}
		if err != nil {
			return reviewmodel.ErrStore
		}
		if job.Evidence == nil || job.Status == "stale" || job.BaseSHA != req.BaseSHA || settings.Account == "" {
			return reviewmodel.ErrRetryStale
		}
		if _, err := tx.ExecContext(ctx, `UPDATE review_jobs SET checks_due=COALESCE(checks_due, ?) WHERE account=? AND repository=? AND number=? AND head_sha=? AND base_sha=?`,
			time.Now().UnixMilli(), settings.Account, job.Repository, job.Number, job.HeadSHA, job.BaseSHA); err != nil {
			return reviewmodel.ErrStore
		}
		return nil
	})
	if err != nil && !errors.Is(err, reviewmodel.ErrConflict) && !errors.Is(err, reviewmodel.ErrRetryStale) && !errors.Is(err, reviewmodel.ErrStore) {
		return reviewmodel.ErrStore
	}
	return err
}

func (s *Store) PrepareQuickTestConfirm(ctx context.Context, req reviewmodel.RetryRequest, recommendationID string, recommend func(reviewmodel.Job, reviewmodel.SavedSettings) *reviewmodel.QuickTestRecommendation) (reviewmodel.Job, reviewmodel.SavedSettings, error) {
	before, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return reviewmodel.Job{}, reviewmodel.SavedSettings{}, reviewmodel.ErrStore
	}
	job, saved, _, err := readQuickTestCandidate(ctx, before, req, recommendationID, recommend)
	if closeErr := before.Rollback(); closeErr != nil && err == nil {
		return reviewmodel.Job{}, reviewmodel.SavedSettings{}, reviewmodel.ErrStore
	}
	return job, saved, err
}

func (s *Store) CommitQuickTestConfirm(ctx context.Context, req reviewmodel.RetryRequest, recommendationID string, recommend func(reviewmodel.Job, reviewmodel.SavedSettings) *reviewmodel.QuickTestRecommendation) error {
	err := sqlitemigrate.WithTransaction(ctx, s.db, func(tx *sql.Tx) error {
		job, saved, rec, err := readQuickTestCandidate(ctx, tx, req, recommendationID, recommend)
		if err != nil {
			return err
		}
		return QueueQuickTest(ctx, tx, job, saved.Policy(job.Repository), rec.TestID, rec.LatestAttempt, true)
	})
	if err != nil && !errors.Is(err, reviewmodel.ErrConflict) && !errors.Is(err, reviewmodel.ErrRetryStale) && !errors.Is(err, reviewmodel.ErrStore) {
		return reviewmodel.ErrStore
	}
	return err
}

func readQuickTestCandidate(ctx context.Context, tx *sql.Tx, req reviewmodel.RetryRequest, recommendationID string, recommend func(reviewmodel.Job, reviewmodel.SavedSettings) *reviewmodel.QuickTestRecommendation) (reviewmodel.Job, reviewmodel.SavedSettings, *reviewmodel.QuickTestRecommendation, error) {
	saved, err := ReadSettings(ctx, tx)
	if err != nil {
		return reviewmodel.Job{}, saved, nil, reviewmodel.ErrStore
	}
	if saved.Revision != req.Revision {
		return reviewmodel.Job{}, saved, nil, reviewmodel.ErrConflict
	}
	job, err := ReadJob(ctx, tx, saved.Account, req.Repository, req.Number, req.HeadSHA)
	if errors.Is(err, sql.ErrNoRows) || err == nil && job.BaseSHA != req.BaseSHA {
		return reviewmodel.Job{}, saved, nil, reviewmodel.ErrRetryStale
	}
	if err != nil || LoadCandidateView(ctx, tx, &job) != nil {
		return reviewmodel.Job{}, saved, nil, reviewmodel.ErrStore
	}
	rec := recommend(job, saved)
	if rec == nil || rec.ID != recommendationID || rec.Status != "run" {
		return reviewmodel.Job{}, saved, nil, reviewmodel.ErrRetryStale
	}
	return job, saved, rec, nil
}

func (s *Store) CommitRetrySelectedTest(ctx context.Context, account string, req reviewmodel.RetryRequest, current reviewmodel.Target, attempt int, testID string, matchesJob func(reviewmodel.Config, reviewmodel.Job, reviewmodel.Target) bool, lastAttempt func([]reviewmodel.VMTestAttempt) (int, bool)) error {
	err := sqlitemigrate.WithTransaction(ctx, s.db, func(tx *sql.Tx) error {
		settings, err := ReadSettings(ctx, tx)
		if err != nil {
			return reviewmodel.ErrStore
		}
		if settings.Revision != req.Revision {
			return reviewmodel.ErrConflict
		}
		job, err := ReadJob(ctx, tx, account, req.Repository, req.Number, req.HeadSHA)
		if errors.Is(err, sql.ErrNoRows) {
			return reviewmodel.ErrRetryStale
		}
		if err != nil {
			return reviewmodel.ErrStore
		}
		if !matchesJob(settings.Config, job, current) || job.BaseSHA != req.BaseSHA || job.Status == "stale" || job.Evidence == nil {
			return reviewmodel.ErrRetryStale
		}
		latest, idle := lastAttempt(job.Evidence.Tests)
		if !idle || latest != attempt {
			return reviewmodel.ErrRetryStale
		}
		return QueueQuickTest(ctx, tx, job, settings.Policy(job.Repository), testID, attempt, false)
	})
	if err != nil && !errors.Is(err, reviewmodel.ErrConflict) && !errors.Is(err, reviewmodel.ErrRetryStale) && !errors.Is(err, reviewmodel.ErrStore) {
		return reviewmodel.ErrStore
	}
	return err
}
