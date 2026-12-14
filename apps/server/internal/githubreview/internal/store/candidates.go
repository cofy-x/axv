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

func IndexCandidates(ctx context.Context, tx *sql.Tx, j reviewmodel.Job) error {
	if len(j.Findings) == 0 {
		return nil
	}
	var order int64
	if err := tx.QueryRowContext(ctx, `SELECT rowid FROM review_jobs WHERE account=? AND repository=? AND number=? AND base_sha=? AND head_sha=?`, j.Account, j.Repository, j.Number, j.BaseSHA, j.HeadSHA).Scan(&order); err != nil {
		return err
	}
	counts := map[string]int{}
	for _, f := range j.Findings {
		counts[reviewmodel.FindingMatch(f)]++
	}
	for i, f := range j.Findings {
		id := reviewmodel.CandidateID(j, i)
		track := id
		key := reviewmodel.FindingMatch(f)
		// Different line numbers are expected after a push. Only match a unique
		// title at the same path and side with a single historical issue.
		if counts[key] == 1 && f.Path != "" && f.Title != "" {
			var old sql.NullString
			if err := tx.QueryRowContext(ctx, `SELECT CASE WHEN count(DISTINCT track_id)=1 THEN min(track_id) END
             FROM review_candidates WHERE account=? AND repository=? AND number=? AND match_key=? AND
              (job_order<? OR (job_order=? AND (base_sha<>? OR review_key<>?)))`,
				j.Account, j.Repository, j.Number, key, order, order, j.BaseSHA, j.EvidenceKey).Scan(&old); err != nil {
				return err
			}
			if old.Valid {
				track = old.String
			}
		}
		data, err := json.Marshal(f)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO review_candidates(id,account,repository,number,base_sha,head_sha,review_key,job_order,match_key,track_id,finding)
        VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`, id, j.Account, j.Repository, j.Number, j.BaseSHA, j.HeadSHA, j.EvidenceKey, order, key, track, string(data))
		if err != nil {
			return err
		}
	}
	return nil
}

func CandidateOccurrences(ctx context.Context, tx *sql.Tx, j reviewmodel.Job) ([]reviewmodel.CandidateOccurrence, error) {
	return QueryCandidateOccurrences(ctx, tx, j, 0)
}

func QueryCandidateOccurrences(ctx context.Context, tx *sql.Tx, j reviewmodel.Job, currentJob int64) ([]reviewmodel.CandidateOccurrence, error) {
	comparisons := `(SELECT json_group_array(json_remove(v.result,'$.assertion','$.baseline.log','$.head.log','$.baseline.command','$.head.command') ORDER BY v.rowid) FROM review_candidate_comparisons v WHERE v.candidate_id=c.id)`
	draftBody := "COALESCE(d.body,'')"
	validationRun := "COALESCE(json_remove(ar.result,'$.assertion','$.baseline.log','$.head.log','$.baseline.command','$.head.command'),'')"
	args := []any{j.Account, j.Repository, j.Number}
	currentOnly := ""
	if currentJob != 0 {
		comparisons = `COALESCE((SELECT json_array(json_remove(v.result,'$.assertion','$.baseline.log','$.head.log','$.baseline.command','$.head.command'))
			FROM review_candidate_comparisons v WHERE v.candidate_id=c.id ORDER BY v.rowid DESC LIMIT 1),'[]')`
		draftBody = "''"
		// A reused comparison may come from a different current candidate.
		validationRun = "CASE WHEN ar.candidate_id<>c.id THEN " + validationRun + " ELSE '' END"
		currentOnly = " AND c.job_order=? AND c.base_sha=? AND c.head_sha=? AND c.review_key=?"
		args = append(args, currentJob, j.BaseSHA, j.HeadSHA, j.EvidenceKey)
	}
	rows, err := tx.QueryContext(ctx, `SELECT c.id,c.track_id,c.base_sha,c.head_sha,c.finding,CASE WHEN m.resolved=1 THEN 'resolved' ELSE c.status END,c.note,c.revision,c.evidence,c.job_order,
      c.review_key,COALESCE(m.origin_id,''),COALESCE(origin.head_sha,''),COALESCE(origin.base_sha,''),
      `+comparisons+`,
      `+draftBody+`,COALESCE(d.anchor_sha,''),COALESCE(d.revision,0),COALESCE(d.updated_at,0),d.reviewed_at,
      COALESCE(av.state,''),COALESCE(av.reason,''),COALESCE(av.scenario_id,''),COALESCE(sc.name,''),COALESCE(av.comparison_id,''),COALESCE(av.reused,0),COALESCE(ar.status,''),
      `+validationRun+`
      FROM review_candidates c LEFT JOIN review_candidate_followups m ON m.id=c.id LEFT JOIN review_candidates origin ON origin.id=m.origin_id
      LEFT JOIN review_candidate_comment_drafts d ON d.candidate_id=c.id
      LEFT JOIN review_candidate_validations av ON av.candidate_id=c.id LEFT JOIN review_comparison_scenarios sc ON sc.id=av.scenario_id
      LEFT JOIN review_candidate_comparisons ar ON ar.id=av.comparison_id
      WHERE c.account=? AND c.repository=? AND c.number=?`+currentOnly+` ORDER BY c.job_order DESC,c.rowid DESC`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []reviewmodel.CandidateOccurrence
	for rows.Next() {
		var c reviewmodel.CandidateOccurrence
		var finding, evidence, comparisons string
		var draft reviewmodel.CandidateCommentDraft
		var draftUpdated int64
		var draftReviewed sql.NullInt64
		var validation reviewmodel.CandidateAutoValidation
		var runStatus, validationRun string
		if err := rows.Scan(&c.ID, &c.TrackID, &c.BaseSHA, &c.HeadSHA, &finding, &c.Status, &c.Note, &c.Revision, &evidence, &c.Order, &c.ReviewKey, &c.OriginID, &c.OriginHeadSHA, &c.OriginBaseSHA, &comparisons, &draft.Body, &draft.AnchorSHA, &draft.Revision, &draftUpdated, &draftReviewed,
			&validation.State, &validation.Reason, &validation.ScenarioID, &validation.ScenarioName, &validation.ComparisonID, &validation.Reused, &runStatus, &validationRun); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(finding), &c.Finding); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(evidence), &c.Evidence); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(comparisons), &c.Comparisons); err != nil {
			return nil, err
		}
		if draft.Revision > 0 {
			draft.BaseSHA, draft.HeadSHA = c.BaseSHA, c.HeadSHA
			draft.Path, draft.Line, draft.Side = c.Path, c.Line, c.Side
			if draft.Side == "" {
				draft.Side = "head"
			}
			draft.UpdatedAt = time.UnixMilli(draftUpdated).UTC()
			if draftReviewed.Valid {
				at := time.UnixMilli(draftReviewed.Int64).UTC()
				draft.ReviewedAt = &at
			}
			draft.Stale = !reviewmodel.CanDraftOnJob(j) || c.BaseSHA != j.BaseSHA || c.HeadSHA != j.HeadSHA || c.ReviewKey != j.EvidenceKey || draft.AnchorSHA != reviewmodel.CommentDraftAnchor(j, c.Finding)
			c.CommentDraft = &draft
		}
		if validation.State != "" {
			switch {
			case !reviewmodel.ExactScenarioJob(j) || c.BaseSHA != j.BaseSHA || c.HeadSHA != j.HeadSHA || c.ReviewKey != j.EvidenceKey:
				validation.State, validation.Reason = "stale", "This validation belongs to an earlier PR comparison."
			case validation.State == "queued" && runStatus == "running":
				validation.State, validation.Reason = "running", "Comparing the common ancestor and PR head on the dedicated VM."
			case validation.State == "verified" && (c.Status == "pending" || c.Status == "confirmed"):
				validation.Suggestion = &reviewmodel.CandidateValidationSuggestion{Status: "confirmed"}
			}
			c.AutoValidation = &validation
			if err := reviewmodel.IncludedValidationComparison(validationRun, &c); err != nil {
				return nil, err
			}
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

func LoadCandidateView(ctx context.Context, tx *sql.Tx, j *reviewmodel.Job) error {
	occurrences, err := CandidateOccurrences(ctx, tx, *j)
	if err != nil {
		return err
	}
	if len(occurrences) == 0 {
		return nil
	}
	var order int64
	if err := tx.QueryRowContext(ctx, "SELECT rowid FROM review_jobs WHERE account=? AND repository=? AND number=? AND head_sha=? AND base_sha=?", j.Account, j.Repository, j.Number, j.HeadSHA, j.BaseSHA).Scan(&order); err != nil {
		return err
	}
	positions := make(map[string]reviewmodel.CandidateOccurrence, len(occurrences))
	for _, c := range occurrences {
		positions[c.ID] = c
	}
	withHistory := func(c reviewmodel.CandidateOccurrence, index int) reviewmodel.Candidate {
		candidate := reviewmodel.Candidate{CandidateOccurrence: c, Index: index, History: []reviewmodel.CandidateOccurrence{}}
		for _, past := range occurrences {
			if past.ID != c.ID && past.TrackID == c.TrackID && past.Order <= order {
				candidate.History = append(candidate.History, past)
			}
		}
		return candidate
	}
	for i := range j.Findings {
		c, ok := positions[reviewmodel.CandidateID(*j, i)]
		if !ok {
			return errors.New("Missing local candidate occurrence")
		}
		j.Candidates = append(j.Candidates, withHistory(c, i))
	}
	seenTracks := map[string]bool{}
	for _, c := range occurrences {
		current := c.Order == order && c.HeadSHA == j.HeadSHA && c.BaseSHA == j.BaseSHA && c.ReviewKey == j.EvidenceKey
		if current && c.OriginID != "" {
			j.Followups = append(j.Followups, withHistory(c, -1))
		}
		if !current && c.Order <= order && !seenTracks[c.TrackID] {
			j.PreviousCandidates = append(j.PreviousCandidates, c)
			seenTracks[c.TrackID] = true
		}
	}
	if len(j.Candidates) > 0 || len(j.Followups) > 0 {
		j.EvidenceOptions = reviewmodel.CandidateEvidence(*j)
	}
	return nil
}

func (s *Store) SaveCandidate(ctx context.Context, r reviewmodel.CandidateDecision) error {
	if !r.Target.Valid() || !reviewmodel.AccountName.MatchString(r.Account) || !reviewmodel.CandidateIDPattern.MatchString(r.CandidateID) || r.Revision < 1 || !reviewmodel.ValidCandidateNote(r.Note) ||
		r.EvidenceIDs == nil || len(r.EvidenceIDs) > 16 || (r.Status != "pending" && r.Status != "confirmed" && r.Status != "false_positive" && r.Status != "resolved") ||
		(r.PreviousID != "" && !reviewmodel.CandidateIDPattern.MatchString(r.PreviousID)) {
		return reviewmodel.ErrInvalid
	}
	return sqlitemigrate.WithTransaction(ctx, s.db, func(tx *sql.Tx) error {
		settings, err := ReadSettings(ctx, tx)
		if err != nil {
			return err
		}
		if !strings.EqualFold(settings.Account, r.Account) {
			return reviewmodel.ErrCandidateConflict
		}
		j, err := ReadJob(ctx, tx, settings.Account, r.Repository, r.Number, r.HeadSHA)
		if errors.Is(err, sql.ErrNoRows) {
			return reviewmodel.ErrCandidateConflict
		}
		if err != nil {
			return err
		}
		if j.BaseSHA != r.BaseSHA || (j.Status != "analyzed" && j.Status != "clean" && j.Status != "published" && j.Status != "publishing") {
			return reviewmodel.ErrCandidateConflict
		}
		if err := LoadCandidateView(ctx, tx, &j); err != nil {
			return err
		}
		var selected *reviewmodel.Candidate
		current := append(j.Candidates, j.Followups...)
		for i := range current {
			if current[i].ID == r.CandidateID {
				selected = &current[i]
				break
			}
		}
		if selected == nil || selected.Revision != r.Revision {
			return reviewmodel.ErrCandidateConflict
		}
		if r.Status == "resolved" && selected.OriginID == "" {
			return reviewmodel.ErrInvalid
		}
		available := map[string]reviewmodel.EvidenceItem{}
		for _, set := range [][]reviewmodel.EvidenceItem{selected.Evidence, j.EvidenceOptions} {
			for _, v := range set {
				available[v.ID] = v
			}
		}
		links := make([]reviewmodel.EvidenceItem, 0, len(r.EvidenceIDs))
		for _, id := range r.EvidenceIDs {
			v, ok := available[id]
			if !ok {
				return reviewmodel.ErrCandidateConflict
			}
			links = append(links, v)
			delete(available, id)
		}
		track := selected.TrackID
		if r.PreviousID != "" {
			found := false
			for _, older := range j.PreviousCandidates {
				if older.ID == r.PreviousID {
					track = older.TrackID
					found = true
					break
				}
			}
			if !found {
				return reviewmodel.ErrCandidateConflict
			}
			for _, other := range current {
				if other.ID != selected.ID && other.TrackID == track {
					return reviewmodel.ErrCandidateConflict
				}
			}
		}
		encoded, err := json.Marshal(links)
		if err != nil {
			return err
		}
		status := r.Status
		if selected.OriginID != "" {
			if r.PreviousID != "" {
				return reviewmodel.ErrInvalid
			}
			if _, err := tx.ExecContext(ctx, "UPDATE review_candidate_followups SET resolved=? WHERE id=?", r.Status == "resolved", selected.ID); err != nil {
				return err
			}
			if r.Status == "resolved" {
				status = "pending"
			}
		}
		result, err := tx.ExecContext(ctx, `UPDATE review_candidates SET status=?,note=?,evidence=?,track_id=?,revision=revision+1 WHERE id=? AND revision=?`, status, strings.TrimSpace(r.Note), string(encoded), track, r.CandidateID, r.Revision)
		if err != nil {
			return err
		}
		if n, err := result.RowsAffected(); err != nil || n != 1 {
			return reviewmodel.ErrCandidateConflict
		}
		return nil
	})
}

// FollowCandidate carries a previously reported issue into a reviewed revision where the model did not report it.
func (s *Store) FollowCandidate(ctx context.Context, r reviewmodel.CandidateDecision) error {
	if !r.Target.Valid() || !reviewmodel.AccountName.MatchString(r.Account) || !reviewmodel.CandidateIDPattern.MatchString(r.PreviousID) {
		return reviewmodel.ErrInvalid
	}
	return sqlitemigrate.WithTransaction(ctx, s.db, func(tx *sql.Tx) error {
		settings, err := ReadSettings(ctx, tx)
		if err != nil {
			return err
		}
		if !strings.EqualFold(settings.Account, r.Account) {
			return reviewmodel.ErrCandidateConflict
		}
		job, err := ReadJob(ctx, tx, settings.Account, r.Repository, r.Number, r.HeadSHA)
		if errors.Is(err, sql.ErrNoRows) {
			return reviewmodel.ErrCandidateConflict
		}
		if err != nil {
			return err
		}
		if job.BaseSHA != r.BaseSHA || (job.Status != "analyzed" && job.Status != "clean" && job.Status != "published") {
			return reviewmodel.ErrCandidateConflict
		}
		if err := LoadCandidateView(ctx, tx, &job); err != nil {
			return err
		}
		var prior *reviewmodel.CandidateOccurrence
		for i := range job.PreviousCandidates {
			if job.PreviousCandidates[i].ID == r.PreviousID {
				prior = &job.PreviousCandidates[i]
				break
			}
		}
		if prior == nil {
			return reviewmodel.ErrCandidateConflict
		}
		for _, model := range job.Candidates {
			if model.TrackID == prior.TrackID {
				return reviewmodel.ErrCandidateConflict
			}
		}
		for _, manual := range job.Followups {
			if manual.TrackID == prior.TrackID {
				return nil
			}
		}
		id := reviewmodel.ReviewDigest("followup", strings.ToLower(settings.Account), strings.ToLower(job.Repository), job.Number, job.BaseSHA, job.HeadSHA, job.EvidenceKey, prior.TrackID)
		entry, err := json.Marshal(prior.Finding)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO review_candidates(id,account,repository,number,base_sha,head_sha,review_key,job_order,match_key,track_id,finding)
         SELECT ?,account,repository,number,base_sha,head_sha,COALESCE(evidence_key,''),rowid,?,?,? FROM review_jobs
         WHERE account=? AND repository=? AND number=? AND head_sha=? AND base_sha=?`, id, reviewmodel.FindingMatch(prior.Finding), prior.TrackID, string(entry), settings.Account, job.Repository, job.Number, job.HeadSHA, job.BaseSHA)
		if err != nil {
			return err
		}
		origin := prior.ID
		if prior.OriginID != "" {
			origin = prior.OriginID
		}
		_, err = tx.ExecContext(ctx, "INSERT INTO review_candidate_followups(id,origin_id) VALUES(?,?)", id, origin)
		return err
	})
}
