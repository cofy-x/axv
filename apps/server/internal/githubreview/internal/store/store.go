package store

import (
	"context"
	"database/sql"
	"embed"
	"encoding/json"
	"errors"
	"os"

	"github.com/cofy-x/axv/apps/server/internal/githubreview/internal/reviewmodel"
	"github.com/cofy-x/axv/apps/server/internal/platform/sqlitemigrate"
)

const DatabaseFormat = 0x41585233 // AXR3

type Store struct {
	db *sql.DB
}

type RowQuerier interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

type EvidenceWriter interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}

func Open(ctx context.Context, filename string, migrations embed.FS) (*Store, error) {
	file, err := os.OpenFile(filename, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	switch {
	case err == nil:
		if err := file.Close(); err != nil {
			return nil, err
		}
	case errors.Is(err, os.ErrExist):
		info, err := os.Lstat(filename)
		if err != nil {
			return nil, err
		}
		if !info.Mode().IsRegular() {
			return nil, errors.New("GitHub Review storage must be a regular file")
		}
	default:
		return nil, err
	}
	db, err := sqlitemigrate.OpenSingleWriter(ctx, filename, sqlitemigrate.OpenOptions{})
	if err != nil {
		return nil, err
	}
	s := &Store{db: db}
	if err := s.initialize(ctx, migrations); err != nil {
		_ = db.Close()
		return nil, err
	}
	return s, nil
}

func (s *Store) initialize(ctx context.Context, migrations embed.FS) error {
	if err := sqlitemigrate.Apply(ctx, s.db, migrations, DatabaseFormat, nil); err != nil {
		return err
	}
	storeID, err := RandomNotificationStoreID()
	if err != nil {
		return err
	}
	if _, err := s.db.ExecContext(ctx, `
		INSERT OR IGNORE INTO review_notification_store (singleton, store_id) VALUES (1, ?)
	`, storeID); err != nil {
		return err
	}
	// A review interrupted by a desktop shutdown can be retried.
	_, err = s.db.ExecContext(ctx, `
		UPDATE review_jobs SET status='queued', error='',review_stage=json_set(review_stage,'$.status','queued') WHERE status='reviewing';
  UPDATE review_jobs SET review_stage=json_set(review_stage,'$.status','failed',
    '$.error','AXV stopped while reviewing this superseded revision.')
  WHERE status='stale' AND json_extract(review_stage,'$.status')='running';
	`)
	return err
}

func (s *Store) DB() *sql.DB { return s.db }

func (s *Store) Close() error { return s.db.Close() }

func (s *Store) Settings(ctx context.Context) (reviewmodel.SavedSettings, error) {
	return ReadSettings(ctx, s.db)
}

func ReadSettings(ctx context.Context, db RowQuerier) (reviewmodel.SavedSettings, error) {
	var result reviewmodel.SavedSettings
	var repositories, policies, vmTargets string
	err := db.QueryRowContext(ctx, `
		SELECT repositories, interval_minutes, daily_limit, enabled, revision,
			github_account, codex_connected, repository_policies, watch_only, repository_vm_targets
		FROM review_settings WHERE singleton=1
	`).Scan(&repositories, &result.IntervalMinutes, &result.DailyLimit, &result.Enabled,
		&result.Revision, &result.Account, &result.Codex, &policies, &result.WatchOnly, &vmTargets)
	if err != nil {
		return reviewmodel.SavedSettings{}, err
	}
	result.PublishRepositories = []string{}
	var decodedVMTargets map[string]reviewmodel.ReviewVMTarget
	err = errors.Join(
		json.Unmarshal([]byte(repositories), &result.Repositories),
		json.Unmarshal([]byte(policies), &result.RepositoryPolicies),
		json.Unmarshal([]byte(vmTargets), &decodedVMTargets),
	)
	if len(decodedVMTargets) > 0 {
		result.RepositoryVMTargets = decodedVMTargets
	}
	return result, err
}

func (s *Store) Configure(ctx context.Context, c reviewmodel.Config) error {
	c, err := c.Normalized()
	if err != nil {
		return err
	}
	repositories, err := json.Marshal(c.Repositories)
	if err != nil {
		return err
	}
	policies, err := json.Marshal(c.RepositoryPolicies)
	if err != nil {
		return err
	}
	vmTargetsMap := c.RepositoryVMTargets
	if vmTargetsMap == nil {
		vmTargetsMap = map[string]reviewmodel.ReviewVMTarget{}
	}
	vmTargets, err := json.Marshal(vmTargetsMap)
	if err != nil {
		return err
	}
	result, err := s.db.ExecContext(ctx, `
		UPDATE review_settings SET repositories=?, interval_minutes=?, daily_limit=?,
			enabled=?, repository_policies=?, watch_only=?, repository_vm_targets=?, revision=revision+1
		WHERE singleton=1 AND revision=?`, string(repositories), c.IntervalMinutes,
		c.DailyLimit, c.Enabled, string(policies), c.WatchOnly, string(vmTargets), c.Revision)
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err == nil && count == 0 {
		return reviewmodel.ErrConflict
	}
	return err
}

func (s *Store) Attach(ctx context.Context, provider, identity string) error {
	var err error
	if provider == "github" {
		_, err = s.db.ExecContext(ctx, `
			UPDATE review_settings SET github_account=?, revision=revision+1
			WHERE singleton=1 AND github_account<>? COLLATE NOCASE`, identity, identity)
	} else {
		connected := identity != ""
		_, err = s.db.ExecContext(ctx, `
			UPDATE review_settings SET codex_connected=?, revision=revision+1
			WHERE singleton=1 AND codex_connected<>?`, connected, connected)
	}
	return err
}
