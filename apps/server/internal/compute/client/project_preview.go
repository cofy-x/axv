package client

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httputil"
	"strconv"
	"strings"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/compute"
	"github.com/cofy-x/axv/apps/server/internal/guest/protocol"
	"github.com/cofy-x/axv/apps/server/internal/platform/httpaccess"
)

// PreviewTarget forwards application traffic through the original compute host.
// The owner validates before serving and closes the target when it withdraws the route.
type PreviewTarget struct {
	Handler  http.Handler
	Validate func(context.Context) error
	Close    func()
}

// PreviewPolicy defines the browser-facing behavior owned by the local preview
// or publication. The compute client owns the private host protocol.
type PreviewPolicy struct {
	PrivateHeaderPrefix string
	ModifyResponse      func(*http.Response) error
	ErrorHandler        func(http.ResponseWriter, *http.Request, error)
}

// ConnectPreview captures the socket, host identity, guest binding and port once.
func ConnectPreview(ctx context.Context, socket, fingerprint string, binding compute.ProjectBinding, port int, policy PreviewPolicy) (PreviewTarget, error) {
	client, err := Connect(ctx, socket, Binding{HostID: binding.HostID, ConfigFingerprint: fingerprint})
	if err != nil {
		return PreviewTarget{}, err
	}
	transport := &http.Transport{
		DialContext:           func(ctx context.Context, _, _ string) (net.Conn, error) { return client.Dial(ctx) },
		ResponseHeaderTimeout: 15 * time.Second,
	}
	encoded, _ := json.Marshal(binding)
	bindingHeader := base64.RawURLEncoding.EncodeToString(encoded)
	privatePrefix := strings.ToLower(policy.PrivateHeaderPrefix)
	proxy := &httputil.ReverseProxy{
		Transport: transport,
		Rewrite: func(p *httputil.ProxyRequest) {
			p.Out.URL.Scheme, p.Out.URL.Host, p.Out.Host = "http", "host", "host"
			p.Out.URL.Path, p.Out.URL.RawPath = "/v1/project-preview", ""
			for key := range p.Out.Header {
				name := strings.ToLower(key)
				if strings.HasPrefix(name, "x-axv-") || (privatePrefix != "" && strings.HasPrefix(name, privatePrefix)) {
					delete(p.Out.Header, key)
				}
			}
			p.Out.Header.Del("Authorization")
			if value := p.In.Header.Get("Authorization"); value != "" {
				p.Out.Header.Set(protocol.PreviewAuthorizationHeader, value)
			}
			p.Out.Header.Set(httpaccess.HostIDHeader, binding.HostID)
			p.Out.Header.Set(protocol.PreviewBindingHeader, bindingHeader)
			p.Out.Header.Set(protocol.PreviewPortHeader, strconv.Itoa(port))
			p.Out.Header.Set(protocol.PreviewPathHeader, p.In.URL.EscapedPath())
		},
		ModifyResponse: policy.ModifyResponse,
		ErrorHandler:   policy.ErrorHandler,
	}
	return PreviewTarget{
		Handler: proxy,
		Validate: func(ctx context.Context) error {
			current, err := client.ProjectBinding(ctx, binding.ProjectID)
			if err == nil && current.Binding != binding {
				return compute.Problem("binding_changed", "The original project environment changed.")
			}
			return err
		},
		Close: func() { transport.CloseIdleConnections(); client.Close() },
	}, nil
}
