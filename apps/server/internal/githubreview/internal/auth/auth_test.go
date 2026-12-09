//go:build !windows

package auth

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/githubreview/internal/ghcli"
	"github.com/cofy-x/axv/apps/server/internal/githubreview/internal/reviewmodel"
)

const fixtureGH = `#!/bin/sh
set -eu
if [ "$1" = auth ] && [ "$2" = token ]; then
  [ -z "${GH_TOKEN:-}" ] && [ -z "${GITHUB_TOKEN:-}" ]
  if [ -f signed-in ]; then printf 'fixture-token\n'; else printf 'no oauth token found for github.com\n' >&2; exit 1; fi
  exit
fi
if [ "$1" = auth ] && [ "$2" = login ]; then
  [ -z "${GH_TOKEN:-}" ] && [ -z "${GITHUB_TOKEN:-}" ] && [ "${GH_PROMPT_DISABLED:-}" = 1 ]
  printf '! First copy your one-time code: AB12-CD34\nOpen this URL to continue in your web browser: https://github.com/login/device\n' >&2
  i=0
  while [ ! -f signed-in ] && [ "$i" -lt 50 ]; do
    i=$((i + 1))
    sleep 0.02
  done
  [ -f signed-in ]
  exit
fi
[ "${GH_TOKEN:-}" = fixture-token ] && [ -z "${GITHUB_TOKEN:-}" ]
[ "$1" = api ] && [ "$2" = --hostname ] && [ "$3" = github.com ] && [ "$4" = user ]
printf '{"login":"reviewer"}'
`

func fakeCLI(t *testing.T, name, script string) (string, string) {
	t.Helper()
	directory := t.TempDir()
	executable := filepath.Join(directory, name)
	if err := os.WriteFile(executable, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	return directory, executable
}

func writeMarker(t *testing.T, directory, name string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(directory, name), nil, 0600); err != nil {
		t.Fatal(err)
	}
}

func TestGitHubDeviceLoginOutlivesInitiatingRequest(t *testing.T) {
	directory, executable := fakeCLI(t, "gh", fixtureGH)
	a := &Manager{Context: t.Context(), GitHub: ghcli.Client{Directory: directory, Executable: executable}}
	t.Cleanup(func() { a.Stop("github") })
	ctx, cancel := context.WithCancel(t.Context())
	err := a.Connect(ctx, "github")
	cancel()
	if err != nil {
		t.Fatal(err)
	}
	c := waitReviewConnection(t, a, func(c reviewmodel.Connection) bool {
		return c.Attempt != nil && c.Attempt.Code != ""
	})
	if c.Connected || c.Attempt.URL != gitHubDeviceURL || c.Attempt.Code != "AB12-CD34" {
		t.Fatalf("unexpected device login prompt: %+v", c)
	}
	writeMarker(t, directory, "signed-in")
	c = waitReviewConnection(t, a, func(c reviewmodel.Connection) bool { return c.Connected })
	if c.Account != "reviewer" || c.Attempt == nil || c.Attempt.Status != "complete" || c.Attempt.Code != "" {
		t.Fatalf("unexpected completed login: %+v", c)
	}
}

func waitReviewConnection(t *testing.T, a *Manager, ready func(reviewmodel.Connection) bool) reviewmodel.Connection {
	t.Helper()
	for deadline := time.Now().Add(2 * time.Second); time.Now().Before(deadline); {
		result := a.Inspect(t.Context(), "github")
		if ready(result) {
			return result
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("GitHub device login did not reach the expected state: %+v", a.Inspect(t.Context(), "github"))
	return reviewmodel.Connection{}
}

func TestReviewDevicePromptsAndCodexSubscriptionMode(t *testing.T) {
	const prompt = "Open: https://example.invalid/not-a-device\n  \x1b[94mhttps://auth.openai.com/codex/device\x1b[0m\n" +
		" Enter this one-time code\n  \x1b[94mAB12-CD34\x1b[0m\n"
	for _, expected := range []string{"AB12-CD34", "AB12-CD345"} {
		if url, code := parseDevicePrompt("codex", strings.ReplaceAll(prompt, "AB12-CD34", expected)); url != codexDeviceURL || code != expected {
			t.Fatalf("parsed Codex prompt = %q %q", url, code)
		}
	}
	if url, _ := parseDevicePrompt("codex", strings.ReplaceAll(prompt, "auth.openai.com", "auth.openai.com.invalid")); url != "" {
		t.Fatalf("unexpected device URL = %q", url)
	}
	dir, executable := fakeCLI(t, "codex", `#!/bin/sh
set -eu
[ -z "${OPENAI_API_KEY:-}" ] && [ -z "${CODEX_API_KEY:-}" ]
[ "$1" = "-c" ] && [ "$2" = 'cli_auth_credentials_store="auto"' ] && [ "$3" = login ] && [ "$4" = status ]
if [ -f other-method ]; then printf 'Logged in using an API key\n' >&2; else printf 'Logged in using ChatGPT\n' >&2; fi
`)
	t.Setenv("OPENAI_API_KEY", "ambient-key")
	t.Setenv("CODEX_API_KEY", "ambient-codex-key")
	a := &Manager{Context: t.Context(), WorkDir: dir, CodexExecutable: executable}
	if err := a.Connect(t.Context(), "codex"); err != nil {
		t.Fatal(err)
	}
	if status := a.Inspect(t.Context(), "codex"); !status.Connected || status.Account != "ChatGPT" {
		t.Fatalf("Codex login status = %+v", status)
	}
	a.Stop("codex")
	writeMarker(t, dir, "other-method")
	if err := a.Connect(t.Context(), "codex"); err == nil || !strings.Contains(err.Error(), "different sign-in method") {
		t.Fatalf("non-ChatGPT login result = %v", err)
	}
}
