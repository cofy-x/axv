package githubreview

import (
	"context"
	"database/sql"
	"embed"
	"encoding/json"
	"errors"
	"os"

	"github.com/cofy-x/axv/apps/server/internal/sqlitemigrate"
	_ "modernc.org/sqlite"
)

//go:embed migrations/*.sql
var migrations embed.FS

const reviewDatabaseFormat = 0x41585233 // AXR3

type savedSettings struct {
	Config
	account string
	codex   bool
}

func (s savedSettings) active() bool { return s.Enabled && s.connected() }

func (s savedSettings) connected() bool { return s.account != "" && s.codex }

type store struct{ db *sql.DB }

type rowQuerier interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func openStore(ctx context.Context, filename string) (*store, error) {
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
	db, err := sql.Open("sqlite", filename)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	s := &store{db: db}
	if err := s.initialize(ctx); err != nil {
		_ = db.Close()
		return nil, err
	}
	return s, nil
}

func (s *store) initialize(ctx context.Context) error {
	if _, err := s.db.ExecContext(ctx, "PRAGMA busy_timeout=5000;"); err != nil {
		return err
	}
	if err := sqlitemigrate.Apply(ctx, s.db, migrations, reviewDatabaseFormat, nil); err != nil {
		return err
	}
	storeID, err := randomNotificationStoreID()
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

func (s *store) settings(ctx context.Context) (savedSettings, error) {
	return readSettings(ctx, s.db)
}

func readSettings(ctx context.Context, db rowQuerier) (savedSettings, error) {
	var result savedSettings
	var repositories, policies, vmTargets string
	err := db.QueryRowContext(ctx, `
		SELECT repositories, interval_minutes, daily_limit, enabled, revision,
			github_account, codex_connected, repository_policies, watch_only, repository_vm_targets
		FROM review_settings WHERE singleton=1
	`).Scan(&repositories, &result.IntervalMinutes, &result.DailyLimit, &result.Enabled,
		&result.Revision, &result.account, &result.codex, &policies, &result.WatchOnly, &vmTargets)
	if err != nil {
		return savedSettings{}, err
	}
	result.PublishRepositories = []string{}
	var decodedVMTargets map[string]ReviewVMTarget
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

func (s *store) configure(ctx context.Context, c Config) error {
	c, err := c.normalized()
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
		vmTargetsMap = map[string]ReviewVMTarget{}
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
		return ErrConflict
	}
	return err
}

func (s *store) attach(ctx context.Context, provider, identity string) error {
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
