package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/githubreview/internal/reviewmodel"
	"github.com/cofy-x/axv/apps/server/internal/platform/sqlitemigrate"
)

func ComparisonReplay(ctx context.Context, db RowQuerier, q reviewmodel.ComparisonRequest) (bool, error) {
	var same bool
	err := db.QueryRowContext(ctx, `SELECT c.account=? AND c.repository=? AND c.number=? AND c.base_sha=? AND c.head_sha=? AND v.candidate_id=?
  AND json_extract(v.result,'$.runtime.id')=? AND json_extract(v.result,'$.assertion')=?
  FROM review_candidate_comparisons v JOIN review_candidates c ON c.id=v.candidate_id WHERE v.id=?`,
		q.Account, q.Repository, q.Number, q.BaseSHA, q.HeadSHA, q.CandidateID, q.RuntimeID, q.Assertion, q.RequestID).Scan(&same)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err == nil && !same {
		return false, reviewmodel.ErrConflict
	}
	return same, err
}

func CandidateOnComparison(ctx context.Context, db RowQuerier, j reviewmodel.Job, candidateID string) (bool, error) {
	var ok bool
	err := db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM review_candidates WHERE id=? AND account=? AND repository=? AND number=? AND base_sha=? AND head_sha=? AND review_key=?)`,
		candidateID, j.Account, j.Repository, j.Number, j.BaseSHA, j.HeadSHA, j.EvidenceKey).Scan(&ok)
	return ok, err
}

func InsertCandidateComparison(ctx context.Context, tx *sql.Tx, run reviewmodel.CandidateComparison) error {
	payload, err := json.Marshal(run)
	if err != nil {
		return err
	}
	res, err := tx.ExecContext(ctx, `INSERT INTO review_candidate_comparisons(id,candidate_id,status,updated_at,result) VALUES(?,?,'queued',?,?) ON CONFLICT DO NOTHING`,
		run.ID, run.CandidateID, run.CreatedAt.UnixMilli(), string(payload))
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n != 1 {
		return reviewmodel.ErrComparisonBusy
	}
	return nil
}

func (s *Store) NextComparison(ctx context.Context) (reviewmodel.CandidateComparison, error) {
	var v reviewmodel.CandidateComparison
	var raw string
	err := s.db.QueryRowContext(ctx, `SELECT result,version FROM review_candidate_comparisons WHERE status IN ('queued','running') ORDER BY updated_at,rowid LIMIT 1`).Scan(&raw, &v.Version)
	if err != nil {
		return v, err
	}
	err = json.Unmarshal([]byte(raw), &v)
	return v, err
}

func (s *Store) SaveComparison(ctx context.Context, previous, next reviewmodel.CandidateComparison) error {
	payload, err := json.Marshal(next)
	if err != nil {
		return err
	}
	r, err := s.db.ExecContext(ctx, `UPDATE review_candidate_comparisons SET status=?,updated_at=?,result=?,version=version+1 WHERE id=? AND version=? AND status IN ('queued','running')`,
		next.Status, next.UpdatedAt.UnixMilli(), string(payload), previous.ID, previous.Version)
	if err != nil {
		return err
	}
	n, err := r.RowsAffected()
	if err == nil && n != 1 {
		return reviewmodel.ErrConflict
	}
	return err
}

func (s *Store) ComparisonCurrent(ctx context.Context, v reviewmodel.CandidateComparison) (bool, error) {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	cfg, err := ReadSettings(ctx, tx)
	if err != nil {
		return false, err
	}
	if !strings.EqualFold(cfg.Account, v.Account) || !cfg.Watches(v.Repository) {
		return false, nil
	}
	j, err := ReadJob(ctx, tx, v.Account, v.Repository, v.Number, v.HeadSHA)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if !reviewmodel.ComparisonEligible(j) || j.BaseSHA != v.BaseSHA || j.MergeBaseSHA != v.MergeBaseSHA {
		return false, nil
	}
	if v.ScenarioID != "" {
		return AutomaticComparisonAllowed(ctx, tx, cfg, j, v)
	}
	return CandidateOnComparison(ctx, tx, j, v.CandidateID)
}

func ComparisonByID(ctx context.Context, db RowQuerier, id string) (reviewmodel.CandidateComparison, error) {
	var run reviewmodel.CandidateComparison
	var raw string
	if err := db.QueryRowContext(ctx, `SELECT result FROM review_candidate_comparisons WHERE id=?`, id).Scan(&raw); err != nil {
		return run, err
	}
	err := json.Unmarshal([]byte(raw), &run)
	return run, err
}

func (s *Store) ComparisonDetail(ctx context.Context, id, observedAccount string) (reviewmodel.CandidateComparison, error) {
	var v reviewmodel.CandidateComparison
	var data string
	err := s.db.QueryRowContext(ctx, `SELECT v.result FROM review_candidate_comparisons v
 JOIN review_candidates c ON c.id=v.candidate_id
 JOIN review_settings settings ON settings.singleton=1 AND settings.github_account=c.account COLLATE NOCASE
 WHERE v.id=? AND (?='' OR c.account=?)`, id, observedAccount, observedAccount).Scan(&data)
	if errors.Is(err, sql.ErrNoRows) {
		return v, reviewmodel.ErrComparisonNotFound
	}
	if err != nil {
		return v, err
	}
	err = json.Unmarshal([]byte(data), &v)
	return v, err
}

func (s *Store) RequestComparisonCheck(ctx context.Context, q reviewmodel.ComparisonRequest) (reviewmodel.SavedSettings, bool, error) {
	cfg, err := s.Settings(ctx)
	if err != nil {
		return cfg, false, err
	}
	if !strings.EqualFold(q.Account, cfg.Account) {
		return cfg, false, reviewmodel.ErrConflict
	}
	if replay, err := ComparisonReplay(ctx, s.db, q); err != nil || replay {
		return cfg, replay, err
	}
	if cfg.Revision != q.Revision || !cfg.Watches(q.Repository) {
		return cfg, false, reviewmodel.ErrConflict
	}
	return cfg, false, nil
}

func (s *Store) InsertComparisonForCurrent(ctx context.Context, q reviewmodel.ComparisonRequest, current reviewmodel.Target, matchesJob func(reviewmodel.Config, reviewmodel.Job, reviewmodel.Target) bool) error {
	return sqlitemigrate.WithTransaction(ctx, s.db, func(tx *sql.Tx) error {
		cfg, err := ReadSettings(ctx, tx)
		if err != nil {
			return err
		}
		if !strings.EqualFold(q.Account, cfg.Account) {
			return reviewmodel.ErrConflict
		}
		if replay, err := ComparisonReplay(ctx, tx, q); err != nil || replay {
			return err
		}
		if cfg.Revision != q.Revision || !cfg.Watches(q.Repository) {
			return reviewmodel.ErrConflict
		}
		runtime, ok := cfg.Policy(q.Repository).ComparisonRuntime(q.RuntimeID)
		if !ok {
			return reviewmodel.ErrConflict
		}
		j, err := ReadJob(ctx, tx, cfg.Account, q.Repository, q.Number, q.HeadSHA)
		if errors.Is(err, sql.ErrNoRows) {
			return reviewmodel.ErrRetryStale
		}
		if err != nil {
			return err
		}
		if !reviewmodel.ComparisonEligible(j) || j.BaseSHA != q.BaseSHA || !matchesJob(cfg.Config, j, current) {
			return reviewmodel.ErrRetryStale
		}
		owned, err := CandidateOnComparison(ctx, tx, j, q.CandidateID)
		if err != nil {
			return err
		}
		if !owned {
			return reviewmodel.ErrCandidateConflict
		}
		run := reviewmodel.NewCandidateComparison(j, q.CandidateID, q.RequestID, runtime, q.Assertion, time.Now().UTC())
		return InsertCandidateComparison(ctx, tx, run)
	})
}

type ComparisonBaseState struct {
	Base        string
	Merge       string
	Equivalent  string
	Observed    string
	EvidenceKey string
}

func (s *Store) LookupComparisonTarget(ctx context.Context, account string, target reviewmodel.Target) (ComparisonBaseState, bool, error) {
	var state ComparisonBaseState
	err := s.db.QueryRowContext(ctx, `SELECT base_sha,merge_base_sha,equivalent_base_sha,observed_base_sha,COALESCE(evidence_key,'') FROM review_jobs
 WHERE account=? AND repository=? AND number=? AND head_sha=? AND selected_for_head=1 AND (policy IS NOT NULL OR status IN ('analyzed','clean','published'))`,
		account, target.Repository, target.Number, target.HeadSHA).Scan(&state.Base, &state.Merge, &state.Equivalent, &state.Observed, &state.EvidenceKey)
	if errors.Is(err, sql.ErrNoRows) {
		return state, false, nil
	}
	if err != nil {
		return state, false, err
	}
	return state, true, nil
}

func (s *Store) RestoreEquivalentBase(ctx context.Context, account string, target reviewmodel.Target, state ComparisonBaseState) error {
	_, err := s.db.ExecContext(ctx, `UPDATE review_jobs SET merge_base_sha=?,equivalent_base_sha=?,
 status=CASE WHEN status='stale' AND comparison_saved_status<>'' THEN comparison_saved_status ELSE status END,
 error=CASE WHEN status='stale' AND comparison_saved_status<>'' THEN '' ELSE error END, comparison_saved_status='',
 observed_base_sha=CASE WHEN status<>'stale' OR comparison_saved_status<>'' THEN '' ELSE observed_base_sha END
 WHERE account=? AND repository=? AND number=? AND head_sha=? AND base_sha=? AND selected_for_head=1
 AND COALESCE(evidence_key,'')=? AND observed_base_sha=?`, state.Merge, target.BaseSHA, account, target.Repository, target.Number, target.HeadSHA, state.Base, state.EvidenceKey, state.Observed)
	return err
}
