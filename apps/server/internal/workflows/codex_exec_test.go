//go:build linux || darwin

package workflows

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const fixtureThread = "9af613b2-1a4c-41f5-82df-9ec374b42c35"

// Exercise the real adapter and process supervisor, substituting only Codex.
const codexProbe = `#!/bin/sh
set -eu
test -z "${OPENAI_API_KEY:-}"
test -z "${GITHUB_TOKEN:-}"
for flag in --strict-config --ignore-user-config --ignore-rules --output-schema --json 'default_permissions="axv"' 'permissions.axv.network.enabled=false' 'mcp_servers={}' 'shell_environment_policy.inherit="none"'; do
  case "$*" in *"$flag"*) ;; *) exit 9 ;; esac
done
argv="$*"
while [ "$1" != "--output-last-message" ]; do shift; done
out=$2
input=$(cat)
printf '%s\n' '{"type":"thread.started","thread_id":"` + fixtureThread + `"}'
printf '%s\n' '{"type":"turn.started"}'
case "$input" in
  fresh)
    case "$argv" in *'--model '*|*'model_reasoning_effort='*) exit 6 ;; esac
    ;;
  selected-model|continue)
    case "$argv" in *'--model test-model -c model_reasoning_effort="ultra"'*) ;; *) exit 5 ;; esac
    ;;
esac
case "$input" in
  blind)
    test "$(cat selected)" = "neutral"
    test ! -e AGENTS.md
    test ! -e unselected
    test "${PWD##*/}" = materials
    case "$argv" in *'":project_roots"="read"'*'--ephemeral'*) ;; *) exit 8 ;; esac
    ;;
  continue)
    case "$argv" in *'":project_roots"="write"'*' resume ` + fixtureThread + ` -') ;; *) exit 7 ;; esac
    ;;
  fail)
    echo '{"type":"turn.failed","error":{"message":"sensitive details"}}'
    exit 1
    ;;
  interrupt) kill -KILL $$ ;;
  interrupted) echo '{"type":"turn.interrupted"}'; exit 1 ;;
  reject) sleep 10 ;;
esac
case "$input" in
  missing) ;;
  malformed) printf '{' > "$out" ;;
  *) printf '{"outcome":"pass"}' > "$out" ;;
esac
if [ "$input" != incomplete ]; then
  echo '{"type":"turn.completed","usage":{"input_tokens":20,"output_tokens":3}}'
fi
if [ "$input" = nonzero ]; then exit 9; fi
`

func TestCodexStructuredProcess(t *testing.T) {
	bin, project := t.TempDir(), t.TempDir()
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("OPENAI_API_KEY", "sensitive details")
	t.Setenv("GITHUB_TOKEN", "sensitive details")
	if err := os.WriteFile(filepath.Join(bin, "codex"), []byte(codexProbe), 0700); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"selected", "AGENTS.md", "unselected"} {
		if err := os.WriteFile(filepath.Join(project, name), []byte("neutral"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink("selected", filepath.Join(project, "alias")); err != nil {
		t.Fatal(err)
	}
	executor := NewExecutor(t.TempDir(), "")
	for _, mode := range []string{"fresh", "selected-model", "continue", "blind", "missing", "malformed", "incomplete", "fail", "nonzero", "interrupt", "interrupted", "reject"} {
		t.Run(mode, func(t *testing.T) {
			started := ""
			in := Invocation{ID: mode, Root: project, Prompt: mode, Schema: []byte("{}"), Started: func(thread string) error {
				started = thread
				if mode == "reject" {
					return errors.New("database unavailable")
				}
				return nil
			}}
			switch mode {
			case "blind":
				in.Blind, in.Materials = true, []string{"selected"}
			case "continue":
				in.Write, in.Resume = true, fixtureThread
				fallthrough
			case "selected-model":
				in.Model, in.ReasoningEffort = "test-model", "ultra"
			}
			receipt, err := executor.Execute(t.Context(), in)
			if started != fixtureThread || receipt.Thread != fixtureThread {
				t.Fatalf("identity not recorded: %s, %+v, %v", started, receipt, err)
			}
			switch mode {
			case "fresh", "selected-model", "continue", "blind":
				if err != nil || receipt.Tokens != 23 || string(receipt.Output) != `{"outcome":"pass"}` {
					t.Fatalf("incomplete result: %+v, %v", receipt, err)
				}
			case "fail":
				if err == nil || strings.Contains(err.Error(), "sensitive") {
					t.Fatalf("provider failure was accepted or leaked: %v", err)
				}
			default:
				if !errors.Is(err, ErrInterrupted) {
					t.Fatalf("expected uncertain execution, got %v", err)
				}
			}
		})
	}
	for _, name := range []string{"../outside", "alias", "AGENTS.md", "missing"} {
		in := Invocation{ID: "reject", Root: project, Blind: true, Materials: []string{name}, Prompt: "blind", Schema: []byte("{}")}
		if _, err := executor.Execute(t.Context(), in); err == nil || !strings.Contains(err.Error(), "Blind review") {
			t.Fatalf("unsafe blind input %q was staged", name)
		}
	}
}
