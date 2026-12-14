// Package httpapi adapts local host-directory selection to HTTP clients.
package httpapi

import (
	"errors"
	"log"
	"net/http"
	"net/url"

	"github.com/cofy-x/axv/apps/server/internal/hostdir"
	"github.com/cofy-x/axv/apps/server/internal/platform/httpaccess"
	"github.com/cofy-x/axv/apps/server/internal/platform/httpx"
)

// Register adds the local host-directory endpoint independently of any agent.
func Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/host/directories", directories)
}

func directories(w http.ResponseWriter, r *http.Request) {
	if !httpaccess.AllowRequest(r, false) {
		httpx.WriteError(w, http.StatusForbidden, "host_forbidden", "Host directories require a same-origin connection from this computer.")
		return
	}
	query, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil || len(query) > 1 || (len(query) == 1 && len(query["path"]) != 1) {
		httpx.WriteError(w, http.StatusBadRequest, "invalid_directory", "Use one optional path parameter.")
		return
	}
	result, err := hostdir.List(query.Get("path"))
	respond(w, result, err)
}

func respond(w http.ResponseWriter, value any, err error) {
	if err != nil {
		var directoryError *hostdir.Error
		if errors.As(err, &directoryError) {
			status := http.StatusBadRequest
			switch directoryError.Kind {
			case hostdir.Unreadable:
				status = http.StatusForbidden
			case hostdir.HomeUnavailable:
				status = http.StatusServiceUnavailable
			}
			httpx.WriteError(w, status, directoryError.Code, directoryError.Message)
			return
		}
		log.Printf("Host directory operation failed: %v", err)
		httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "The host directory operation could not be completed. Try again.")
		return
	}
	httpx.WriteJSON(w, http.StatusOK, value)
}
