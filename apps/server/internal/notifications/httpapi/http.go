// Package httpapi exposes the workstation notification and Web Push HTTP handlers.
package httpapi

import (
	"errors"
	"net/http"
	"net/url"
	"strings"

	"github.com/cofy-x/axv/apps/server/internal/notifications"
	"github.com/cofy-x/axv/apps/server/internal/platform/httpaccess"
	"github.com/cofy-x/axv/apps/server/internal/platform/httpx"
)

// Handler serves `/api/notifications` routes backed by a Manager.
type Handler struct {
	manager *notifications.Manager
}

// New constructs an HTTP handler for notification and push routes.
func New(manager *notifications.Manager) *Handler {
	return &Handler{manager: manager}
}

// Register attaches `/api/notifications` endpoints to mux.
func (h *Handler) Register(mux *http.ServeMux) {
	mux.HandleFunc("/api/notifications", h.serve)
	mux.HandleFunc("/api/notifications/", h.serve)
}

// RegisterUnavailable registers a fallback handler when notification storage could not be opened.
func RegisterUnavailable(mux *http.ServeMux) {
	unavailable := func(w http.ResponseWriter, r *http.Request) {
		httpx.WriteError(w, http.StatusServiceUnavailable, "notification_store_unavailable", "Notification storage could not be opened. Existing records were preserved.")
	}
	mux.HandleFunc("/api/notifications", unavailable)
	mux.HandleFunc("/api/notifications/", unavailable)
}

func failure(w http.ResponseWriter, err error) {
	status, code, message := 503, "notification_store_unavailable", "Notification storage is unavailable. Existing records were preserved."
	switch {
	case errors.Is(err, notifications.ErrPushService):
		status, code, message = 400, "push_service_unsupported", "This browser's push service is not supported. AXV currently accepts Google FCM, Mozilla and Apple push services."
	case errors.Is(err, notifications.ErrConflict):
		status, code, message = 409, "notification_conflict", "The original notification store or configuration changed. Review it before trying again."
	case errors.Is(err, notifications.ErrInput):
		status, code, message = 400, "invalid_notification_request", "Review the notification settings and saved credentials."
	case errors.Is(err, notifications.ErrMissing):
		status, code, message = 404, "notification_unavailable", "The original notification is unavailable."
	}
	httpx.WriteError(w, status, code, message)
}

func (h *Handler) serve(w http.ResponseWriter, r *http.Request) {
	if !httpaccess.AllowRequest(r, r.Method != http.MethodGet) {
		httpx.WriteError(w, 403, "forbidden", "Owner access is required.")
		return
	}
	local := httpaccess.LocalRequest(r, false)
	path := strings.TrimPrefix(r.URL.Path, "/api/notifications")
	if path == "/push" || strings.HasPrefix(path, "/push/") {
		h.servePush(w, r, strings.TrimPrefix(path, "/push"))
		return
	}
	if r.Method == http.MethodGet && path == "" {
		if r.URL.RawQuery != "" {
			failure(w, notifications.ErrInput)
			return
		}
		snapshot := h.manager.Snapshot()
		snapshot.CanConfigure = local
		if !local {
			snapshot.Config = notifications.Config{Enabled: snapshot.Config.Enabled, EventTypes: snapshot.Config.EventTypes}
		}
		httpx.WriteJSON(w, 200, snapshot)
		return
	}
	if r.Method == http.MethodGet && path != "" {
		query, err := parseDetail(r)
		if err != nil {
			failure(w, err)
			return
		}
		event, resolution, err := h.manager.Detail(r.Context(), query, strings.TrimPrefix(path, "/"))
		if err != nil {
			failure(w, err)
			return
		}
		httpx.WriteJSON(w, 200, map[string]any{"storeId": query, "event": event, "resolution": resolution})
		return
	}
	if r.Method != http.MethodPost || !httpaccess.LocalRequest(r, true) {
		httpx.WriteError(w, 403, "forbidden", "Configure notifications on the local AXV host.")
		return
	}
	if r.URL.RawQuery != "" || strings.Split(r.Header.Get("Content-Type"), ";")[0] != "application/json" {
		failure(w, notifications.ErrInput)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	var err error
	switch path {
	case "/config":
		var input notifications.Update
		if err = notifications.DecodeStrict(r.Body, &input); err == nil {
			err = h.manager.Configure(input)
		}
	case "/test", "/disable":
		var input struct {
			StoreID  string `json:"storeId"`
			Revision uint64 `json:"revision"`
		}
		if err = notifications.DecodeStrict(r.Body, &input); err == nil {
			if path == "/test" {
				err = h.manager.Test(input.StoreID, input.Revision)
			} else {
				err = h.manager.Disable(input.StoreID, input.Revision)
			}
		}
	default:
		err = notifications.ErrMissing
	}
	if err != nil {
		failure(w, err)
		return
	}
	snapshot := h.manager.Snapshot()
	snapshot.CanConfigure = true
	httpx.WriteJSON(w, 200, snapshot)
}

func parseDetail(r *http.Request) (string, error) {
	q, err := url.ParseQuery(r.URL.RawQuery)
	// Reject unknown, duplicate and malformed query forms.
	if err != nil || r.URL.RawQuery == "" || len(q) != 1 || len(q["storeId"]) != 1 || q.Get("storeId") == "" {
		err = notifications.ErrInput
	}
	return q.Get("storeId"), err
}
