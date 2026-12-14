package store

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/cofy-x/axv/apps/server/internal/githubreview/internal/reviewmodel"
	"github.com/cofy-x/axv/apps/server/internal/platform/sqlitemigrate"
)

func (s *Store) SaveCandidateCommentDraft(ctx context.Context, r reviewmodel.CandidateCommentDraftRequest, now time.Time) error {
	if !r.Valid() {
		return reviewmodel.ErrInvalid
	}
	body := strings.ReplaceAll(r.Body, "\r\n", "\n")
	if !utf8.ValidString(body) || len(body) > reviewmodel.MaxCommentDraftBytes || strings.TrimSpace(body) == "" || strings.IndexFunc(body, func(r rune) bool {
		return unicode.IsControl(r) && r != '\n' && r != '\t'
	}) >= 0 {
		return reviewmodel.ErrInvalid
	}
	return sqlitemigrate.WithTransaction(ctx, s.db, func(tx *sql.Tx) error {
		anchorSHA, err := currentCandidateDraftAnchor(ctx, tx, r)
		if err != nil {
			return err
		}
		var result sql.Result
		if r.Revision == 0 {
			result, err = InsertCandidateCommentDraft(ctx, tx, r.CandidateID, body, anchorSHA, now)
		} else {
			result, err = tx.ExecContext(ctx, `UPDATE review_candidate_comment_drafts SET body=?,updated_at=?,revision=revision+1,reviewed_at=NULL
			WHERE candidate_id=? AND revision=? AND anchor_sha=?`, body, now.UnixMilli(), r.CandidateID, r.Revision, anchorSHA)
		}
		return verifyCandidateDraftRows(result, err)
	})
}

func (s *Store) SetCandidateCommentDraftReviewed(ctx context.Context, r reviewmodel.CandidateCommentDraftRequest, reviewed bool, now time.Time) error {
	if !r.Valid() || r.Revision == 0 {
		return reviewmodel.ErrInvalid
	}
	return sqlitemigrate.WithTransaction(ctx, s.db, func(tx *sql.Tx) error {
		anchorSHA, err := currentCandidateDraftAnchor(ctx, tx, r)
		if err != nil {
			return err
		}
		result, err := tx.ExecContext(ctx, `UPDATE review_candidate_comment_drafts SET reviewed_at=CASE WHEN ? THEN COALESCE(reviewed_at,?) ELSE NULL END
		WHERE candidate_id=? AND revision=? AND anchor_sha=?`, reviewed, now.UnixMilli(), r.CandidateID, r.Revision, anchorSHA)
		return verifyCandidateDraftRows(result, err)
	})
}

func currentCandidateDraftAnchor(ctx context.Context, tx *sql.Tx, r reviewmodel.CandidateCommentDraftRequest) (string, error) {
	settings, err := ReadSettings(ctx, tx)
	if err != nil {
		return "", err
	}
	if !strings.EqualFold(settings.Account, r.Account) {
		return "", reviewmodel.ErrCandidateDraftConflict
	}
	j, err := ReadJob(ctx, tx, settings.Account, r.Repository, r.Number, r.HeadSHA)
	if errors.Is(err, sql.ErrNoRows) {
		return "", reviewmodel.ErrCandidateDraftConflict
	}
	if err != nil {
		return "", err
	}
	if j.BaseSHA != r.BaseSHA || !reviewmodel.CanDraftOnJob(j) {
		return "", reviewmodel.ErrCandidateDraftConflict
	}
	for i, f := range j.Findings {
		if reviewmodel.CandidateID(j, i) == r.CandidateID {
			if anchorSHA := reviewmodel.CommentDraftAnchor(j, f); reviewmodel.CommitSHA.MatchString(anchorSHA) {
				return anchorSHA, nil
			}
			break
		}
	}
	return "", reviewmodel.ErrCandidateDraftConflict
}

func verifyCandidateDraftRows(result sql.Result, err error) error {
	if err != nil {
		return err
	}
	if n, err := result.RowsAffected(); err != nil || n != 1 {
		return reviewmodel.ErrCandidateDraftConflict
	}
	return nil
}

func InsertCandidateCommentDraft(ctx context.Context, tx *sql.Tx, candidateID, body, anchorSHA string, now time.Time) (sql.Result, error) {
	return tx.ExecContext(ctx, `INSERT INTO review_candidate_comment_drafts(candidate_id,body,anchor_sha,updated_at)
		VALUES(?,?,?,?) ON CONFLICT(candidate_id) DO NOTHING`, candidateID, body, anchorSHA, now.UnixMilli())
}
