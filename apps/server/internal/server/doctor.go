package server

import (
	"net/http"
	"path/filepath"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/doctor"
	"github.com/cofy-x/axv/apps/server/internal/platform/filelock"
	"github.com/cofy-x/axv/apps/server/internal/platform/httpaccess"
	"github.com/cofy-x/axv/apps/server/internal/platform/httpx"
	"github.com/cofy-x/axv/apps/server/internal/profile"
)

func doctorHandler(instanceID, home, version string) http.Handler {
	if version == "" {
		version = "dev"
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !httpaccess.LocalRequest(r, false) {
			httpx.WriteError(w, http.StatusForbidden, "doctor_local_only", "Inspect host diagnostics on the computer running AXV.")
			return
		}
		report := doctor.Run(r.Context(), home, version)
		httpx.WriteJSON(w, http.StatusOK, struct {
			InstanceID string `json:"instanceId,omitempty"`
			doctor.Report
		}{InstanceID: instanceID, Report: report})
	})
}

func gcHandler(instanceID, home string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !httpaccess.LocalRequest(r, true) {
			httpx.WriteError(w, http.StatusForbidden, "gc_local_only", "Clean up runtime artifacts on the computer running AXV.")
			return
		}
		dryRun := r.URL.Query().Get("dryRun") == "true" || r.URL.Query().Get("dryRun") == "1"
		if !dryRun {
			lock, err := filelock.TryLock(filepath.Join(home, "command.lock"))
			if err != nil {
				httpx.WriteError(w, http.StatusConflict, "gc_busy", "Another AXV maintenance operation is in progress.")
				return
			}
			defer lock.Close()
		}
		report, err := profile.GC(r.Context(), home, dryRun, time.Now())
		if err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, "gc_failed", err.Error())
			return
		}
		httpx.WriteJSON(w, http.StatusOK, struct {
			InstanceID string `json:"instanceId,omitempty"`
			profile.GCReport
		}{InstanceID: instanceID, GCReport: report})
	})
}
