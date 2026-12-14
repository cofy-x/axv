package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode"

	"github.com/cofy-x/axv/apps/server/internal/githubreview/internal/reviewmodel"
	"github.com/cofy-x/axv/apps/server/internal/platform/sqlitemigrate"
)

type ScenarioQuery interface {
	RowQuerier
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

const ApprovedScenariosSelect = `SELECT s.id,s.repository,s.name,s.path,s.title,s.side,s.match_key,s.source_comparison_id,json_remove(c.result,'$.baseline.log','$.head.log')
	FROM review_comparison_scenarios s JOIN review_candidate_comparisons c ON c.id=s.source_comparison_id WHERE s.account=?`

func ApprovedComparisonScenarios(ctx context.Context, db ScenarioQuery, account string) (map[string][]reviewmodel.ApprovedScenario, error) {
	return QueryApprovedComparisonScenarios(ctx, db, ApprovedScenariosSelect+" ORDER BY s.rowid", account)
}

func QueryApprovedComparisonScenarios(ctx context.Context, db ScenarioQuery, query string, args ...any) (map[string][]reviewmodel.ApprovedScenario, error) {
	rows, err := db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	byRepo := map[string][]reviewmodel.ApprovedScenario{}
	for rows.Next() {
		var scenario reviewmodel.ApprovedScenario
		var repository, payload string
		if err := rows.Scan(&scenario.ID, &repository, &scenario.Name, &scenario.Path, &scenario.Title, &scenario.Side, &scenario.MatchKey, &scenario.SourceComparisonID, &payload); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(payload), &scenario.Source); err != nil {
			return nil, err
		}
		key := strings.ToLower(repository)
		byRepo[key] = append(byRepo[key], scenario)
	}
	return byRepo, rows.Err()
}

func (s *Store) ReviewScenarioOffers(ctx context.Context, started reviewmodel.Job) ([]reviewmodel.ReviewScenarioOffer, error) {
	if started.Evidence == nil || !started.Evidence.Policy.AutoCandidateValidation {
		return nil, nil
	}
	policy := started.Evidence.Policy
	byRepo, err := QueryApprovedComparisonScenarios(ctx, s.db, ApprovedScenariosSelect+" AND s.repository=? ORDER BY s.rowid LIMIT 8", started.Account, started.Repository)
	if err != nil {
		return nil, err
	}
	var offers []reviewmodel.ReviewScenarioOffer
	for _, entry := range byRepo[strings.ToLower(started.Repository)] {
		if !reviewmodel.CandidateIDPattern.MatchString(entry.ID) || !reviewmodel.ValidReviewPath(entry.Path) || len(entry.Path) > 1024 ||
			!reviewmodel.ScenarioRuntimeMatches(policy, entry.Source.Runtime) || !reviewmodel.ValidComparisonAssertion(entry.Source.Assertion) || !reviewmodel.VerifiedScenarioDifferential(entry.Source) {
			continue
		}
		offers = append(offers, reviewmodel.ReviewScenarioOffer{ID: entry.ID, Name: entry.Name, Path: entry.Path, Title: entry.Title, Side: entry.Side})
	}
	return offers, nil
}

type CandidateValidationWork struct {
	Job       reviewmodel.Job
	Candidate reviewmodel.Candidate
	Scenario  reviewmodel.ApprovedScenario
	Policy    reviewmodel.SavedSettings
}

