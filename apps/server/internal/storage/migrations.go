package storage

import (
	"context"
	"database/sql"
	"embed"
	"io/fs"

	"github.com/cofy-x/axv/apps/server/internal/platform/sqlitemigrate"
)

//go:embed migrations/*.sql
var migrationFiles embed.FS

// This file-format marker is independent of the migration sequence.
const databaseApplicationID = 0x41585637 // AXV7

func (s *Store) migrate(ctx context.Context) error { return s.migrateFrom(ctx, migrationFiles) }

func (s *Store) migrateFrom(ctx context.Context, files fs.FS) error {
	return sqlitemigrate.Apply(ctx, s.db, files, databaseApplicationID, func(ctx context.Context, tx *sql.Tx) error {
		var exists int
		if err := tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM sqlite_schema WHERE type='table' AND name='extension_identity'").Scan(&exists); err != nil || exists == 0 {
			return err
		}
		storeID, err := randomUUID()
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "INSERT INTO extension_identity(singleton,store_id) VALUES(1,?)", storeID)
		return err
	})
}
