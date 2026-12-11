package store

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"testing"

	"github.com/cofy-x/axv/apps/server/internal/compute"
)

func TestStoreOpenPersistsHostIDAndTransactionRollback(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir, os.DirFS("../.."))
	if err != nil {
		t.Fatalf("Open failed: %v", err)
	}
	hostID := s.HostID
	if hostID == "" {
		s.Close()
		t.Fatal("expected non-empty HostID")
	}
	s.Close()

	reopened, err := Open(dir, os.DirFS("../.."))
	if err != nil {
		t.Fatalf("reopen failed: %v", err)
	}
	defer reopened.Close()
	if reopened.HostID != hostID {
		t.Fatalf("HostID drifted across reopen: %q != %q", reopened.HostID, hostID)
	}

	ctx := context.Background()
	sentinel := errors.New("abort tx")
	err = reopened.Transaction(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "INSERT INTO operations(id, request_id, resource_id, fingerprint, status, data, created_at) VALUES('op-1', 'req-1', 'vm-1', 'fp-1', 'queued', '{}', '2026-01-01T00:00:00Z')"); err != nil {
			return err
		}
		return sentinel
	})
	if !errors.Is(err, sentinel) {
		t.Fatalf("Transaction error = %v, want sentinel", err)
	}
	if _, err := reopened.Operation(ctx, "op-1"); compute.ErrorCode(err) != "not_found" {
		t.Fatalf("rolled-back operation lookup error = %v, want not_found", err)
	}
	if _, err := reopened.OperationByRequestID(ctx, "short"); compute.ErrorCode(err) != "invalid_request" {
		t.Fatalf("invalid request ID error = %v, want invalid_request", err)
	}
}
