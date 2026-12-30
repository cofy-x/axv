package httpapi

import (
	"bufio"
	"context"
	"encoding/json/v2"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/platform/httpaccess"
	"github.com/cofy-x/axv/apps/server/internal/projectfiles"
	"github.com/cofy-x/axv/apps/server/internal/storage"
	"github.com/cofy-x/axv/apps/server/internal/workflows"
)

type testExecutor struct {
	attempts atomic.Int32
}

func (e *testExecutor) Busy(string) (bool, error) { return false, nil }

func (e *testExecutor) Execute(ctx context.Context, in workflows.Invocation) (workflows.Receipt, error) {
	if in.Started == nil {
		return workflows.Receipt{Thread: "designer", Output: []byte(`{"name":"Refined","prompt":"Check the examples.","inputs":[],"outputs":[],"criteria":"Retain public interfaces."}`)}, nil
	}
	n := e.attempts.Add(1)
	thread := "agent"
	if n > 1 {
		thread = fmt.Sprintf("agent-%d", n)
	}
	if err := in.Started(thread); err != nil {
		return workflows.Receipt{}, err
	}
	out, err := json.Marshal(workflows.Result{Outcome: "pass", Summary: "Inspected examples.", Objective: "Improve the guide", Rationale: "A missing example."})
	return workflows.Receipt{Thread: thread, Output: out, Tokens: 12}, err
}

type desktop struct {
	mux      *http.ServeMux
	store    *storage.Store
	executor *testExecutor
	identity string
	project  storage.ProjectRef
}

func openDesktop(t *testing.T) desktop {
	t.Helper()
	dir := t.TempDir()
	db, err := storage.Open(filepath.Join(dir, "desktop.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	id, err := db.DatabaseID(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	p, err := projectfiles.New(db).Register(t.Context(), "Guide", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	exec := new(testExecutor)
	service, err := workflows.Open(t.Context(), filepath.Join(dir, "workflows"), db, exec)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { service.Close() })
	mux := http.NewServeMux()
	Register(mux, db, service)
	return desktop{mux, db, exec, id, p}
}

func (d desktop) request(t *testing.T, path string, body any) *http.Request {
	t.Helper()
	method, raw := http.MethodGet, ""
	if body != nil {
		method = http.MethodPost
		if text, ok := body.(string); ok {
			raw = text
		} else {
			bytes, err := json.Marshal(body)
			if err != nil {
				t.Fatal(err)
			}
			raw = string(bytes)
		}
	}
	r := httptest.NewRequestWithContext(t.Context(), method, "http://localhost:9080/api/workflows"+path, strings.NewReader(raw))
	r.RemoteAddr = "127.0.0.1:1234"
	r.Header.Set(httpaccess.DatabaseIdentityHeader, d.identity)
	if body != nil {
		r.Header.Set("Origin", "http://localhost:9080")
		r.Header.Set("Content-Type", "application/json")
	}
	return r
}

func (d desktop) serve(t *testing.T, r *http.Request, status int, out any) string {
	t.Helper()
	w := httptest.NewRecorder()
	d.mux.ServeHTTP(w, r)
	if w.Code != status || w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("%s %s: expected %d and private response headers, got %d %s", r.Method, r.URL, status, w.Code, w.Body)
	}
	if out != nil {
		if err := json.Unmarshal(w.Body.Bytes(), out); err != nil {
			t.Fatal(err)
		}
	}
	return w.Body.String()
}

func (d desktop) call(t *testing.T, path string, body any, status int, out any) string {
	t.Helper()
	return d.serve(t, d.request(t, path, body), status, out)
}

