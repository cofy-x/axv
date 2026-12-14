package server

import (
	"net/http"

	"github.com/cofy-x/axv/apps/server/internal/cloudflare/desktop"
	cfhttpapi "github.com/cofy-x/axv/apps/server/internal/cloudflare/httpapi"
	"github.com/cofy-x/axv/apps/server/internal/platform/httpaccess"
	"github.com/cofy-x/axv/apps/server/internal/platform/httpx"
	tailnethttp "github.com/cofy-x/axv/apps/server/internal/tailnet/httpapi"
)

type remoteConnectionStatus = tailnethttp.ConnectionStatus

func remoteConnection(status remoteSnapshot) remoteConnectionStatus {
	return tailnethttp.Connection(status)
}

func connectionHandler(remoteStatus func() remoteSnapshot, cloudflareStatus func() desktop.Snapshot) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !httpaccess.AllowRequest(r, false) {
			httpx.WriteError(w, http.StatusForbidden, "forbidden", "Connection status requires local or authorized remote access.")
			return
		}
		httpx.WriteJSON(w, http.StatusOK, struct {
			Local      bool                         `json:"local"`
			Remote     tailnethttp.ConnectionStatus `json:"remote"`
			Cloudflare cfhttpapi.ConnectionStatus   `json:"cloudflare"`
		}{Local: httpaccess.LocalRequest(r, false), Remote: tailnethttp.Connection(remoteStatus()), Cloudflare: cfhttpapi.Connection(cloudflareStatus())})
	})
}
