//go:build linux || darwin

package workflows

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Opt in only with a private CODEX_HOME, existing provider login and a
// disposable test root outside the repository. No real project is opened.
func TestLiveWorkflowCodex(t *testing.T) {
	if os.Getenv("AXV_TEST_LIVE_WORKFLOW_CODEX") != "1" {
		t.Skip("requires explicit live Codex acceptance")
	}
	root := os.Getenv("AXV_TEST_TMPDIR")
	if !filepath.IsAbs(root) || !containsPath(root, os.Getenv("CODEX_HOME")) {
		t.Fatal("use a disposable CODEX_HOME inside AXV_TEST_TMPDIR")
	}
	t.Setenv("HOME", t.TempDir())
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Minute)
	defer cancel()
	project, private := t.TempDir(), t.TempDir()
	const sample = "# Local field guide\n\nThe current edition includes 37 pages.\n"
	if err := os.WriteFile(filepath.Join(project, "README.md"), []byte(sample), 0600); err != nil {
		t.Fatal(err)
	}
	executor := NewExecutor(private, "")
	invoke := func(in Invocation, expected string) string {
		t.Helper()
		in.ID = rand.Text()
		in.Root = project
		in.Schema = []byte(`{"type":"object","properties":{"answer":{"type":"string"}},"required":["answer"],"additionalProperties":false}`)
		receipt, err := executor.Execute(ctx, in)
		var reply struct{ Answer string }
		if err != nil || json.Unmarshal(receipt.Output, &reply) != nil || reply.Answer != expected {
			t.Fatalf("unexpected live provider result for %s: %v", receipt.Thread, err)
		}
		t.Logf("thread %s, provider-reported tokens %d", receipt.Thread, receipt.Tokens)
		return receipt.Thread
	}
	gitFixture(t, project)
	first := invoke(Invocation{Write: true, Retain: true, Prompt: "Read README.md. Create pages.txt with only the page count of the local sample guide as decimal digits, and return that count. Do not modify any other files or run Git writes."}, "37")
	data, err := os.ReadFile(filepath.Join(project, "pages.txt"))
	if err != nil || strings.TrimSpace(string(data)) != "37" {
		t.Fatal("writer did not produce the expected file")
	}
	if err := os.Remove(filepath.Join(project, "pages.txt")); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(project, "README.md")); err != nil {
		t.Fatal(err)
	}
	next := invoke(Invocation{Resume: first, Prompt: "If we add one page to that edition, how many pages will it have? Use our previous discussion and answer with decimal digits."}, "38")
	if first != next {
		t.Fatal("provider changed identity during continuation")
	}
}
