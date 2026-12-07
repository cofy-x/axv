package server

import (
	"net/http"

	"github.com/cofy-x/axv/apps/server/internal/platform/httpaccess"
	"github.com/cofy-x/axv/apps/server/internal/platform/httpx"
)

// localDesktopHandler wraps only the ordinary desktop listener. Explicit remote
// transports authenticate independently before reaching the shared handler.
func localDesktopHandler(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !httpaccess.LocalPeerHost(r) {
			httpx.WriteError(w, http.StatusForbidden, "local_only", "Use the local AXV address or a configured authenticated remote entrypoint.")
			return
		}
		next.ServeHTTP(w, r)
	})
}
