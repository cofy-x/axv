package apps

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"path"
	"strconv"
	"strings"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/platform/httpaccess"
	"github.com/cofy-x/axv/apps/server/internal/platform/httpx"
)

const StoreHeader = "X-AXV-Apps-Store"
const GrantsHeader = "X-AXV-App-Grants"
const ExpectedGenerationHeader = "X-AXV-Expected-Generation"

func (m *Manager) Register(mux *http.ServeMux) {
	mux.Handle("GET /api/apps", m.guard(false, m.catalog))
	mux.Handle("GET /api/apps/events", m.guard(false, m.events))
	mux.Handle("POST /api/apps/inspect", m.guard(true, m.inspect))
	mux.Handle("POST /api/apps/install", m.guard(true, m.install))
	mux.Handle("POST /api/apps/services", m.guard(true, m.upsertService))
	mux.Handle("PUT /api/apps/{id}", m.guard(true, m.update))
	mux.Handle("DELETE /api/apps/{id}", m.guard(true, m.uninstall))
	mux.Handle("POST /api/apps/{id}/launch", m.guard(false, m.launch))
	mux.Handle("GET /api/apps/{id}/data", m.guard(false, m.exportData))
	mux.Handle("DELETE /api/apps/{id}/data", m.guard(true, m.purgeData))
	mux.Handle("GET /api/apps/{id}/icon/{storeId}/{digest}", m.guard(false, m.icon))
	mux.Handle("POST /api/apps/{id}/sessions", m.guard(false, m.create))
	mux.Handle("POST /api/apps/{id}/sessions/{session}/renew", m.guard(false, m.renew))
	mux.Handle("POST /api/apps/{id}/sessions/{session}/rpc", m.guard(false, m.call))
	mux.Handle("DELETE /api/apps/{id}/sessions/{session}", m.guard(false, m.destroy))

	// Dedicated non-/api mount for sandboxed bundle assets so opaque-origin
	// iframes can load ESM modules, CSS, WASM, and /_axv/sdk.js without weakening /api/*.
	mux.HandleFunc("GET /app-bundle/{token}/{path...}", m.bundleAsset)
	mux.HandleFunc("HEAD /app-bundle/{token}/{path...}", m.bundleAsset)
}

func (m *Manager) guard(localOnly bool, next http.HandlerFunc) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Content-Type", "application/json")
		requireOrigin := r.Method != http.MethodGet && r.Method != http.MethodHead
		allowed := httpaccess.AllowRequest(r, requireOrigin)
		if localOnly {
			allowed = httpaccess.LocalRequest(r, requireOrigin)
		}
		if r.Header.Get("Sec-Fetch-Site") == "cross-site" {
			allowed = false
		}
		if !allowed {
			writeError(w, failure("app_forbidden", "Open this application operation from the authorized AXV desktop."))
			return
		}
		if r.URL.Path != "/api/apps" && r.URL.Path != "/api/apps/events" {
			expected := r.PathValue("storeId")
			if expected == "" {
				values := r.Header.Values(StoreHeader)
				if len(values) != 1 || values[0] == "" {
					writeError(w, failure("invalid_app_request", "Provide the application store identity captured by this operation."))
					return
				}
				expected = values[0]
			}
			if expected != m.store.ID() {
				writeError(w, storeChanged())
				return
			}
		}
		next(w, r)
	})
}

func writeError(w http.ResponseWriter, err error) {
	status, code, message := http.StatusInternalServerError, "app_unavailable", "The application operation could not complete. Try again."
	var e *Error
	if errors.As(err, &e) {
		code, message = e.Code, e.Message
		switch code {
		case "app_forbidden", "app_capability_denied", "app_http_forbidden":
			status = http.StatusForbidden
		case "app_not_found":
			status = http.StatusNotFound
		case "app_conflict", "revision_conflict", "app_session_expired", "app_store_changed":
			status = http.StatusConflict
		case "app_session_limit":
			status = http.StatusTooManyRequests
		case "storage_quota_exceeded":
			status = http.StatusRequestEntityTooLarge
		case "app_http_failed", "app_service_unavailable":
			status = http.StatusBadGateway
		default:
			status = http.StatusBadRequest
		}
	}
	httpx.WriteError(w, status, code, message)
}

