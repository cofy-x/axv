// Package httpapi exposes the local workflow owner through the desktop API.
package httpapi

import (
	"database/sql"
	"encoding/json/v2"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/platform/httpaccess"
	"github.com/cofy-x/axv/apps/server/internal/platform/httpx"
	"github.com/cofy-x/axv/apps/server/internal/storage"
	"github.com/cofy-x/axv/apps/server/internal/workflows"
)

func reply(w http.ResponseWriter, v any, err error) {
	var p workflows.Problem
	switch {
	case err == nil:
		data, err := json.Marshal(v)
		if err != nil {
			httpx.WriteError(w, 500, "workflow_error", "Cannot encode the workflow response.")
			return
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_, _ = w.Write(data)
	case errors.As(err, &p):
		httpx.WriteError(w, 409, "workflow_conflict", p.Error())
	case errors.Is(err, sql.ErrNoRows):
		httpx.WriteError(w, 404, "not_found", "This workflow or run does not exist.")
	default:
		httpx.WriteError(w, 503, "workflow_unavailable", "Cannot access workflow state. Inspect the workstation profile.")
	}
}

type handler func(*http.Request) (any, error)

func body[T any](fn func(*http.Request, T) (any, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		data, err := httpx.ReadJSONBody(w, r, httpx.DecodeOptions{MaxBytes: 256 << 10, RequireContentType: true, RequireObject: true})
		var in T
		if err != nil || json.Unmarshal(data, &in, json.RejectUnknownMembers(true)) != nil {
			httpx.WriteError(w, 400, "invalid_workflow", "Send one valid workflow request without unknown or duplicate fields.")
			return
		}
		v, err := fn(r, in)
		reply(w, v, err)
	}
}
func get(fn handler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) { v, err := fn(r); reply(w, v, err) }
}
func Register(mux *http.ServeMux, store *storage.Store, s *workflows.Service) {
	routes := http.NewServeMux()
	routes.HandleFunc("GET /api/workflows", get(func(r *http.Request) (any, error) { return s.List(r.Context()) }))
	routes.HandleFunc("GET /api/workflows/models", get(func(r *http.Request) (any, error) {
		return map[string]any{"models": s.Models(r.Context())}, nil
	}))
	routes.HandleFunc("GET /api/workflows/attention", get(func(r *http.Request) (any, error) {
		items, err := s.Attention()
		return map[string]any{"items": items}, err
	}))
	routes.HandleFunc("GET /api/workflows/projects/{id}", get(func(r *http.Request) (any, error) { return s.ProjectStatus(r.Context(), r.PathValue("id")) }))
	routes.HandleFunc("GET /api/workflows/{id}", get(func(r *http.Request) (any, error) { return s.Detail(r.PathValue("id")) }))
	routes.HandleFunc("GET /api/workflows/runs/{id}/summary", get(func(r *http.Request) (any, error) { return s.Summary(r.PathValue("id")) }))
	routes.HandleFunc("GET /api/workflows/runs/{id}/events", serveRunEvents(s))
	routes.HandleFunc("GET /api/workflows/runs/{id}/iterations/{iteration}", get(func(r *http.Request) (any, error) {
		n, err := strconv.Atoi(r.PathValue("iteration"))
		if err != nil || n < 1 {
			return nil, workflows.Problem("Provide a positive iteration number.")
		}
		return s.RunIteration(r.PathValue("id"), n)
	}))
	routes.HandleFunc("GET /api/workflows/runs/{id}/attempts/{attempt}/output", get(func(r *http.Request) (any, error) {
		out, ok, err := s.CheckOutput(r.PathValue("id"), r.PathValue("attempt"))
		return map[string]any{"output": out, "available": ok}, err
	}))
	routes.HandleFunc("GET /api/workflows/runs/{id}", get(func(r *http.Request) (any, error) {
		if r.URL.Query().Get("view") == "latest" {
			return s.RunLatest(r.PathValue("id"))
		}
		return s.Run(r.PathValue("id"))
	}))
	routes.HandleFunc("POST /api/workflows", body(func(r *http.Request, in struct {
		ID         string               `json:"id"`
		Version    int                  `json:"version"`
		ProjectID  string               `json:"projectId"`
		Enabled    bool                 `json:"enabled"`
		Archived   bool                 `json:"archived"`
		Definition workflows.Definition `json:"definition"`
		Reason     string               `json:"reason"`
	}) (any, error) {
		return s.Save(r.Context(), workflows.Workflow{ID: in.ID, Version: in.Version, ProjectID: in.ProjectID, Enabled: in.Enabled, Archived: in.Archived, Definition: in.Definition}, in.Reason)
	}))
	routes.HandleFunc("POST /api/workflows/templates", body(func(r *http.Request, in struct {
		ID      string `json:"id"`
		Version int    `json:"version"`
	}) (any, error) {
		return s.Template(r.Context(), in.ID, in.Version)
	}))
	routes.HandleFunc("POST /api/workflows/portable", body(func(r *http.Request, in struct {
		Definition workflows.Definition `json:"definition"`
	}) (any, error) {
		if err := workflows.Validate(in.Definition); err != nil {
			return nil, workflows.Problem(err.Error())
		}
		return workflows.Portable(in.Definition), nil
	}))
	routes.HandleFunc("POST /api/workflows/design", body(func(r *http.Request, in workflows.DesignRequest) (any, error) { return s.Design(r.Context(), in) }))
	routes.HandleFunc("POST /api/workflows/preview", body(func(r *http.Request, in workflows.DesignRequest) (any, error) {
		prompt, err := s.Preview(r.Context(), in)
		return map[string]string{"prompt": prompt}, err
	}))
	routes.HandleFunc("POST /api/workflows/start", body(func(r *http.Request, in workflows.StartRequest) (any, error) { return s.Start(r.Context(), in) }))
	routes.HandleFunc("POST /api/workflows/runs/{id}", body(func(r *http.Request, in workflows.Control) (any, error) {
		return s.Control(r.Context(), r.PathValue("id"), in)
	}))
	routes.HandleFunc("POST /api/workflows/runs/{id}/artifacts", body(func(r *http.Request, in struct {
		Iteration int `json:"iteration"`
	}) (any, error) {
		items, err := s.Artifacts(r.Context(), r.PathValue("id"), in.Iteration)
		return map[string]any{"items": items}, err
	}))
	guard := func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if !httpaccess.LocalRequest(r, r.Method != http.MethodGet) {
			httpx.WriteError(w, 403, "host_forbidden", "Open Workflows on the local desktop.")
			return
		}
		id, err := store.DatabaseID(r.Context())
		if err != nil || s == nil {
			httpx.WriteError(w, 503, "workflow_unavailable", "Workflow storage is unavailable. Preserve the profile for recovery.")
			return
		}
		if !httpaccess.RequireDatabaseIdentity(w, r, id, false) {
			return
		}
		if r.URL.Path == "/api/workflows/design" {
			_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(200 * time.Second))
		} else if r.Method == http.MethodPost && (r.URL.Path == "/api/workflows/start" || r.URL.Path == "/api/workflows/preview" || strings.HasPrefix(r.URL.Path, "/api/workflows/runs/")) {
			_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(120 * time.Second))
		}
		routes.ServeHTTP(w, r)
	}
	mux.HandleFunc("/api/workflows", guard)
	mux.HandleFunc("/api/workflows/", guard)
}
