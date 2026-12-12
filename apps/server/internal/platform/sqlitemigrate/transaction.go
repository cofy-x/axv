package sqlitemigrate

import (
	"context"
	"database/sql"
)

// WithTransaction commits when fn succeeds and rolls back on error or panic.
// Callers own the SQL and any resource leases surrounding the transaction.
func WithTransaction(ctx context.Context, db *sql.DB, fn func(*sql.Tx) error) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit()
}