func readJSON(w http.ResponseWriter, r *http.Request, limit int64, into any) error {
	if media := strings.Split(r.Header.Get("Content-Type"), ";")[0]; strings.TrimSpace(media) != "application/json" {
		return failure("invalid_app_request", "Send an application/json request.")
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	if err != nil {
		return failure("invalid_app_request", "The application request exceeds its size limit.")
	}
	if err = decodeJSON(data, into); err != nil {
		return failure("invalid_app_request", "Provide only documented JSON fields and one complete value.")
	}
	return nil
}

func readZipUpload(w http.ResponseWriter, r *http.Request) (zipBytes []byte, grants *Capabilities, expectedGen *int64, err error) {
	media := strings.TrimSpace(strings.Split(r.Header.Get("Content-Type"), ";")[0])
	switch media {
	case "application/zip", "application/octet-stream":
		zipBytes, err = io.ReadAll(http.MaxBytesReader(w, r.Body, MaxBundleZipBytes+1))
		if err != nil || len(zipBytes) > MaxBundleZipBytes {
			return nil, nil, nil, failure("invalid_app_bundle", "Provide a zip bundle of at most 16 MiB.")
		}
		if rawGrants := strings.TrimSpace(r.Header.Get(GrantsHeader)); rawGrants != "" {
			var g Capabilities
			if err := decodeJSON([]byte(rawGrants), &g); err != nil {
				return nil, nil, nil, failure("invalid_app_grants", "Invalid application grants header.")
			}
			grants = &g
		}
		if rawGen := strings.TrimSpace(r.Header.Get(ExpectedGenerationHeader)); rawGen != "" {
			n, parseErr := strconv.ParseInt(rawGen, 10, 64)
			if parseErr != nil || n < 0 {
				return nil, nil, nil, failure("invalid_app_request", "Provide a valid expectedGeneration.")
			}
			expectedGen = &n
		}
		return zipBytes, grants, expectedGen, nil

	case "multipart/form-data":
		r.Body = http.MaxBytesReader(w, r.Body, MaxBundleZipBytes+65536)
		if err := r.ParseMultipartForm(4 << 20); err != nil {
			return nil, nil, nil, failure("invalid_app_bundle", "Provide a multipart bundle upload of at most 16 MiB.")
		}
		defer func() {
			if r.MultipartForm != nil {
				_ = r.MultipartForm.RemoveAll()
			}
		}()
		file, _, err := r.FormFile("bundle")
		if err != nil {
			return nil, nil, nil, failure("invalid_app_bundle", "Provide a bundle zip file field.")
		}
		defer file.Close()
		zipBytes, err = io.ReadAll(io.LimitReader(file, MaxBundleZipBytes+1))
		if err != nil || len(zipBytes) > MaxBundleZipBytes {
			return nil, nil, nil, failure("invalid_app_bundle", "Provide a zip bundle of at most 16 MiB.")
		}
		if rawGrants := strings.TrimSpace(r.FormValue("grants")); rawGrants != "" {
			var g Capabilities
			if err := decodeJSON([]byte(rawGrants), &g); err != nil {
				return nil, nil, nil, failure("invalid_app_grants", "Invalid application grants JSON.")
			}
			grants = &g
		}
		if rawGen := strings.TrimSpace(r.FormValue("expectedGeneration")); rawGen != "" {
			n, parseErr := strconv.ParseInt(rawGen, 10, 64)
			if parseErr != nil || n < 0 {
				return nil, nil, nil, failure("invalid_app_request", "Provide a valid expectedGeneration.")
			}
			expectedGen = &n
		}
		return zipBytes, grants, expectedGen, nil

	default:
		return nil, nil, nil, failure("invalid_app_request", "Send application/zip or multipart/form-data.")
	}
}

func (m *Manager) catalog(w http.ResponseWriter, r *http.Request) {
	list, err := m.store.List(r.Context())
	if err != nil {
		writeError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"storeId": m.store.ID(), "apps": list})
}

func (m *Manager) inspect(w http.ResponseWriter, r *http.Request) {
	zipBytes, _, _, err := readZipUpload(w, r)
	if err != nil {
		writeError(w, err)
		return
	}
	bundle, err := ParseZipBundle(zipBytes)
	if err != nil {
		writeError(w, err)
		return
	}
	resp := map[string]any{
		"summary": BundleSummary{
			Manifest:   bundle.Manifest,
			Digest:     bundle.Digest,
			FileCount:  len(bundle.Files),
			TotalBytes: bundle.TotalBytes,
		},
	}
	if existing, err := m.store.Get(r.Context(), bundle.Manifest.ID); err == nil {
		resp["existing"] = existing
	}
	httpx.WriteJSON(w, http.StatusOK, resp)
}

