package cli

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/cofy-x/axv/apps/server/internal/platform/filelock"
)

func TestDBResetRequiresYesAndSupportsBackup(t *testing.T) {
	home := t.TempDir()
	t.Setenv("AXV_HOME", home)
	dataDir := filepath.Join(home, "data")
	if err := os.MkdirAll(dataDir, 0700); err != nil {
		t.Fatal(err)
	}
	dbPath := filepath.Join(dataDir, "axv.sqlite")
	if err := os.WriteFile(dbPath, []byte("old-db-bytes"), 0600); err != nil {
		t.Fatal(err)
	}

	var out bytes.Buffer
	if err := Execute(context.Background(), []string{"db", "reset"}, strings.NewReader(""), &out, &out, "dev"); err == nil || !strings.Contains(err.Error(), "--yes") {
		t.Fatalf("expected --yes requirement, got err=%v out=%q", err, out.String())
	}
	if _, err := os.Stat(dbPath); err != nil {
		t.Fatalf("db was removed without confirmation: %v", err)
	}

	out.Reset()
	if err := Execute(context.Background(), []string{"db", "reset", "--backup", "--yes"}, strings.NewReader(""), &out, &out, "dev"); err != nil {
		t.Fatalf("db reset --backup --yes failed: %v\n%s", err, out.String())
	}
	if _, err := os.Stat(dbPath); !os.IsNotExist(err) {
		t.Fatalf("expected %s to be removed, stat err=%v", dbPath, err)
	}
	matches, err := filepath.Glob(dbPath + ".*.bak")
	if err != nil || len(matches) != 1 {
		t.Fatalf("expected 1 backup file, got %v (err=%v)", matches, err)
	}
	data, err := os.ReadFile(matches[0])
	if err != nil || string(data) != "old-db-bytes" {
		t.Fatalf("backup content = %q, err=%v", string(data), err)
	}
}

func TestDBResetRefusesWhenDesktopLockHeld(t *testing.T) {
	home := t.TempDir()
	t.Setenv("AXV_HOME", home)
	runDir := filepath.Join(home, "run")
	dataDir := filepath.Join(home, "data")
	if err := os.MkdirAll(runDir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(dataDir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dataDir, "axv.sqlite"), []byte("active"), 0600); err != nil {
		t.Fatal(err)
	}
	lock, err := filelock.TryLock(filepath.Join(runDir, "desktop.lock"))
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Close()

	var out bytes.Buffer
	err = Execute(context.Background(), []string{"db", "reset", "--yes"}, strings.NewReader(""), &out, &out, "dev")
	if err == nil || !strings.Contains(err.Error(), "axv daemon stop") {
		t.Fatalf("expected running-desktop refusal, got err=%v", err)
	}
}
