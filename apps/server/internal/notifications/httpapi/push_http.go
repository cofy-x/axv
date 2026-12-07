package httpapi

import (
	"mime"
	"net/http"

	"github.com/cofy-x/axv/apps/server/internal/notifications"
	"github.com/cofy-x/axv/apps/server/internal/platform/httpaccess"
	"github.com/cofy-x/axv/apps/server/internal/platform/httpx"
)

// Push subscriptions belong to the authenticated browser origin. Pocket Alert
// account configuration retains its separate machine-local authorization.
func (h *Handler) servePush(w http.ResponseWriter, r *http.Request, path string) {
	if r.Method == http.MethodGet && path == "" {
		if r.URL.RawQuery != "" || r.URL.ForceQuery {
			failure(w, notifications.ErrInput)
			return
		}
		httpx.WriteJSON(w, http.StatusOK, h.manager.PushSnapshot())
		return
	}
	if r.Method != http.MethodPost {
		failure(w, notifications.ErrMissing)
		return
	}
	if !httpaccess.AllowRequest(r, true) || path == "/rotate" && !httpaccess.LocalRequest(r, true) {
		httpx.WriteError(w, http.StatusForbidden, "forbidden", "Owner access and the exact AXV origin are required. Key rotation is machine-local.")
		return
	}
	media, _, mediaErr := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if r.URL.RawQuery != "" || r.URL.ForceQuery || mediaErr != nil || media != "application/json" {
		failure(w, notifications.ErrInput)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	// AllowRequest has checked the sole Origin against local authority or the
	// trusted remote transport grant. Forwarded headers never select this value.
	origin := r.Header.Get("Origin")
	var snapshot notifications.PushSnapshot
	var err error
	switch path {
	case "/prepare", "/rotate":
		var input notifications.PushPrepare
		if err = notifications.DecodeStrict(r.Body, &input); err == nil {
			if path == "/prepare" {
				snapshot, err = h.manager.PreparePush(input)
			} else {
				snapshot, err = h.manager.RotatePush(input)
			}
		}
	case "/subscribe":
		var input notifications.PushSubscribe
		if err = notifications.DecodeStrict(r.Body, &input); err == nil {
			snapshot, err = h.manager.SubscribePush(input, origin)
		}
	case "/test", "/disable", "/unsubscribe":
		var input notifications.PushSubscriptionIdentity
		if err = notifications.DecodeStrict(r.Body, &input); err == nil {
			switch path {
			case "/test":
				snapshot, err = h.manager.TestPush(input, origin)
			case "/disable":
				snapshot, err = h.manager.DisablePush(input, origin)
			case "/unsubscribe":
				snapshot, err = h.manager.UnsubscribePush(input, origin)
			}
		}
	default:
		err = notifications.ErrMissing
	}
	if err != nil {
		failure(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, snapshot)
}
