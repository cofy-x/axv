package preview

import (
	"context"
	"net/http"
	"strings"

	"github.com/cofy-x/axv/apps/server/internal/compute"
	computeclient "github.com/cofy-x/axv/apps/server/internal/compute/client"
	"github.com/cofy-x/axv/apps/server/internal/compute/gateway"
)

func GatewayResolver(g *gateway.Gateway) Resolver {
	return func(ctx context.Context, binding compute.ProjectBinding, port int) (Target, error) {
		captured, err := g.CaptureProject(ctx, binding)
		if err != nil {
			return Target{}, err
		}
		return computeclient.ConnectPreview(ctx, captured.Socket, captured.ConfigFingerprint, binding, port, computeclient.PreviewPolicy{
			ModifyResponse: applicationResponse,
			ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) {
				http.Error(w, "The original VM preview is unavailable.", http.StatusServiceUnavailable)
			},
		})
	}
}

func applicationResponse(response *http.Response) error {
	cookies := response.Cookies()
	response.Header.Del("Set-Cookie")
	for _, cookie := range cookies {
		if strings.HasPrefix(cookie.Name, "axv_preview_") {
			continue
		}
		cookie.Domain = ""
		response.Header.Add("Set-Cookie", cookie.String())
	}
	response.Header.Del("Clear-Site-Data")
	return nil
}