func (d desktop) wait(t *testing.T, id, status string) workflows.Run {
	t.Helper()
	var run workflows.Run
	for end := time.Now().Add(8 * time.Second); time.Now().Before(end); {
		d.call(t, "/runs/"+id, nil, 200, &run)
		if run.Status == status {
			return run
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("expected %s, got %s (%s)", status, run.Status, run.Reason)
	return workflows.Run{}
}

func TestWorkflowAccess(t *testing.T) {
	d := openDesktop(t)
	for _, tc := range []struct {
		name   string
		mutate func(*http.Request)
		status int
		code   string
	}{
		{"missing origin", func(r *http.Request) { r.Header.Del("Origin") }, 403, "host_forbidden"},
		{"wrong origin", func(r *http.Request) { r.Header.Set("Origin", "http://localhost:8181") }, 403, "host_forbidden"},
		{"remote peer", func(r *http.Request) { r.RemoteAddr = "192.0.2.1:1313"; r.Header.Set("X-Forwarded-For", "127.0.0.1") }, 403, "host_forbidden"},
		{"missing identity", func(r *http.Request) { r.Header.Del(httpaccess.DatabaseIdentityHeader) }, 428, "database_identity_required"},
		{"duplicate identity", func(r *http.Request) { r.Header.Add(httpaccess.DatabaseIdentityHeader, d.identity) }, 400, "invalid_database_identity"},
		{"obsolete database", func(r *http.Request) { r.Header.Set(httpaccess.DatabaseIdentityHeader, "previous") }, 409, "database_changed"},
		{"wrong media type", func(r *http.Request) { r.Header.Set("Content-Type", "text/plain") }, 400, "invalid_workflow"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := d.request(t, "/start", "{}")
			tc.mutate(r)
			var problem struct {
				Code string `json:"code"`
			}
			d.serve(t, r, tc.status, &problem)
			if problem.Code != tc.code {
				t.Fatalf("unexpected code %s", problem.Code)
			}
		})
	}
	remote := httptest.NewRequest(http.MethodGet, "https://host.example.test/api/workflows", nil)
	remote.Header.Set(httpaccess.DatabaseIdentityHeader, d.identity)
	remote, err := httpaccess.WithAuthenticatedRemote(remote, "https://host.example.test")
	if err != nil {
		t.Fatal(err)
	}
	d.serve(t, remote, 403, nil)
	d.call(t, "?databaseId="+d.identity, nil, 400, nil)
	d.call(t, "/absent", nil, 404, nil)
	for _, body := range []string{`{"authorize":true,"authorize":true}`, `{"authorize":true,"command":["x"]}`, `{"id":1}`, `{}{}`, `null`, strings.Repeat(" ", 256<<10) + "{}"} {
		d.call(t, "/start", body, 400, nil)
	}
	d.mux = http.NewServeMux()
	Register(d.mux, d.store, nil)
	d.call(t, "", nil, 503, nil)
}

func TestModelCatalog(t *testing.T) {
	d := openDesktop(t)
	home, bin := t.TempDir(), t.TempDir()
	t.Setenv("CODEX_HOME", home)
	t.Setenv("PATH", bin)
	t.Setenv("OPENAI_API_KEY", "private")
	t.Setenv("GITHUB_TOKEN", "private")
	r := d.request(t, "/models", nil)
	r.Header.Del(httpaccess.DatabaseIdentityHeader)
	d.serve(t, r, 428, nil)
	if got := d.call(t, "/models", nil, 200, nil); got != `{"models":[]}` {
		t.Fatalf("missing CLI: %s", got)
	}
	const bundled = `#!/bin/sh
set -eu
test "$*" = "debug models --bundled"
test -z "${OPENAI_API_KEY:-}${GITHUB_TOKEN:-}"
test "$CODEX_HOME" = "$HOME" && test "$HOME" = "$PWD" || exit 1
echo '{"models":[{"slug":"packaged","visibility":"list"}]}'
`
	if err := os.WriteFile(filepath.Join(bin, "codex"), []byte(bundled), 0700); err != nil {
		t.Fatal(err)
	}
	cache := filepath.Join(home, "models_cache.json")
	if err := os.WriteFile(cache, []byte("{"), 0600); err != nil {
		t.Fatal(err)
	}
	if got := d.call(t, "/models", nil, 200, nil); got != `{"models":[{"id":"packaged","name":"packaged","efforts":[]}]}` {
		t.Fatalf("offline fallback: %s", got)
	}
	const cached = `{"identity":"private","models":[
		{"visibility":"list","slug":"sample-v3.1","display_name":"Sample","model_messages":"private","supported_reasoning_levels":[
			{"effort":"low"},{"effort":"ultra"},{"effort":"unsupported"},{"effort":"low"}]},
		{"visibility":"list","slug":"sample-v3.1","display_name":"duplicate"},
		{"visibility":"list","slug":"--config"},
		{"visibility":"hide","slug":"internal"}
	]}`
	if err := os.WriteFile(cache, []byte(cached), 0600); err != nil {
		t.Fatal(err)
	}
	if got := d.call(t, "/models", nil, 200, nil); got != `{"models":[{"id":"sample-v3.1","name":"Sample","efforts":["low","ultra"]}]}` {
		t.Fatalf("unexpected model data: %s", got)
	}
}

func TestWorkflowLifecycleHTTP(t *testing.T) {
	d := openDesktop(t)
	var catalog workflows.Catalog
	d.call(t, "", nil, 200, &catalog)
	if len(catalog.Workflows) != 0 || len(catalog.Templates) < 2 || len(catalog.Capabilities) == 0 {
		t.Fatal("unexpected initial catalog")
	}
	def := catalog.Templates[0]
	def.Nodes = def.Nodes[:1]
	def.Nodes[0].Approval = true
	var w workflows.Workflow
	d.call(t, "", map[string]any{"projectId": "absent", "definition": def}, 409, nil)
	d.call(t, "", map[string]any{"projectId": d.project.ID, "definition": def}, 200, &w)
	if w.Enabled || w.Version != 1 || w.ID == "" {
		t.Fatal("expected a disabled first version")
	}
	start := workflows.StartRequest{ID: w.ID, Version: w.Version, Authorize: true, RequestID: "bounded-request"}
	d.call(t, "/start", start, 409, nil)
	edit := map[string]any{"id": w.ID, "version": w.Version, "projectId": d.project.ID, "definition": def, "enabled": true, "reason": "Enable first trial."}
	d.call(t, "", edit, 200, &w)
	d.call(t, "", edit, 409, nil)
	d.call(t, "/start", start, 409, nil)
	start.Version, start.Authorize = w.Version, false
	d.call(t, "/start", start, 409, nil)
	start.Authorize = true
	var run workflows.Run
	d.call(t, "/start", start, 200, &run)
	run = d.wait(t, run.ID, "approval")
	if d.executor.attempts.Load() != 0 || !run.Definition.Nodes[0].Approval || run.Version != 2 {
		t.Fatal("approval bypass")
	}
	var pending struct {
		Items []workflows.Attention `json:"items"`
	}
	d.call(t, "/attention", nil, 200, &pending)
	if len(pending.Items) != 1 || pending.Items[0].RunID != run.ID {
		t.Fatal("missing attention")
	}
	path := "/runs/" + run.ID
	d.call(t, path, workflows.Control{Action: "approve", UpdatedAt: "stale"}, 409, nil)
	d.call(t, path, workflows.Control{Action: "resume", UpdatedAt: run.UpdatedAt}, 409, nil)
	d.call(t, path, workflows.Control{Action: "approve", UpdatedAt: run.UpdatedAt}, 200, nil)
	run = d.wait(t, run.ID, "completed")
	var summary workflows.Summary
	d.call(t, path+"/summary", nil, 200, &summary)
	var checkOut struct {
		Output    string `json:"output"`
		Available bool   `json:"available"`
	}
	d.call(t, path+"/attempts/missing/output", nil, 200, &checkOut)
	if checkOut.Available || checkOut.Output != "" {
		t.Fatalf("unexpected missing check output: %+v", checkOut)
	}
	var replay workflows.Run
	d.call(t, "/start", start, 200, &replay)
	if replay.ID != run.ID || d.executor.attempts.Load() != 1 || run.Iterations[0].Handoff == "" || summary != run.Summary {
		t.Fatal("missing completion or duplicate invocation")
	}
	edit["version"], edit["archived"], edit["reason"] = w.Version, true, "Archive first trial."
	d.call(t, "", edit, 200, &w)
	if !w.Archived || w.Enabled {
		t.Fatal("archive did not disable future starts")
	}
	start.Version, start.RequestID = w.Version, "new-request"
	d.call(t, "/start", start, 409, nil)
	var history workflows.Detail
	d.call(t, "/"+w.ID, nil, 200, &history)
	if len(history.Runs) != 1 || history.Runs[0].ID != run.ID || len(history.Versions) != 3 || history.Versions[0].Reason != "Archive first trial." {
		t.Fatal("archive lost version or execution history")
	}
}

func TestWorkflowTemplateAndDesignHTTP(t *testing.T) {
	d := openDesktop(t)
	def := workflows.Templates()[0]
	def.Model, def.ReasoningEffort = "test-model", "ultra"
	def.AutoImprove = true
	def.Engineering = []string{"P0"}
	def.Nodes[0].Prompt = "private guidance"
	def.Nodes[2] = workflows.Node{ID: "trusted", Name: "Check", Kind: "command", Context: "fresh", Timeout: 30, Command: []string{"private-validator"}}
	var w workflows.Workflow
	d.call(t, "", map[string]any{"projectId": d.project.ID, "definition": def, "enabled": true}, 200, &w)
	d.call(t, "/templates", map[string]any{"id": w.ID, "version": 2}, 409, nil)
	created := d.call(t, "/templates", map[string]any{"id": w.ID, "version": w.Version}, 200, nil)
	var portable workflows.Definition
	raw := d.call(t, "/portable", map[string]any{"definition": def}, 200, &portable)
	if portable.Model != def.Model || portable.ReasoningEffort != def.ReasoningEffort {
		t.Fatal("lost model on portable import")
	}
	if created != raw || portable.AutoImprove || len(portable.Engineering) != 0 || !portable.Nodes[2].Approval || strings.Contains(raw, "private") || strings.Contains(raw, d.project.ID) {
		t.Fatal("export or template retained authority or project data")
	}
	d.call(t, "/portable", `{"authorize":true,"definition":{}}`, 400, nil)
	design := workflows.DesignRequest{ProjectID: d.project.ID, Definition: &def, Goal: def.Objective, NodeID: def.Nodes[0].ID, Feedback: "Check compatibility."}
	var updated workflows.Definition
	d.call(t, "/design", design, 200, &updated)
	if updated.Nodes[0].Name != "Refined" || updated.Nodes[2].Command[0] != "private-validator" {
		t.Fatal("unexpected design edit")
	}
	var preview struct {
		Prompt string `json:"prompt"`
	}
	d.call(t, "/preview", design, 200, &preview)
	if !strings.Contains(preview.Prompt, "private guidance") || strings.Contains(preview.Prompt, "private-validator") {
		t.Fatal("incorrect prompt scope")
	}
	var history workflows.Detail
	d.call(t, "/"+w.ID, nil, 200, &history)
	if d.executor.attempts.Load() != 0 || len(history.Runs) != 0 || len(history.Versions) != 1 || history.Versions[0].Definition.Nodes[0].Prompt != "private guidance" {
		t.Fatal("a design or preview executed work or persisted changes")
	}
	saved := history.Versions[0].Definition
	if saved.Model != def.Model || saved.ReasoningEffort != def.ReasoningEffort {
		t.Fatal("lost versioned model selection")
	}
}

func TestWorkflowRunPaginationAndSSE(t *testing.T) {
	d := openDesktop(t)
	def := workflows.Templates()[0]
	def.Nodes = def.Nodes[:1]
	def.Nodes[0].Approval = true
	def.Limits.Iterations = 2
	var w workflows.Workflow
	d.call(t, "", map[string]any{"projectId": d.project.ID, "definition": def, "enabled": true}, 200, &w)
	var r workflows.Run
	d.call(t, "/start", workflows.StartRequest{ID: w.ID, Version: w.Version, Authorize: true, RequestID: "sse-req"}, 200, &r)
	r = d.wait(t, r.ID, "approval")

	// Start a real httptest server so ResponseController + Flusher behave as in production.
	srv := httptest.NewServer(d.mux)
	defer srv.Close()

	// SSE rejects remote/unidentified requests cleanly.
	req, _ := http.NewRequestWithContext(t.Context(), http.MethodGet, srv.URL+"/api/workflows/runs/"+r.ID+"/events", nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != 428 {
		t.Fatalf("expected 428 without database identity, got %d", resp.StatusCode)
	}

	// Subscribe to SSE with valid identity, approve node, expect initial approval + terminal completed frame.
	sseCtx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
	defer cancel()
	req, _ = http.NewRequestWithContext(sseCtx, http.MethodGet, srv.URL+"/api/workflows/runs/"+r.ID+"/events", nil)
	req.Header.Set(httpaccess.DatabaseIdentityHeader, d.identity)
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 || !strings.HasPrefix(resp.Header.Get("Content-Type"), "text/event-stream") {
		t.Fatalf("unexpected SSE response: %d %s", resp.StatusCode, resp.Header.Get("Content-Type"))
	}
	reader := bufio.NewReader(resp.Body)
	readEvent := func() workflows.Summary {
		t.Helper()
		for {
			line, err := reader.ReadString('\n')
			if err != nil {
				t.Fatalf("SSE read failed: %v", err)
			}
			if strings.HasPrefix(line, "data: ") {
				var s workflows.Summary
				if err := json.Unmarshal([]byte(strings.TrimPrefix(strings.TrimSpace(line), "data: ")), &s); err != nil {
					t.Fatal(err)
				}
				return s
			}
		}
	}
	first := readEvent()
	if first.Status != "approval" {
		t.Fatalf("expected initial approval frame, got %s", first.Status)
	}
	// Approve iteration 1 and wait for completion (2 iterations).
	d.call(t, "/runs/"+r.ID, workflows.Control{Action: "approve", UpdatedAt: r.UpdatedAt}, 200, nil)
	r = d.wait(t, r.ID, "approval")
	d.call(t, "/runs/"+r.ID, workflows.Control{Action: "approve", UpdatedAt: r.UpdatedAt}, 200, nil)
	r = d.wait(t, r.ID, "completed")
	var last workflows.Summary
	for range 20 {
		last = readEvent()
		if last.Status == "completed" {
			break
		}
	}
	if last.Status != "completed" {
		t.Fatalf("expected SSE completed frame, got %s", last.Status)
	}

	// Verify ?view=latest compacts iteration 1 while keeping iteration 2 intact.
	var latest workflows.Run
	d.call(t, "/runs/"+r.ID+"?view=latest", nil, 200, &latest)
	if len(latest.Iterations) != 2 || !latest.Iterations[0].Compacted || latest.Iterations[0].AttemptCount != 1 || !latest.Iterations[0].HasHandoff || len(latest.Iterations[0].Attempts) != 0 || latest.Iterations[0].Handoff != "" {
		t.Fatalf("expected iteration 1 compacted: %+v", latest.Iterations[0])
	}
	if latest.Iterations[1].Compacted || len(latest.Iterations[1].Attempts) != 1 || latest.Iterations[1].Handoff == "" {
		t.Fatalf("expected latest iteration intact: %+v", latest.Iterations[1])
	}
	// Hydrate compacted iteration 1 by number.
	var it1 workflows.Iteration
	d.call(t, "/runs/"+r.ID+"/iterations/1", nil, 200, &it1)
	if it1.Number != 1 || len(it1.Attempts) != 1 || it1.Handoff == "" {
		t.Fatalf("unexpected hydrated iteration 1: %+v", it1)
	}
	d.call(t, "/runs/"+r.ID+"/iterations/0", nil, 409, nil)
	d.call(t, "/runs/"+r.ID+"/iterations/99", nil, 404, nil)
}
