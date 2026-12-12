package sqlitemigrate

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"testing"
	"time"
)

func TestWithTransactionCommitsOnlySuccessfulWork(t *testing.T) {
	// A lost rollback on the single writer must fail instead of blocking the test.
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	db, err := OpenSingleWriter(ctx, filepath.Join(t.TempDir(), "atomic.sqlite"), OpenOptions{ForeignKeys: true})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.ExecContext(ctx, `CREATE TABLE parent(id INTEGER PRIMARY KEY);
CREATE TABLE child(parent INTEGER REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED);`); err != nil {
		t.Fatal(err)
	}
	insert := func(tx *sql.Tx, id int) {
		t.Helper()
		if _, err := tx.ExecContext(ctx, "INSERT INTO parent VALUES (?)", id); err != nil {
			t.Fatal(err)
		}
	}
	abort := errors.New("stop transaction")
	if err := WithTransaction(ctx, db, func(tx *sql.Tx) error {
		insert(tx, 1)
		return abort
	}); err != abort {
		t.Fatalf("callback error changed: %v", err)
	}

	func() {
		defer func() {
			if got := recover(); got != abort {
				t.Fatalf("callback panic changed: %v", got)
			}
		}()
		_ = WithTransaction(ctx, db, func(tx *sql.Tx) error {
			insert(tx, 2)
			panic(abort)
		})
	}()

	if err := WithTransaction(ctx, db, func(tx *sql.Tx) error {
		insert(tx, 3)
		if _, err := tx.ExecContext(ctx, "INSERT INTO child VALUES (99)"); err != nil {
			t.Fatalf("foreign key unexpectedly failed before commit: %v", err)
		}
		return nil
	}); err == nil {
		t.Fatal("deferred foreign key error at commit was lost")
	}
	if err := WithTransaction(ctx, db, func(tx *sql.Tx) error {
		insert(tx, 4)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	var count, id int
	if err := db.QueryRowContext(ctx, "SELECT count(*), max(id) FROM parent").Scan(&count, &id); err != nil {
		t.Fatal(err)
	}
	if count != 1 || id != 4 {
		t.Fatalf("committed parent rows: count=%d, max(id)=%d", count, id)
	}
}
