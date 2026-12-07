package sqlitemigrate

import (
	"path/filepath"
	"strings"
	"testing"
)

func TestOpenSingleWriterAndDeferredWAL(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "test.sqlite")

	db, err := OpenSingleWriter(ctx, path, OpenOptions{ForeignKeys: true})
	if err != nil {
		t.Fatalf("OpenSingleWriter failed: %v", err)
	}
	defer db.Close()

	var timeout int
	if err := db.QueryRowContext(ctx, "PRAGMA busy_timeout;").Scan(&timeout); err != nil {
		t.Fatalf("read busy_timeout: %v", err)
	}
	if timeout != busyTimeoutMillis {
		t.Fatalf("expected busy_timeout %d, got %d", busyTimeoutMillis, timeout)
	}

	var fk int
	if err := db.QueryRowContext(ctx, "PRAGMA foreign_keys;").Scan(&fk); err != nil {
		t.Fatalf("read foreign_keys: %v", err)
	}
	if fk != 1 {
		t.Fatalf("expected foreign_keys=1, got %d", fk)
	}

	var mode string
	if err := db.QueryRowContext(ctx, "PRAGMA journal_mode;").Scan(&mode); err != nil {
		t.Fatalf("read journal_mode: %v", err)
	}
	if strings.EqualFold(mode, "wal") {
		t.Fatalf("expected WAL to remain disabled until EnableWAL, got %q", mode)
	}

	if err := EnableWAL(ctx, db); err != nil {
		t.Fatalf("EnableWAL failed: %v", err)
	}
	if err := db.QueryRowContext(ctx, "PRAGMA journal_mode;").Scan(&mode); err != nil {
		t.Fatalf("read journal_mode after EnableWAL: %v", err)
	}
	if !strings.EqualFold(mode, "wal") {
		t.Fatalf("expected journal_mode=wal, got %q", mode)
	}
}

func TestOpenSingleWriterWithImmediateWAL(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "immediate.sqlite")

	db, err := OpenSingleWriter(ctx, path, OpenOptions{ForeignKeys: true, WAL: true})
	if err != nil {
		t.Fatalf("OpenSingleWriter failed: %v", err)
	}
	defer db.Close()

	var mode string
	if err := db.QueryRowContext(ctx, "PRAGMA journal_mode;").Scan(&mode); err != nil {
		t.Fatalf("read journal_mode: %v", err)
	}
	if !strings.EqualFold(mode, "wal") {
		t.Fatalf("expected journal_mode=wal, got %q", mode)
	}
}
