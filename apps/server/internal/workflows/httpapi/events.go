package httpapi

import (
	"encoding/json/v2"
	"fmt"
	"net/http"
	"slices"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/platform/httpx"
	"github.com/cofy-x/axv/apps/server/internal/workflows"
)

func isTerminalStatus(status string) bool {
	return slices.Contains([]string{"completed", "cancelled", "failed", "stopped"}, status)
}

func serveRunEvents(s *workflows.Service) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		flusher, ok := w.(http.Flusher)
		if !ok {
			httpx.WriteError(w, http.StatusServiceUnavailable, "workflow_unavailable", "Streaming updates are unavailable.")
			return
		}
		ch, unsub, err := s.SubscribeRun(id)
		if err != nil {
			reply(w, nil, err)
			return
		}
		defer unsub()

		rc := http.NewResponseController(w)
		_ = rc.SetWriteDeadline(time.Time{})

		w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Accel-Buffering", "no")
		w.WriteHeader(http.StatusOK)

		lastFrame := ""
		sendSummary := func() bool {
			summary, err := s.Summary(id)
			if err != nil {
				return false
			}
			data, err := json.Marshal(summary)
			if err != nil {
				return true
			}
			frame := string(data)
			if frame != lastFrame {
				lastFrame = frame
				_, _ = fmt.Fprintf(w, "event: summary\ndata: %s\n\n", frame)
				flusher.Flush()
			}
			return !isTerminalStatus(summary.Status)
		}

		if !sendSummary() {
			return
		}

		ticker := time.NewTicker(25 * time.Second)
		defer ticker.Stop()

		for {
			select {
			case <-r.Context().Done():
				return
			case <-s.Done():
				return
			case _, open := <-ch:
				if !open || !sendSummary() {
					return
				}
			case <-ticker.C:
				_, _ = fmt.Fprint(w, ": keepalive\n\n")
				flusher.Flush()
			}
		}
	}
}