func (m *Manager) install(w http.ResponseWriter, r *http.Request) {
	zipBytes, grants, expectedGen, err := readZipUpload(w, r)
	if err != nil {
		writeError(w, err)
		return
	}
	bundle, err := ParseZipBundle(zipBytes)
	if err != nil {
		writeError(w, err)
		return
	}
	app, created, err := m.store.InstallBundle(r.Context(), bundle, grants, expectedGen)
	if err != nil {
		writeError(w, err)
		return
	}
	m.revokeBefore(app.ID, app.Generation)
	devReload := strings.TrimSpace(r.Header.Get(DevReloadHeader)) == "1"
	m.publish(CatalogEvent{
		AppID:      app.ID,
		Generation: app.Generation,
		Action:     "install",
		AutoReload: devReload,
	})
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	httpx.WriteJSON(w, status, map[string]Record{"app": app})
}

func (m *Manager) upsertService(w http.ResponseWriter, r *http.Request) {
	var input UpsertServiceInput
	if err := readJSON(w, r, 32*1024, &input); err != nil {
		writeError(w, err)
		return
	}
	app, created, err := m.store.UpsertService(r.Context(), input)
	if err != nil {
		writeError(w, err)
		return
	}
	m.revokeBefore(app.ID, app.Generation)
	m.publish(CatalogEvent{AppID: app.ID, Generation: app.Generation, Action: "service"})
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	httpx.WriteJSON(w, status, map[string]Record{"app": app})
}

func (m *Manager) launch(w http.ResponseWriter, r *http.Request) {
	isLocal := httpaccess.LocalRequest(r, true)
	desktopOrigin := r.Header.Get("Origin")
	if desktopOrigin == "" {
		scheme := "http"
		if r.TLS != nil {
			scheme = "https"
		}
		desktopOrigin = scheme + "://" + r.Host
	}
	res, err := m.launchService(r.Context(), r.PathValue("id"), isLocal, desktopOrigin)
	if err != nil {
		writeError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, res)
}

func (m *Manager) update(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Enabled            *bool         `json:"enabled,omitempty"`
		Grants             *Capabilities `json:"grants,omitempty"`
		ExpectedGeneration *int64        `json:"expectedGeneration"`
	}
	if err := readJSON(w, r, 16*1024, &input); err != nil {
		writeError(w, err)
		return
	}
	if input.ExpectedGeneration == nil || (input.Enabled == nil && input.Grants == nil) {
		writeError(w, failure("invalid_app_request", "Provide expectedGeneration and enabled or grants."))
		return
	}
	app, err := m.store.UpdateApp(r.Context(), r.PathValue("id"), *input.ExpectedGeneration, input.Enabled, input.Grants)
	if err != nil {
		writeError(w, err)
		return
	}
	m.revokeBefore(app.ID, app.Generation)
	m.publish(CatalogEvent{AppID: app.ID, Generation: app.Generation, Action: "update"})
	httpx.WriteJSON(w, http.StatusOK, map[string]Record{"app": app})
}

func queryGeneration(r *http.Request) (int64, error) {
	values := r.URL.Query()
	if len(values) != 1 || len(values["generation"]) != 1 {
		return 0, failure("invalid_app_request", "Provide exactly one generation query parameter.")
	}
	n, err := strconv.ParseInt(values.Get("generation"), 10, 64)
	if err != nil || n < 1 {
		return 0, failure("invalid_app_request", "Provide a valid generation.")
	}
	return n, nil
}

func (m *Manager) uninstall(w http.ResponseWriter, r *http.Request) {
	generation, err := queryGeneration(r)
	if err != nil {
		writeError(w, err)
		return
	}
	app, err := m.store.Uninstall(r.Context(), r.PathValue("id"), generation)
	if err != nil {
		writeError(w, err)
		return
	}
	m.revokeBefore(app.ID, app.Generation)
	m.publish(CatalogEvent{AppID: app.ID, Generation: app.Generation, Action: "uninstall"})
	httpx.WriteJSON(w, http.StatusOK, map[string]Record{"app": app})
}

func (m *Manager) exportData(w http.ResponseWriter, r *http.Request) {
	payload, err := m.store.ExportData(r.Context(), r.PathValue("id"))
	if err != nil {
		writeError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, payload)
}