func (s *Store) NextCandidateValidation(ctx context.Context, vmReady func(string) bool) (CandidateValidationWork, error) {
	var work CandidateValidationWork
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return work, err
	}
	defer tx.Rollback()
	cfg, err := ReadSettings(ctx, tx)
	if err != nil {
		return work, err
	}
	if cfg.Account == "" {
		return work, sql.ErrNoRows
	}
	byRepo, err := ApprovedComparisonScenarios(ctx, tx, cfg.Account)
	if err != nil {
		return work, err
	}
	for _, repo := range cfg.Repositories {
		policy := cfg.Policy(repo)
		approved := byRepo[strings.ToLower(repo)]
		if !policy.AutoCandidateValidation || !vmReady(repo) {
			continue
		}
		for _, scenario := range approved {
			var count int
			for _, other := range approved {
				if other.MatchKey == scenario.MatchKey {
					count++
				}
			}
			if count != 1 || !reviewmodel.ScenarioRuntimeMatches(policy, scenario.Source.Runtime) {
				continue
			}
			legacyKey := scenario.MatchKey
			if scenario.Side == "head" {
				legacyKey = reviewmodel.FindingMatch(reviewmodel.Finding{Path: scenario.Path, Title: scenario.Title})
			}
			var id, head string
			var number int
			err := tx.QueryRowContext(ctx, `SELECT c.id,c.head_sha,c.number FROM review_candidates c
				JOIN review_jobs j ON j.account=c.account AND j.repository=c.repository AND j.number=c.number AND j.head_sha=c.head_sha AND j.base_sha=c.base_sha AND j.evidence_key=c.review_key
				LEFT JOIN review_candidate_validations av ON av.candidate_id=c.id
				LEFT JOIN review_candidate_comparisons run ON run.id=av.comparison_id
				WHERE c.account=?1 AND c.repository=?2 AND `+reviewmodel.ScenarioClaimSQL("c")+` AND (c.status='pending' OR (c.status='confirmed' AND c.id=?5))
				AND j.status IN ('analyzed','clean','published') AND j.merge_base_sha<>''
				AND j.equivalent_base_sha IN ('',j.base_sha) AND j.observed_base_sha IN ('',j.base_sha)
				AND NOT EXISTS (SELECT 1 FROM review_candidate_followups f WHERE f.id=c.id)
				AND NOT EXISTS (SELECT 1 FROM review_candidates other WHERE other.id<>c.id AND other.account=c.account AND other.repository=c.repository AND other.number=c.number AND other.head_sha=c.head_sha AND other.base_sha=c.base_sha AND other.review_key=c.review_key AND `+reviewmodel.ScenarioClaimSQL("other")+` AND NOT EXISTS (SELECT 1 FROM review_candidate_followups f WHERE f.id=other.id))
				AND (av.candidate_id IS NULL OR (av.state='queued' AND run.status IN ('completed','error','canceled')))
				AND NOT EXISTS (SELECT 1 FROM review_candidate_comparisons running WHERE running.candidate_id=c.id AND running.status IN ('queued','running'))
				ORDER BY (av.candidate_id IS NOT NULL) DESC,j.updated_at,c.rowid LIMIT 1`, cfg.Account, repo, scenario.MatchKey, legacyKey, scenario.Source.CandidateID, scenario.ID, scenario.Path, scenario.Side).Scan(&id, &head, &number)
			if errors.Is(err, sql.ErrNoRows) {
				continue
			}
			if err != nil {
				return work, err
			}
			j, err := ReadJob(ctx, tx, cfg.Account, repo, number, head)
			if err != nil {
				return work, err
			}
			if err := LoadCandidateView(ctx, tx, &j); err != nil {
				return work, err
			}
			c := reviewmodel.FindScenarioCandidate(j, id)
			if c == nil {
				continue
			}
			selected, _ := reviewmodel.CandidateScenario(j, *c, policy, approved)
			if selected != nil && selected.ID == scenario.ID {
				return CandidateValidationWork{Job: j, Candidate: *c, Scenario: *selected, Policy: cfg}, nil
			}
		}
	}
	return work, sql.ErrNoRows
}

func AutomaticComparisonAllowed(ctx context.Context, tx *sql.Tx, cfg reviewmodel.SavedSettings, j reviewmodel.Job, run reviewmodel.CandidateComparison) (bool, error) {
	if !reviewmodel.ExactScenarioJob(j) {
		return false, nil
	}
	if err := LoadCandidateView(ctx, tx, &j); err != nil {
		return false, err
	}
	c := reviewmodel.FindScenarioCandidate(j, run.CandidateID)
	if c == nil || c.Status != "pending" || c.AutoValidation == nil || c.AutoValidation.ComparisonID != run.ID || c.AutoValidation.ScenarioID != run.ScenarioID {
		return false, nil
	}
	approved, err := ApprovedComparisonScenarios(ctx, tx, cfg.Account)
	if err != nil {
		return false, err
	}
	scenario, _ := reviewmodel.CandidateScenario(j, *c, cfg.Policy(j.Repository), approved[strings.ToLower(j.Repository)])
	return scenario != nil && scenario.ID == run.ScenarioID && reviewmodel.SourceMatchesRun(scenario.Source, run), nil
}

