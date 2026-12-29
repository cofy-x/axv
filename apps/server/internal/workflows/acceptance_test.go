package workflows

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/projectfiles"
	"github.com/cofy-x/axv/apps/server/internal/storage"
)

type observedExecutor struct {
	Executor
	t *testing.T
}

func (o observedExecutor) Execute(ctx context.Context, in Invocation) (Receipt, error) {
	receipt, err := o.Executor.Execute(ctx, in)
	o.t.Logf("invocation=%s thread=%s tokens=%d error=%v", in.ID, receipt.Thread, receipt.Tokens, err)
	return receipt, err
}

func writeFixture(t *testing.T, root, name, content string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(root, name), []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
}

// Opt-in provider acceptance. Use a disposable HOME and CODEX_HOME and an
// explicit private test root outside the checkout. Leave owner-readable evidence
// for inspection. The trusted Python check lives outside the writer's sandbox.
func TestLiveWorkflowProjects(t *testing.T) {
	if os.Getenv("AXV_TEST_LIVE_PROJECTS") != "1" {
		t.Skip("requires explicit live Codex acceptance")
	}
	base := os.Getenv("AXV_TEST_TMPDIR")
	dir, err := os.MkdirTemp(base, "live-workflows-")
	if err != nil {
		t.Fatal(err)
	}
	t.Log("evidence", dir)
	t.Setenv("HOME", filepath.Join(base, "live-home"))
	t.Setenv("CODEX_HOME", filepath.Join(base, "provider"))
	t.Setenv("AXV_HOME", filepath.Join(dir, "profile"))
	if err := os.Mkdir(filepath.Join(dir, "data"), 0700); err != nil {
		t.Fatal(err)
	}
	db, err := storage.Open(filepath.Join(dir, "data", "axv.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s, err := Open(t.Context(), filepath.Join(dir, "data", "workflows"), db, observedExecutor{NewExecutor(filepath.Join(dir, "exec"), ""), t})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	var seed *Definition
	for _, name := range []string{"durations", "field-guide"} {
		root := filepath.Join(dir, name)
		if err := os.Mkdir(root, 0700); err != nil {
			t.Fatal(err)
		}
		var goal, check string
		count := 1
		if name == "durations" {
			count = 2
			writeFixture(t, root, "duration.py", "def seconds(value):\n    return int(value[:-1]) * {'s': 1, 'm': 60}[value[-1]]\n")
			writeFixture(t, root, "test_duration.py", "from duration import seconds\nassert seconds('3s') == 3\nassert seconds('12m') == 720\n")
			writeFixture(t, root, "AGENTS.md", "Keep seconds(value) and existing seconds and minutes behavior. Python standard library only. Check with python3 -B test_duration.py. Add a regression assertion for each new unit. No commits.\n")
			for _, args := range [][]string{{"init", "-q"}, {"add", "."}, {"-c", "user.name=AXV Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Initial duration parser"}} {
				cmd := exec.Command("git", args...)
				cmd.Dir = root
				if err := cmd.Run(); err != nil {
					t.Fatal(err)
				}
			}
			goal = "Improve the Python duration library over two autonomous iterations. Choose independently between whole hours (h) and days (d) in the first iteration and implement only that unit with a test. Use the handoff to implement the remaining unit in iteration two. Preserve all existing behavior. No commits or new files. Verify actual files and trusted test receipts, review independently, reflect and hand off. An external owner-approved Python validator runs all project assertions and protected checks after work. Require a matching command receipt. Keep each stage brief."
			check = "import sys, runpy\nsys.path.insert(0, '.')\nfrom duration import seconds\nassert seconds('3s')==3 and seconds('12m')==720\nrunpy.run_path('test_duration.py')\n"
		} else {
			writeFixture(t, root, "README.md", "# Field guide\n\nThis collection teaches plain-text data formats.\n")
			writeFixture(t, root, "style.md", "Each guide has a title, a short explanation, a fenced example, expected output and a common mistake. Use relative links from README.md.\n")
			goal = "In one autonomous iteration choose a useful topic within CSV quoting. Create a short, correct csv.md walkthrough with a fenced csv example and a link from README.md. Follow style.md. Verify real outputs, review, reflect and hand off. No other files. An external owner-approved Python validator checks the README link, fenced CSV block and minimum length. Verify other requirements by inspection."
			check = "from pathlib import Path\npage=Path('csv.md').read_text()\nassert '(csv.md)' in Path('README.md').read_text()\nassert '```csv' in page and len(page)>120 and page.count('```')>=2\n"
		}
		writeFixture(t, dir, name+".py", check)
		p, err := projectfiles.New(db).Register(t.Context(), name, root)
		if err != nil {
			t.Fatal(err)
		}
		d, err := s.Design(t.Context(), DesignRequest{ProjectID: p.ID, Goal: goal, Definition: seed})
		if err != nil {
			t.Fatal(err)
		}
		save := func(suffix string, value any) {
			b, err := json.MarshalIndent(value, "", "  ")
			if err != nil {
				t.Fatal(err)
			}
			writeFixture(t, dir, name+"-"+suffix+".json", string(b))
		}
		save("draft", d)
		if len(d.Nodes) != 6 || d.Nodes[1].Kind != "work" {
			t.Fatal("incomplete design")
		}
		d.Limits = Limits{count, 1200, 3, 2, 1}
		for i := range d.Nodes {
			d.Nodes[i].Approval = false
			d.Nodes[i].Timeout = 150
			d.Nodes[i].Retries = 0
		}
		command := Node{ID: "protected", Kind: "command", Name: "Check protected behavior", Context: "fresh", Timeout: 15, Command: []string{"python3", "-B", filepath.Join(dir, name+".py")}, ReworkTo: d.Nodes[1].ID}
		command.Criteria = "Run the protected external Python validator for the README.md link to csv.md, fenced CSV block and minimum length. Independently check style and CSV semantics by inspection."
		if name == "durations" {
			command.Criteria = "The protected Python validator runs the equivalent of python3 -B test_duration.py (runpy.run_path with assertions enabled), plus separate regression checks for seconds and minutes. Exit 0 means all assertions passed."
		}
		d.Nodes = append(d.Nodes[:2:2], append([]Node{command}, d.Nodes[2:]...)...)
		w, err := s.Save(t.Context(), Workflow{ProjectID: p.ID, Enabled: true, Definition: d}, "Bounded acceptance with a separate trusted validator.")
		if err != nil {
			t.Fatal(err)
		}
		portable, err := s.Template(t.Context(), w.ID, w.Version)
		if err != nil {
			t.Fatal(err)
		}
		seed = &portable
		save("template", portable)
		r, err := s.Start(t.Context(), StartRequest{ID: w.ID, Version: w.Version, RequestID: rand.Text(), Authorize: true})
		if err != nil {
			t.Fatal(err)
		}
		seen := map[string]bool{}
		for r.Status == "running" {
			time.Sleep(time.Second)
			r, err = s.Run(r.ID)
			if err != nil {
				t.Fatal(err)
			}
			save("run", r)
		}
		if r.Status != "completed" || len(r.Iterations) != count {
			t.Fatalf("%s: %s", r.Status, r.Reason)
		}
		for i, it := range r.Iterations {
			if it.Handoff == "" || it.Start == it.End {
				t.Fatal("missing changed or verified state")
			}
			for _, a := range it.Attempts {
				if a.Thread == "command" {
					continue
				}
				if a.Thread == "" || seen[a.Thread] {
					t.Fatal("expected fresh contexts")
				}
				seen[a.Thread] = true
			}
			if i > 0 && !strings.Contains(it.Attempts[0].Prompt, r.Iterations[i-1].Handoff) {
				t.Fatal("previous handoff not consumed")
			}
		}
		if count == 2 {
			cmd := exec.Command("python3", "-B", "-c", "from duration import seconds; assert seconds('3s')==3 and seconds('12m')==720 and seconds('2h')==7200 and seconds('2d')==172800")
			cmd.Dir = root
			if err := cmd.Run(); err != nil {
				t.Fatal("new or protected behavior failed")
			}
		}
		t.Log(name, "completed", count, "iterations in", len(seen), "provider contexts")
	}
}
