package workflows

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json/v2"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/projectfiles"
	"github.com/cofy-x/axv/apps/server/internal/storage"
)

type fixtureExecutor struct {
	calls atomic.Int32
	busy  atomic.Bool
	run   func(context.Context, Invocation, int) (Result, error)
}

func (f *fixtureExecutor) Busy(string) (bool, error) { return f.busy.Load(), nil }
func (f *fixtureExecutor) Execute(ctx context.Context, in Invocation) (Receipt, error) {
	thread := in.Resume
	if thread == "" {
		thread = rand.Text()
	}
	if err := in.Started(thread); err != nil {
		return Receipt{}, err
	}
	i := int(f.calls.Add(1))
	r := passing()
	var err error
	if f.run != nil {
		r, err = f.run(ctx, in, i)
	}
	b, _ := json.Marshal(r)
	return Receipt{Thread: thread, Output: b, Tokens: 11}, err
}
func passing() Result {
	return Result{Outcome: "pass", Summary: "Checked example.", Objective: "Add an example", Rationale: "Missing example.", Next: "Verify another example."}
}

type bench struct {
	*Service
	t       *testing.T
	db      *storage.Store
	project storage.ProjectRef
	data    string
	exec    *fixtureExecutor
}

func newBench(t *testing.T) *bench {
	t.Helper()
	base := t.TempDir()
	db, err := storage.Open(filepath.Join(base, "axv.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	p, err := projectfiles.New(db).Register(t.Context(), "Example", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	b := &bench{t: t, db: db, project: p, data: filepath.Join(base, "workflows"), exec: &fixtureExecutor{}}
	b.open()
	t.Cleanup(func() {
		if b.Service != nil {
			b.Close()
		}
	})
	return b
}
func (b *bench) open() {
	b.t.Helper()
	s, err := Open(b.t.Context(), b.data, b.db, b.exec)
	if err != nil {
		b.t.Fatal(err)
	}
	b.Service = s
}
func (b *bench) save(d Definition) Workflow {
	b.t.Helper()
	w, err := b.Save(b.t.Context(), Workflow{Definition: d, Enabled: true, ProjectID: b.project.ID}, "Initial")
	if err != nil {
		b.t.Fatal(err)
	}
	return w
}
func (b *bench) start(w Workflow) Run {
	b.t.Helper()
	r, err := b.Start(b.t.Context(), StartRequest{ID: w.ID, Version: w.Version, RequestID: rand.Text(), Authorize: true})
	if err != nil {
		b.t.Fatal(err)
	}
	return r
}
func (b *bench) wait(r Run, status string) Run {
	b.t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		var err error
		r, err = b.Run(r.ID)
		if err != nil {
			b.t.Fatal(err)
		}
		if r.Status == status {
			return r
		}
		if r.terminal() {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	b.t.Fatalf("waiting for %s: %s at %s (%s)", status, r.Status, r.Node, r.Reason)
	return r
}
func (b *bench) act(r Run, action string) Run {
	b.t.Helper()
	r, err := b.Control(b.t.Context(), r.ID, Control{Action: action, UpdatedAt: r.UpdatedAt})
	if err != nil {
		b.t.Fatalf("%s: %v", action, err)
	}
	return r
}
func stages(kinds ...string) Definition {
	return template("Example", "Support the project.", "Improve the examples.", kinds...)
}
func command(args ...string) Node {
	return Node{ID: "trusted", Kind: "command", Command: args, Name: "Trusted check", Context: "fresh", Timeout: 10}
}

func TestTransactionalAdmission(t *testing.T) {
	b := newBench(t)
	d := stages("select")
	d.Nodes[0].Approval = true
	w := b.save(d)
	alias := filepath.Join(t.TempDir(), "alias")
	if err := os.Symlink(b.project.RootPath, alias); err != nil {
		t.Fatal(err)
	}
	p, err := projectfiles.New(b.db).Register(t.Context(), "Alias", alias)
	if err != nil || p.ID != b.project.ID {
		t.Fatal("alias registration")
	}
	req := StartRequest{ID: w.ID, Version: w.Version, RequestID: rand.Text(), Authorize: true}
	var wg sync.WaitGroup
	results := make(chan Run, 8)
	for range 8 {
		wg.Go(func() {
			r, err := b.Start(t.Context(), req)
			if err != nil {
				t.Error(err)
				return
			}
			results <- r
		})
	}
	wg.Wait()
	close(results)
	var first Run
	for r := range results {
		if first.ID != "" && r.ID != first.ID {
			t.Fatal("duplicate admission")
		}
		first = r
	}
	first = b.wait(first, "approval")
	other := b.save(d)
	if _, err = b.Start(t.Context(), StartRequest{ID: other.ID, Version: 1, RequestID: rand.Text(), Authorize: true}); !errors.Is(err, occupied) {
		t.Fatal(err)
	}
	if _, err = b.Start(t.Context(), StartRequest{ID: other.ID, Version: 1, RequestID: req.RequestID, Authorize: true}); !errors.Is(err, stale) {
		t.Fatal(err)
	}
	if _, err = b.Start(t.Context(), StartRequest{ID: other.ID, Version: 1, RequestID: rand.Text(), Authorize: false}); err == nil {
		t.Fatal("missing authorization")
	}
	b.project, err = projectfiles.New(b.db).Register(t.Context(), "Independent", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	second := b.wait(b.start(b.save(d)), "approval")
	if items, err := b.Attention(); err != nil || len(items) != 2 {
		t.Fatalf("%v %v", items, err)
	}
	b.wait(b.act(second, "approve"), "completed")
	b.act(first, "cancel")
	req.RequestID = rand.Text()
	var admitted atomic.Int32
	for range 8 {
		wg.Go(func() {
			in := req
			in.RequestID = rand.Text()
			_, err := b.Start(t.Context(), in)
			if err == nil {
				admitted.Add(1)
			} else if !errors.Is(err, occupied) {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	if admitted.Load() != 1 {
		t.Fatalf("admitted %d", admitted.Load())
	}
}

func TestOwnerControls(t *testing.T) {
	for _, tc := range []struct{ action, want string }{{"pause", "paused"}, {"stop-node", "stopped"}, {"stop-iteration", "paused"}, {"cancel", "cancelled"}} {
		t.Run(tc.action, func(t *testing.T) {
			b := newBench(t)
			release := make(chan struct{})
			started := make(chan struct{})
			b.exec.run = func(ctx context.Context, in Invocation, i int) (Result, error) {
				if i == 1 {
					close(started)
					select {
					case <-release:
					case <-ctx.Done():
						return Result{}, ctx.Err()
					}
				}
				return passing(), nil
			}
			d := stages("select", "handoff")
			d.Limits.Iterations = 2
			r := b.start(b.save(d))
			select {
			case <-started:
			case <-time.After(5 * time.Second):
				t.Fatal("never launched")
			}
			r, _ = b.Run(r.ID)
			b.act(r, tc.action)
			close(release)
			r = b.wait(r, tc.want)
			if tc.action == "stop-iteration" && r.current().Handoff == "" {
				t.Fatal("no handoff")
			}
			if tc.want == "paused" {
				r = b.act(r, "resume")
				r = b.wait(r, "completed")
				if r.Iteration != 2 || b.exec.calls.Load() != 4 || !strings.Contains(r.current().Attempts[0].Prompt, r.Iterations[0].Handoff) {
					t.Fatal("lost iteration boundary")
				}
			}
		})
	}
}

func TestRetryReworkAndMandatoryCheck(t *testing.T) {
	for _, tc := range []struct {
		name, want string
		calls      int32
	}{{"rework", "completed", 5}, {"limit", "failed", 4}, {"command", "failed", 1}, {"retry", "blocked", 2}, {"retrospective", "failed", 1}, {"no-work", "stopped", 1}, {"partial", "recovery", 1}} {
		t.Run(tc.name, func(t *testing.T) {
			b := newBench(t)
			d := stages("work", "review", "verify")
			switch tc.name {
			case "command":
				d.Nodes = []Node{templateNode("work"), command("sh", "-c", "exit 7")}
				d.Limits.Failures = 1
				b.executor = &withCommands{b.exec, NewExecutor(filepath.Join(b.data, "private"), "")}
			case "retry":
				d = stages("select")
				d.Nodes[0].Retries = 1
				d.Limits.Consecutive = 4
			case "retrospective":
				d = stages("retrospective")
				d.Limits.Failures = 1
			case "no-work":
				d = stages("select")
			}
			b.exec.run = func(ctx context.Context, in Invocation, i int) (Result, error) {
				r := passing()
				switch tc.name {
				case "partial":
					return r, errors.Join(os.WriteFile(filepath.Join(in.Root, "changed"), []byte("changed"), 0600), errors.New("missing receipt"))
				case "retry":
					return r, errors.New("simulated failure")
				case "retrospective":
					r.Findings = []Finding{{Severity: "P0"}}
				case "no-work":
					r.Outcome = "stop"
				case "limit", "rework":
					if i == 2 || tc.name == "limit" && i == 4 {
						r.Outcome = "fail"
						r.Findings = []Finding{{"high", "Unclear example.", "none", "Correct the example.", "guide.md", ""}}
					}
				}
				return r, nil
			}
			r := b.wait(b.start(b.save(d)), tc.want)
			if b.exec.calls.Load() != tc.calls {
				t.Fatalf("unexpected count %d", b.exec.calls.Load())
			}
			if tc.name == "rework" {
				a := r.current().Attempts
				if a[1].Status != "failed" || a[2].Kind != "rework" || !strings.Contains(a[2].Prompt, "Correct the example.") {
					t.Fatal("missing findings or execution identity")
				}
			}
			if tc.name == "command" && !strings.Contains(r.last().Error, "exit 7") {
				t.Fatal(r.last().Error)
			}
		})
	}
}

type withCommands struct {
	*fixtureExecutor
	native Executor
}

func (w *withCommands) Execute(ctx context.Context, in Invocation) (Receipt, error) {
	if len(in.Command) > 0 {
		return w.native.Execute(ctx, in)
	}
	return w.fixtureExecutor.Execute(ctx, in)
}

func TestDriftAndInvalidEvidence(t *testing.T) {
	for _, mode := range []string{"drift", "missing", "replaced", "handoff", "tamper"} {
		t.Run(mode, func(t *testing.T) {
			b := newBench(t)
			root := b.project.RootPath
			writeFixture(t, root, "guide.md", "original")
			d := stages("select", "review")
			d.Nodes[0].Outputs = []string{"guide.md"}
			d.Nodes[1].Approval = true
			if mode == "handoff" || mode == "tamper" {
				d.Limits.Iterations = 2
			}
			r := b.wait(b.start(b.save(d)), "approval")
			if mode == "missing" || mode == "replaced" {
				if err := os.Rename(root, root+"-old"); err != nil {
					t.Fatal(err)
				}
				defer os.Rename(root+"-old", root)
				if mode == "replaced" {
					if err := os.Mkdir(root, 0700); err != nil {
						t.Fatal(err)
					}
					defer os.Remove(root)
				}
			} else if mode == "handoff" {
				if err := os.Remove(filepath.Join(root, "guide.md")); err != nil {
					t.Fatal(err)
				}
			} else {
				writeFixture(t, root, "guide.md", "unexpected")
			}
			r = b.wait(b.act(r, "approve"), "recovery")
			if b.exec.calls.Load() != 1 {
				t.Fatal("ran despite drift")
			}
			if mode == "missing" || mode == "replaced" {
				if _, err := b.Control(t.Context(), r.ID, Control{Action: "recover", UpdatedAt: r.UpdatedAt}); err == nil {
					t.Fatal("new root adopted")
				}
			} else {
				if mode == "drift" {
					writeFixture(t, root, "guide.md", "original")
				}
				r = b.act(b.wait(b.act(r, "recover"), "approval"), "approve")
				if mode == "drift" {
					b.wait(r, "completed")
				} else {
					r = b.wait(r, "recovery")
					if r.current().Handoff != "" {
						t.Fatal("invalid handoff")
					}
				}
			}
		})
	}
}

func TestVersionIsolationAndProposals(t *testing.T) {
	for _, mode := range []string{"automatic", "manual", "reject", "conflict", "unsafe"} {
		t.Run(mode, func(t *testing.T) {
			b := newBench(t)
			d := stages("select", "retrospective", "handoff")
			d.AutoImprove = mode != "manual" && mode != "reject"
			d.Nodes[0].Approval = true
			b.exec.run = func(_ context.Context, _ Invocation, i int) (Result, error) {
				r := passing()
				if i == 2 {
					r.Proposal = &Proposal{"select", "Inspect gaps first.", "Avoid duplicate objectives.", "The selection repeated."}
					if mode == "unsafe" {
						r.Proposal.NodeID = "unknown"
					}
				}
				return r, nil
			}
			w := b.save(d)
			r := b.wait(b.start(w), "approval")
			if mode == "conflict" {
				w.Definition.Name = "Edited"
				if _, err := b.Save(t.Context(), w, "Owner edit"); err != nil {
					t.Fatal(err)
				}
			}
			r = b.wait(b.act(r, "approve"), "completed")
			if mode == "reject" {
				r = b.act(r, "reject")
			}
			if mode == "manual" {
				r = b.act(r, "accept")
			}
			if r.current().Version != 1 {
				t.Fatal("changed in-flight iteration")
			}
			history, err := b.Detail(w.ID)
			if err != nil {
				t.Fatal(err)
			}
			changed := mode == "manual" || mode == "automatic"
			if (history.Versions[0].Definition.Nodes[0].Prompt == "Inspect gaps first.") != changed {
				t.Fatal("proposal violated policy")
			}
			if changed {
				w.Version = 2
				restored, err := b.Save(t.Context(), w, "Restore v1")
				if err != nil || restored.Version != 3 {
					t.Fatal("could not roll back", err)
				}
			}
		})
	}
}

func TestRecoveryDoesNotReplay(t *testing.T) {
	for _, status := range []string{"reserved", "running", "cursor", "sealed"} {
		t.Run(status, func(t *testing.T) {
			b := newBench(t)
			d := stages("select", "handoff")
			d.Nodes[0].Approval = true
			d.Limits.Iterations = 2
			r := b.wait(b.start(b.save(d)), "approval")
			// Simulate process loss at a precise transaction boundary.
			b.cancel()
			b.wg.Wait()
			r, err := b.update(r.ID, func(tx *sql.Tx, r *Run) error {
				r.Status = "running"
				a := Attempt{ID: rand.Text(), NodeID: "select", Status: status}
				switch status {
				case "running":
					a.Thread = rand.Text()
				case "cursor", "sealed":
					a.Status = "passed"
					a.Result = passing()
					r.advance()
					if status == "sealed" {
						r.advance()
						r.current().Handoff = "Verified prior work."
						r.current().End = r.Expected
					}
				}
				r.current().Attempts = []Attempt{a}
				return nil
			})
			if err != nil {
				t.Fatal(err)
			}
			if err = b.Close(); err != nil {
				t.Fatal(err)
			}
			b.open()
			if status == "cursor" || status == "sealed" {
				r = b.wait(r, "approval")
				if r.Iteration != 2 || len(r.Iterations[0].Attempts) != map[string]int{"cursor": 2, "sealed": 1}[status] {
					t.Fatal("duplicate schedule")
				}
				return
			}
			r = b.wait(r, "recovery")
			if b.exec.calls.Load() != 0 || r.last().Status != "interrupted" {
				t.Fatal("replayed after interruption")
			}
			b.exec.busy.Store(true)
			if _, err = b.Control(t.Context(), r.ID, Control{Action: "recover", UpdatedAt: r.UpdatedAt}); err == nil {
				t.Fatal("released a leased attempt")
			}
			b.exec.busy.Store(false)
			b.wait(b.act(r, "recover"), "approval")
		})
	}
}

func TestInputCapabilitiesAndLimits(t *testing.T) {
	b := newBench(t)
	d := stages("select")
	b.exec.run = func(ctx context.Context, in Invocation, i int) (Result, error) {
		r := passing()
		if i == 1 {
			r.Outcome = "input"
		} else if !strings.Contains(in.Prompt, "owner clarification") {
			return r, fmt.Errorf("missing owner input")
		}
		return r, nil
	}
	r := b.wait(b.start(b.save(d)), "input")
	r, err := b.Control(t.Context(), r.ID, Control{Action: "input", Input: "owner clarification", UpdatedAt: r.UpdatedAt})
	if err != nil {
		t.Fatal(err)
	}
	b.wait(r, "completed")
	d.Nodes[0].Tools = []string{"axv-tool-not-installed"}
	r = b.wait(b.start(b.save(d)), "blocked")
	b.act(r, "cancel")
	d.Nodes[0].Tools = nil
	d.Limits.Seconds = 1
	b.exec.run = func(ctx context.Context, in Invocation, i int) (Result, error) {
		<-ctx.Done()
		return Result{}, ctx.Err()
	}
	r = b.wait(b.start(b.save(d)), "failed")
	if !strings.Contains(r.Reason, "elapsed") {
		t.Fatal(r.Reason)
	}
}

func TestCorruptStoreAndReplacedDesktop(t *testing.T) {
	b := newBench(t)
	d := stages("select")
	d.Nodes[0].Approval = true
	r := b.wait(b.start(b.save(d)), "approval")
	if _, err := Open(t.Context(), b.data, b.db, b.exec); err == nil {
		t.Fatal("second scheduler acquired the store")
	}
	if _, err := b.Service.db.Exec("UPDATE runs SET digest=x'ff' WHERE id=?", r.ID); err != nil {
		t.Fatal(err)
	}
	if err := b.Close(); err != nil {
		t.Fatal(err)
	}
	b.Service = nil
	if _, err := Open(t.Context(), b.data, b.db, b.exec); !errors.Is(err, damaged) {
		t.Fatal("corruption ignored", err)
	}
}

func TestContinuationBoundToSuccessfulWriter(t *testing.T) {
	b := newBench(t)
	d := stages("work", "verify")
	n := d.Nodes[0]
	n.ID = "next"
	n.Context = "continue"
	n.From = "work"
	d.Nodes = slices.Insert(d.Nodes, 1, n)
	r := b.wait(b.start(b.save(d)), "completed")
	a := r.current().Attempts
	if a[0].Thread != a[1].Thread || a[2].Thread == a[1].Thread {
		t.Fatal("context leak or identity mismatch")
	}
}