func (s *Store) ApproveComparisonScenario(ctx context.Context, q reviewmodel.ApproveScenarioRequest) error {
	name := strings.TrimSpace(q.Name)
	if !q.Valid() || !reviewmodel.AccountName.MatchString(q.Account) || !reviewmodel.CandidateIDPattern.MatchString(q.CandidateID) ||
		!reviewmodel.ComparisonRequestID.MatchString(q.ComparisonID) || name == "" || len(name) > 200 || strings.IndexFunc(name, unicode.IsControl) >= 0 {
		return reviewmodel.ErrInvalid
	}
	return sqlitemigrate.WithTransaction(ctx, s.db, func(tx *sql.Tx) error {
		cfg, err := ReadSettings(ctx, tx)
		if err != nil {
			return err
		}
		if !strings.EqualFold(cfg.Account, q.Account) || cfg.Revision != q.Revision || !cfg.Watches(q.Repository) {
			return reviewmodel.ErrConflict
		}
		j, err := ReadJob(ctx, tx, cfg.Account, q.Repository, q.Number, q.HeadSHA)
		if errors.Is(err, sql.ErrNoRows) {
			return reviewmodel.ErrRetryStale
		}
		if err != nil {
			return err
		}
		if !reviewmodel.ExactScenarioJob(j) || j.BaseSHA != q.BaseSHA {
			return reviewmodel.ErrRetryStale
		}
		if err := LoadCandidateView(ctx, tx, &j); err != nil {
			return err
		}
		c := reviewmodel.FindScenarioCandidate(j, q.CandidateID)
		if c == nil || c.Status != "confirmed" || !reviewmodel.ValidReviewPath(c.Path) || c.Line < 1 || strings.TrimSpace(c.Title) == "" {
			return reviewmodel.ErrScenarioApproval
		}
		source, err := ComparisonByID(ctx, tx, q.ComparisonID)
		if errors.Is(err, sql.ErrNoRows) {
			return reviewmodel.ErrScenarioApproval
		}
		if err != nil {
			return err
		}
		policy := cfg.Policy(j.Repository)
		if source.CandidateID != c.ID || source.ScenarioID != "" || !reviewmodel.ComparisonPairMatches(j, source) || !reviewmodel.VerifiedScenarioDifferential(source) ||
			!reviewmodel.ValidComparisonAssertion(source.Assertion) || !reviewmodel.ScenarioRuntimeMatches(policy, source.Runtime) {
			return reviewmodel.ErrScenarioApproval
		}
		var count int
		var exists bool
		if err := tx.QueryRowContext(ctx, `SELECT count(*),COALESCE(max(source_comparison_id=?),0) FROM review_comparison_scenarios WHERE account=? AND repository=?`, source.ID, j.Account, j.Repository).Scan(&count, &exists); err != nil {
			return err
		}
		if count >= 8 && !exists {
			return reviewmodel.ErrInvalid
		}
		key := reviewmodel.ScenarioFindingKey(c.Finding)
		id := reviewmodel.ReviewDigest("comparison-scenario", strings.ToLower(j.Account), strings.ToLower(j.Repository), source.ID)
		if _, err := tx.ExecContext(ctx, `INSERT INTO review_comparison_scenarios(id,account,repository,name,path,title,side,match_key,source_comparison_id)
		VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(account,repository,source_comparison_id) DO NOTHING`, id, j.Account, j.Repository, name, c.Path, c.Title, reviewmodel.ScenarioFindingSide(c.Side), key, source.ID); err != nil {
			return err
		}
		if q.Enable && !policy.AutoCandidateValidation {
			for _, watched := range cfg.Repositories {
				if strings.EqualFold(watched, j.Repository) {
					policy.AutoCandidateValidation = true
					cfg.RepositoryPolicies[watched] = policy
					break
				}
			}
		}
		encoded, err := json.Marshal(cfg.RepositoryPolicies)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `UPDATE review_settings SET repository_policies=?,revision=revision+1 WHERE singleton=1`, string(encoded))
		return err
	})
}

