package publish

import (
	"errors"
	"net/http"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/cloudflare/access"
	"github.com/cofy-x/axv/apps/server/internal/cloudflare/policy"
	"github.com/cofy-x/axv/apps/server/internal/platform/httpaccess"
	"github.com/cofy-x/axv/apps/server/internal/platform/httpx"
)

func (m *Manager) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/cloudflare-publications", m.listHTTP)
	mux.HandleFunc("POST /api/cloudflare-publications", m.publishHTTP)
	mux.HandleFunc("POST /api/cloudflare-publications/{id}/unpublish", m.unpublishHTTP)
	mux.HandleFunc("POST /api/cloudflare-publications/{id}/retry", m.retryHTTP)
}

func controlReply(w http.ResponseWriter, status int, value any) {
	httpx.WriteJSON(w, status, value)
}

func controlError(w http.ResponseWriter, status int, code, message string) {
	httpx.WriteError(w, status, code, message)
}

func writeFailure(w http.ResponseWriter, err error) {
	var p *Problem
	if errors.As(err, &p) {
		controlError(w, p.Status, p.Code, p.Message)
	} else {
		controlError(w, 503, "publication_unavailable", "The publication change could not complete. Inspect its original status before retrying.")
	}
}

func allowed(w http.ResponseWriter, r *http.Request) bool {
	if r.URL.RawQuery != "" || r.URL.ForceQuery || !httpaccess.AllowRequest(r, r.Method != http.MethodGet && r.Method != http.MethodHead) {
		controlError(w, 403, "publication_forbidden", "Open publishing controls from the AXV desktop.")
		return false
	}
	return true
}

func decodeControl(w http.ResponseWriter, r *http.Request, result any) error {
	return httpx.DecodeJSON(w, r, result, httpx.DecodeOptions{
		MaxBytes:           16 << 10,
		RequireContentType: true,
		RequireUnicode:     true,
		RequireObject:      true,
	})
}

func (m *Manager) listHTTP(w http.ResponseWriter, r *http.Request) {
	if !allowed(w, r) {
		return
	}
	settings, err := m.options.Settings()
	supported, reason := m.Availability()
	result := map[string]any{"instanceId": m.InstanceID(), "publications": m.List(), "supported": supported}
	if err == nil && validateManagement(settings) == nil {
		mode, _ := policy.AllocationMode(settings.Domain)
		result["domain"] = settings.Domain
		result["isolation"] = map[string]any{"mode": mode, "domain": settings.Domain, "maxOwnerSessionSeconds": int(access.LeaseDuration / time.Second), "uniqueHostnames": true, "retiredSitesReusable": false}
	}
	if !supported {
		result["reason"] = reason
	}
	controlReply(w, 200, result)
}

func (m *Manager) publishHTTP(w http.ResponseWriter, r *http.Request) {
	if !allowed(w, r) {
		return
	}
	var input Registration
	if decodeControl(w, r, &input) != nil || r.Header.Get(httpaccess.HostIDHeader) == "" || r.Header.Get(httpaccess.HostIDHeader) != input.Binding.HostID {
		controlError(w, 400, "invalid_publication_request", "Provide one bounded original publication request and its exact host identity.")
		return
	}
	value, err := m.Publish(r.Context(), input)
	if err != nil {
		writeFailure(w, err)
		return
	}
	controlReply(w, 202, value)
}

func (m *Manager) selected(w http.ResponseWriter, r *http.Request) (record, bool) {
	if !allowed(w, r) {
		return record{}, false
	}
	var empty struct{}
	if decodeControl(w, r, &empty) != nil {
		controlError(w, 400, "invalid_publication_request", "Provide an empty JSON object.")
		return record{}, false
	}
	item, ok := m.record(r.PathValue("id"))
	if !ok {
		controlError(w, 404, "publication_not_found", "The original publication was not found.")
		return record{}, false
	}
	if r.Header.Get(httpaccess.HostIDHeader) != item.Input.Binding.HostID {
		controlError(w, 409, "publication_binding_changed", "This action belongs to the publication's original VM host.")
		return record{}, false
	}
	return item, true
}

func (m *Manager) unpublishHTTP(w http.ResponseWriter, r *http.Request) {
	item, ok := m.selected(w, r)
	if !ok {
		return
	}
	value, err := m.Unpublish(r.Context(), item.Publication.ID)
	if err != nil {
		writeFailure(w, err)
		return
	}
	controlReply(w, 202, value)
}

func (m *Manager) retryHTTP(w http.ResponseWriter, r *http.Request) {
	item, ok := m.selected(w, r)
	if !ok {
		return
	}
	value, err := m.Retry(r.Context(), item.Publication.ID)
	if err != nil {
		writeFailure(w, err)
		return
	}
	controlReply(w, 202, value)
}
