package workflows

import (
	"crypto/rand"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/projectfiles"
	"github.com/cofy-x/axv/apps/server/internal/storage"
)

func gitFixture(t *testing.T, root string) {
	t.Helper()
	for _, args := range [][]string{{"init", "-q"}, {"config", "user.name", "AXV Fixture"}, {"config", "user.email", "fixture@example.invalid"}, {"config", "core.hooksPath", "/dev/null"}, {"add", "."}, {"commit", "-qm", "Initial project"}} {
		cmd := exec.Command("git", args...)
		cmd.Dir = root
		if err := cmd.Run(); err != nil {
			t.Fatal(err)
		}
	}
}

func cycleChecks(d Definition, argv []string, criteria string) Definition {
	test := Node{ID: "test", Kind: "command", Name: "Protected checks", Command: argv, Criteria: criteria, Context: "fresh", Timeout: 30, ReworkTo: "work"}
	d.Nodes = slices.Insert(d.Nodes, 2, test)
	test.ID, test.ReworkTo = "retest", "improve"
	d.Nodes = slices.Insert(d.Nodes, 7, test)
	return d
}

func TestLiveProjectCycle(t *testing.T) {
	if os.Getenv("AXV_TEST_LIVE_CYCLE") != "1" {
		t.Skip("requires explicit live Codex acceptance")
	}
	base := os.Getenv("AXV_TEST_TMPDIR")
	if !filepath.IsAbs(base) {
		t.Fatal("set AXV_TEST_TMPDIR to an isolated private directory")
	}
	dir, err := os.MkdirTemp(base, "cycle-")
	if err != nil {
		t.Fatal(err)
	}
	t.Log("evidence", dir)
	t.Setenv("HOME", filepath.Join(base, "live-home"))
	t.Setenv("CODEX_HOME", filepath.Join(base, "provider"))
	t.Setenv("AXV_HOME", filepath.Join(dir, "profile"))
	root := filepath.Join(dir, "lengths")
	for _, path := range []string{root, filepath.Join(dir, "data")} {
		if err := os.Mkdir(path, 0700); err != nil {
			t.Fatal(err)
		}
	}
	writeFixture(t, root, "lengths.py", "def metres(n, unit):\n    return n * {'m': 1}[unit]\n")
	writeFixture(t, root, "checks.py", "from lengths import metres\nassert metres(2, 'm') == 2\n")
	writeFixture(t, root, "AGENTS.md", "Preserve metres(n, unit). Use Python standard library only. Use checks.py for regression coverage.\n")
	gitFixture(t, root)
	writeFixture(t, dir, "protected.py", "import sys,runpy\nsys.path.insert(0,'.')\nfrom lengths import metres\nassert metres(2,'m')==2\nrunpy.run_path('checks.py')\n")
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
	p, err := projectfiles.New(db).Register(t.Context(), "Lengths", root)
	if err != nil {
		t.Fatal(err)
	}
	goal := "Improve the tiny metres converter one unit per round, preserving m. Independently choose km or cm for the first round and the remaining unit for the second. Add one regression assertion per new unit. In the first retrospective evaluate a P1 project rule for future unit regression tests, consolidate into AGENTS.md if useful and avoid duplication. After both units, plan a third topic for millimetres without implementing it. Only lengths.py, checks.py and AGENTS.md may change. A trusted validator checks m and executes checks.py. Keep all stages concise."
	d, err := s.Design(t.Context(), DesignRequest{ProjectID: p.ID, Goal: goal, Cycle: true})
	if err != nil {
		t.Fatal(err)
	}
	d = cycleChecks(d, []string{"python3", "-B", filepath.Join(dir, "protected.py")}, "Protected Python runs checks.py and separately asserts metres(2, 'm') == 2. Exit 0 confirms all assertions.")
	d.LocalCommit = true
	d.Limits = Limits{2, 1500, 3, 2, 1}
	w, err := s.Save(t.Context(), Workflow{ProjectID: p.ID, Enabled: true, Definition: d}, "Verified project cycle with local commits.")
	if err != nil {
		t.Fatal(err)
	}
	r, err := s.Start(t.Context(), StartRequest{ID: w.ID, Version: w.Version, RequestID: rand.Text(), Authorize: true})
	if err != nil {
		t.Fatal(err)
	}
	for r.Status == "running" {
		time.Sleep(time.Second)
		r, err = s.Run(r.ID)
		if err != nil {
			t.Fatal(err)
		}
		data, err := json.MarshalIndent(r, "", "  ")
		if err != nil {
			t.Fatal(err)
		}
		writeFixture(t, dir, "cycle-run.json", string(data))
	}
	if r.Status != "completed" || len(r.Iterations) != 2 {
		t.Fatalf("%s: %s", r.Status, r.Reason)
	}
	assertCycleThreads(t, r)
	for _, it := range r.Iterations {
		if it.Commit == "" || it.Commit != it.End.Revision || it.Handoff == "" || it.NextObjective == "" {
			t.Fatal("missing accepted local commit, topic or handoff")
		}
		t.Log("round", it.Number, "commit", it.Commit, "next", it.NextObjective)
	}
	cmd := exec.Command("python3", "-B", "-c", "from lengths import metres; assert metres(2,'m')==2 and metres(2,'km')==2000 and metres(2,'cm')==0.02")
	cmd.Dir = root
	if err := cmd.Run(); err != nil {
		t.Fatal("post-run acceptance failed")
	}
}

func assertCycleThreads(t *testing.T, r Run) {
	t.Helper()
	previous := ""
	for i, it := range r.Iterations {
		thread := ""
		for _, a := range it.Attempts {
			if a.Status != "passed" {
				continue
			}
			switch a.NodeID {
			case "work":
				thread = a.Thread
				if thread == "" || thread == previous {
					t.Fatal("writer reused across rounds")
				}
				if i > 0 && (!strings.Contains(a.Prompt, r.Iterations[i-1].Handoff) || it.Objective != r.Iterations[i-1].NextObjective || it.Attempts[0].NodeID != "work") {
					t.Fatal("accepted handoff lost or topic selected twice")
				}
			case "improve", "commit", "next", "handoff":
				if thread == "" || a.Thread != thread {
					t.Fatal("failed to resume writer for", a.NodeID)
				}
			case "verify", "review", "retrospective", "recheck":
				if a.Thread == thread {
					t.Fatal("check reused writer context")
				}
			}
		}
		previous = thread
	}
}
