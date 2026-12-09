package server

import (
	"net/http"

	"github.com/cofy-x/axv/apps/server/internal/doctor"
	"github.com/cofy-x/axv/apps/server/internal/platform/httpaccess"
	"github.com/cofy-x/axv/apps/server/internal/platform/httpx"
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