func (s *Store) FinishCandidateValidation(ctx context.Context, w CandidateValidationWork, state, reason string, run reviewmodel.CandidateComparison, reused bool) error {
	return sqlitemigrate.WithTransaction(ctx, s.db, func(tx *sql.Tx) error {
		cfg, err := ReadSettings(ctx, tx)
		if err != nil {
			return err
		}
		if cfg.Revision != w.Policy.Revision || !strings.EqualFold(cfg.Account, w.Job.Account) || !cfg.Watches(w.Job.Repository) {
			return reviewmodel.ErrRetryStale
		}
		j, err := ReadJob(ctx, tx, cfg.Account, w.Job.Repository, w.Job.Number, w.Job.HeadSHA)
		if err != nil {
			return err
		}
		if !reviewmodel.ExactScenarioJob(j) || j.BaseSHA != w.Job.BaseSHA || j.EvidenceKey != w.Job.EvidenceKey {
			return reviewmodel.ErrRetryStale
		}
		if err := LoadCandidateView(ctx, tx, &j); err != nil {
			return err
		}
		c := reviewmodel.FindScenarioCandidate(j, w.Candidate.ID)
		if c == nil || c.Revision != w.Candidate.Revision || c.Status != w.Candidate.Status || !reviewmodel.SameValidation(c.AutoValidation, w.Candidate.AutoValidation) {
			return reviewmodel.ErrRetryStale
		}
		byRepo, err := ApprovedComparisonScenarios(ctx, tx, cfg.Account)
		if err != nil {
			return err
		}
		selected, _ := reviewmodel.CandidateScenario(j, *c, cfg.Policy(j.Repository), byRepo[strings.ToLower(j.Repository)])
		if selected == nil || selected.ID != w.Scenario.ID {
			return reviewmodel.ErrRetryStale
		}
		if state == "queued" {
			if err := InsertCandidateComparison(ctx, tx, run); err != nil {
				return err
			}
		}
		if state == "verified" && c.VerificationScenarioID != "" && selected.MatchKey != reviewmodel.ScenarioFindingKey(c.Finding) {
			// A head-only failure proves the approved assertion, not the model's
			// interpretation of a differently titled finding in the same file.
			state = "needs_review"
			reason = "The approved assertion failed only on the PR head. Review the attached comparison before deciding whether it proves this finding."
		}
		if run.ID == "" && c.AutoValidation != nil {
			run.ID = c.AutoValidation.ComparisonID
		}
		now := time.Now().UTC()
		_, err = tx.ExecContext(ctx, `INSERT INTO review_candidate_validations(candidate_id,scenario_id,comparison_id,state,reason,reused,updated_at)
		VALUES(?,?,NULLIF(?,''),?,?,?,?) ON CONFLICT(candidate_id) DO UPDATE SET comparison_id=excluded.comparison_id,state=excluded.state,reason=excluded.reason,reused=excluded.reused,updated_at=excluded.updated_at`,
			c.ID, selected.ID, run.ID, state, reason, reused, now.UnixMilli())
		if err != nil {
			return err
		}
		if state == "verified" && c.CommentDraft == nil {
			body := fmt.Sprintf("I reproduced the reported behavior using the approved %s scenario. The assertion passed on the common ancestor `%s` and failed on PR head `%s` (exit %d). AXV verified both actual checkouts and ran both sides on the same VM.",
				selected.Name, run.Baseline.CheckoutSHA, run.Head.CheckoutSHA, *run.Head.AssertionExitCode)
			if _, err := InsertCandidateCommentDraft(ctx, tx, c.ID, body, reviewmodel.CommentDraftAnchor(j, c.Finding), now); err != nil {
				return err
			}
		}
		return nil
	})
}