func (m *Manager) purgeData(w http.ResponseWriter, r *http.Request) {
	generation, err := queryGeneration(r)
	if err != nil {
		writeError(w, err)
		return
	}
	app, err := m.store.PurgeData(r.Context(), r.PathValue("id"), generation)
	if err != nil {
		writeError(w, err)
		return
	}
	m.publish(CatalogEvent{AppID: app.ID, Generation: app.Generation, Action: "purge"})
	httpx.WriteJSON(w, http.StatusOK, map[string]Record{"app": app})
}

func (m *Manager) icon(w http.ResponseWriter, r *http.Request) {
	data, contentType, err := m.store.ReadIcon(r.Context(), r.PathValue("id"), r.PathValue("digest"))
	if err != nil {
		writeError(w, err)
		return
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Content-Security-Policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'")
	w.Header().Set("Cache-Control", "private, max-age=3600")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}

func (m *Manager) create(w http.ResponseWriter, r *http.Request) {
	var input SessionInput
	if err := readJSON(w, r, 4096, &input); err != nil {
		writeError(w, err)
		return
	}
	resp, err := m.createSession(r.Context(), r.PathValue("id"), input)
	if err != nil {
		writeError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, resp)
}

func (m *Manager) renew(w http.ResponseWriter, r *http.Request) {
	expires, err := m.renewSession(r.Context(), r.PathValue("id"), r.PathValue("session"))
	if err != nil {
		writeError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":        true,
		"expiresAt": expires.UTC().Format(time.RFC3339),
	})
}

func (m *Manager) call(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Method string          `json:"method"`
		Params json.RawMessage `json:"params,omitempty"`
	}
	// Max base64 blob (~5.5 MiB) + overhead.
	if err := readJSON(w, r, 8<<20, &input); err != nil {
		writeError(w, err)
		return
	}
	if strings.TrimSpace(input.Method) == "" {
		writeError(w, failure("invalid_app_rpc", "Provide an RPC method name."))
		return
	}
	result, err := m.rpc(r.Context(), r.PathValue("id"), r.PathValue("session"), input.Method, input.Params)
	if err != nil {
		writeError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, result)
}

func (m *Manager) destroy(w http.ResponseWriter, r *http.Request) {
	if err := m.release(r.PathValue("id"), r.PathValue("session")); err != nil {
		writeError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func bundleContentPolicy(origin, token string) string {
	base := fmt.Sprintf("%s/app-bundle/%s/", origin, token)
	return fmt.Sprintf(
		"sandbox allow-scripts allow-forms; default-src 'none'; script-src %s 'wasm-unsafe-eval'; style-src %s 'unsafe-inline'; img-src %s data: blob:; font-src %s data:; media-src %s data: blob:; connect-src %s; worker-src %s blob:; frame-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'self'",
		base, base, base, base, base, base, base,
	)
}

func (m *Manager) bundleAsset(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	origin, ok := httpaccess.AllowOpaqueAssetRequest(r)
	if !ok {
		writeError(w, failure("app_forbidden", "Open this application from the authorized AXV desktop."))
		return
	}
	token := r.PathValue("token")
	if len(token) != 64 {
		writeError(w, failure("app_not_found", "Application session asset was not found."))
		return
	}
	sess, ok := m.lookupBundleSession(token)
	if !ok {
		writeError(w, expired())
		return
	}
	rawPath := strings.TrimPrefix(r.PathValue("path"), "/")
	if rawPath == "" {
		rawPath = sess.entry
	}

	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Cross-Origin-Resource-Policy", "cross-origin")

	if rawPath == "_axv/sdk.js" {
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		if r.Method != http.MethodHead {
			_, _ = w.Write(embeddedSDK)
		}
		return
	}

	data, contentType, err := m.store.ReadBundleAsset(r.Context(), sess.app, sess.digest, sess.generation, rawPath)
	if err != nil {
		writeError(w, err)
		return
	}
	w.Header().Set("Content-Type", contentType)
	if strings.HasPrefix(contentType, "text/html") || strings.EqualFold(path.Ext(rawPath), ".html") {
		w.Header().Set("Content-Security-Policy", bundleContentPolicy(origin, token))
		w.Header().Set("X-Frame-Options", "SAMEORIGIN")
	}
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, _ = w.Write(data)
	}
}
