package publish

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"github.com/cofy-x/axv/apps/server/internal/compute"
	computeclient "github.com/cofy-x/axv/apps/server/internal/compute/client"
	"github.com/cofy-x/axv/apps/server/internal/compute/gateway"
)

func gatewayCapture(g *gateway.Gateway) func(context.Context, compute.ProjectBinding) (CapturedRoute, error) {
	return func(ctx context.Context, binding compute.ProjectBinding) (CapturedRoute, error) {
		if g == nil {
			return CapturedRoute{}, errors.New("the VM gateway is unavailable")
		}
		captured, err := g.CaptureProject(ctx, binding)
		return CapturedRoute{Socket: captured.Socket, ConfigFingerprint: captured.ConfigFingerprint}, err
	}
}

// resolveCaptured never consults the current gateway. The exact private socket
// and host fingerprint were committed with the original publication request.
func resolveCaptured(ctx context.Context, route CapturedRoute, binding compute.ProjectBinding, port int) (Target, error) {
	return computeclient.ConnectPreview(ctx, route.Socket, route.ConfigFingerprint, binding, port, computeclient.PreviewPolicy{
		PrivateHeaderPrefix: "Cf-Access-",
		ModifyResponse:      applicationResponse,
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) {
			controlError(w, http.StatusServiceUnavailable, "publication_unavailable", "The original published guest service is unavailable.")
		},
	})
}

func applicationResponse(response *http.Response) error {
	cookies := response.Cookies()
	response.Header.Del("Set-Cookie")
	for _, cookie := range cookies {
		if strings.HasPrefix(strings.ToLower(cookie.Name), "axv_") || strings.HasPrefix(strings.ToLower(cookie.Name), "__host-axv-") || accessCookie(cookie.Name) {
			continue
		}
		cookie.Domain = ""
		response.Header.Add("Set-Cookie", cookie.String())
	}
	response.Header.Del("Clear-Site-Data")
	securityHeaders(response.Header)
	return nil
}

func accessCookie(name string) bool {
	switch strings.ToLower(name) {
	case "cf_authorization", "cf_binding", "cf_session", "cf_appsession", "cf_device":
		return true
	}
	return false
}
