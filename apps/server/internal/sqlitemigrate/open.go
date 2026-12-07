package sqlitemigrate

import (
	"context"
	"database/sql"
	"fmt"
	"strings"

	_ "modernc.org/sqlite"
)

const busyTimeoutMillis = 5000

// OpenOptions configures initial single-writer SQLite connection pragmas.
type OpenOptions struct {
	ForeignKeys bool
	WAL         bool
}

// OpenSingleWriter opens a SQLite file configured for a single serialized writer
// and applies the requested connection pragmas. Callers that must inspect or
// migrate the database before mutating its header leave WAL false and call
// EnableWAL after validation.
func OpenSingleWriter(ctx context.Context, filename string, opts OpenOptions) (*sql.DB, error) {
	db, err := sql.Open("sqlite", filename)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)

	pragmas := []string{fmt.Sprintf("PRAGMA busy_timeout=%d;", busyTimeoutMillis)}
	if opts.ForeignKeys {
		pragmas = append(pragmas, "PRAGMA foreign_keys=ON;")
	}
	if opts.WAL {
		pragmas = append(pragmas, "PRAGMA journal_mode=WAL;")
	}
	if _, err = db.ExecContext(ctx, strings.Join(pragmas, " ")); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("configure database: %w", err)
	}
	return db, nil
}

// EnableWAL switches an already-validated SQLite handle into WAL journal mode.
func EnableWAL(ctx context.Context, db *sql.DB) error {
	if _, err := db.ExecContext(ctx, "PRAGMA journal_mode=WAL;"); err != nil {
		return fmt.Errorf("configure database journal: %w", err)
	}
	return nil
}
