package store

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/cofy-x/axv/apps/server/internal/githubreview/internal/reviewmodel"
)

func TestOpenConfigureOptimisticLockAndAttach(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "reviews.sqlite")
	s, err := Open(ctx, dbPath, os.DirFS("../.."))
	if err != nil {
		t.Fatalf("Open failed: %v", err)
	}
	defer s.Close()

	settings, err := s.Settings(ctx)
	if err != nil {
		t.Fatalf("Settings failed: %v", err)
	}
	cfg := settings.Config
	cfg.Repositories = []string{"cofy-x/axv"}
	cfg.PublishRepositories = []string{}
	cfg.IntervalMinutes = 10
	cfg.DailyLimit = 20
	if err := s.Configure(ctx, cfg); err != nil {
		t.Fatalf("Configure failed: %v", err)
	}
	// Reusing stale revision must return ErrConflict.
	if err := s.Configure(ctx, cfg); !errors.Is(err, reviewmodel.ErrConflict) {
		t.Fatalf("stale Configure error = %v, want ErrConflict", err)
	}
	if err := s.Attach(ctx, "github", "octocat"); err != nil {
		t.Fatalf("Attach github failed: %v", err)
	}
	if err := s.Attach(ctx, "codex", "connected"); err != nil {
		t.Fatalf("Attach codex failed: %v", err)
	}
	updated, err := s.Settings(ctx)
	if err != nil {
		t.Fatalf("Settings after attach failed: %v", err)
	}
	if updated.Account != "octocat" || !updated.Codex || len(updated.Repositories) != 1 {
		t.Fatalf("unexpected updated settings: %+v", updated)
	}
}

func TestOpenRequeuesInterruptedReviewingJobs(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "reviews.sqlite")
	s, err := Open(ctx, dbPath, os.DirFS("../.."))
	if err != nil {
		t.Fatalf("Open failed: %v", err)
	}
	shaA := strings.Repeat("a", 40)
	shaB := strings.Repeat("b", 40)
	_, err = s.DB().ExecContext(ctx, `
		INSERT INTO review_jobs (
			account, repository, number, title, base_sha, head_sha, source, status,
			findings, comment_url, error, attempts, updated_at, policy, checks, tests,
			review_stage, selected_for_head, manual_review
		) VALUES (
			'octocat', 'cofy-x/axv', 7, 'Fix bug', ?, ?, 'repository', 'reviewing',
			'[]', '', 'in progress', 1, 1000, '{"rules":"","testCommand":[]}', '{"status":"passed"}', '[]',
			'{"status":"running"}', 1, 0
		)
	`, shaA, shaB)
	if err != nil {
		s.Close()
		t.Fatalf("seed review_jobs failed: %v", err)
	}
	s.Close()

	reopened, err := Open(ctx, dbPath, os.DirFS("../.."))
	if err != nil {
		t.Fatalf("reopen failed: %v", err)
	}
	defer reopened.Close()

	job, err := reopened.Job(ctx, "octocat", "cofy-x/axv", 7, shaB)
	if err != nil {
		t.Fatalf("Job query failed: %v", err)
	}
	if job.Status != "queued" || job.Error != "" {
		t.Fatalf("expected reviewing job to requeue cleanly, got status=%q error=%q", job.Status, job.Error)
	}
}
