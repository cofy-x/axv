package apps

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/base64"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	maxProxyReqBytes  = 2 << 20
	maxProxyRespBytes = 4 << 20
	proxyTimeout      = 15 * time.Second
	maxProxyRedirects = 3
)

type HTTPFetchRequest struct {
	URL        string            `json:"url"`
	Method     string            `json:"method,omitempty"`
	Headers    map[string]string `json:"headers,omitempty"`
	Body       string            `json:"body,omitempty"`
	BodyBase64 string            `json:"bodyBase64,omitempty"`
}

type HTTPFetchResponse struct {
	Status     int               `json:"status"`
	StatusText string            `json:"statusText"`
	URL        string            `json:"url"`
	Headers    map[string]string `json:"headers"`
	Body       string            `json:"body,omitempty"`
	BodyBase64 string            `json:"bodyBase64,omitempty"`
	IsBinary   bool              `json:"isBinary,omitempty"`
}

var allowedProxyMethods = map[string]bool{
	http.MethodGet:    true,
	http.MethodHead:   true,
	http.MethodPost:   true,
	http.MethodPut:    true,
	http.MethodPatch:  true,
	http.MethodDelete: true,
}

func matchesAllowedDomains(hostname string, domains []string) bool {
	host := strings.ToLower(strings.TrimSuffix(hostname, "."))
	if host == "" {
		return false
	}
	for _, pattern := range domains {
		p := strings.ToLower(pattern)
		if strings.HasPrefix(p, "*.") {
			suffix := p[1:] // ".example.com"
			if strings.HasSuffix(host, suffix) && len(host) > len(suffix) {
				return true
			}
		} else if host == p {
			return true
		}
	}
	return false
}

var cgnatPrefix = netip.MustParsePrefix("100.64.0.0/10")

func isSafePublicIP(ip net.IP) bool {
	addr, ok := netip.AddrFromSlice(ip)
	if !ok {
		return false
	}
	addr = addr.Unmap()
	if !addr.IsValid() || addr.IsLoopback() || addr.IsPrivate() || addr.IsLinkLocalUnicast() ||
		addr.IsLinkLocalMulticast() || addr.IsMulticast() || addr.IsUnspecified() ||
		cgnatPrefix.Contains(addr) {
		return false
	}
	return addr.IsGlobalUnicast()
}

func newSafeHTTPTransport() *http.Transport {
	dialer := &net.Dialer{
		Timeout:   8 * time.Second,
		KeepAlive: 15 * time.Second,
	}
	return &http.Transport{
		TLSClientConfig: &tls.Config{MinVersion: tls.VersionTLS12},
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			host, port, err := net.SplitHostPort(addr)
			if err != nil {
				return nil, err
			}
			ips, err := net.DefaultResolver.LookupIPAddr(ctx, host)
			if err != nil || len(ips) == 0 {
				return nil, fmt.Errorf("resolve host failed")
			}
			for _, ipAddr := range ips {
				if !isSafePublicIP(ipAddr.IP) {
					return nil, failure("app_http_forbidden", "Blocked network request to a private or non-public address.")
				}
			}
			var lastErr error
			for _, ipAddr := range ips {
				conn, dialErr := dialer.DialContext(ctx, network, net.JoinHostPort(ipAddr.IP.String(), port))
				if dialErr == nil {
					return conn, nil
				}
				lastErr = dialErr
			}
			return nil, lastErr
		},
		MaxIdleConns:          16,
		IdleConnTimeout:       30 * time.Second,
		ResponseHeaderTimeout: 12 * time.Second,
	}
}

func (m *Manager) executeHTTPFetch(ctx context.Context, allowedDomains []string, req HTTPFetchRequest) (HTTPFetchResponse, error) {
	if len(allowedDomains) == 0 {
		return HTTPFetchResponse{}, failure("app_capability_denied", "This application does not have HTTP permission.")
	}
	method := strings.ToUpper(strings.TrimSpace(req.Method))
	if method == "" {
		method = http.MethodGet
	}
	if !allowedProxyMethods[method] {
		return HTTPFetchResponse{}, failure("invalid_app_rpc", "Unsupported HTTP method.")
	}
	parsed, err := validateProxyURL(req.URL, allowedDomains, m.httpTransport != nil)
	if err != nil {
		return HTTPFetchResponse{}, err
	}
	var bodyBytes []byte
	if req.BodyBase64 != "" {
		if req.Body != "" {
			return HTTPFetchResponse{}, failure("invalid_app_rpc", "Provide either body or bodyBase64, not both.")
		}
		bodyBytes, err = base64.StdEncoding.DecodeString(req.BodyBase64)
		if err != nil {
			return HTTPFetchResponse{}, failure("invalid_app_rpc", "Invalid base64 request body.")
		}
	} else if req.Body != "" {
		bodyBytes = []byte(req.Body)
	}
	if len(bodyBytes) > maxProxyReqBytes {
		return HTTPFetchResponse{}, failure("invalid_app_rpc", "HTTP request body exceeds 2 MiB.")
	}

	reqCtx, cancel := context.WithTimeout(ctx, proxyTimeout)
	defer cancel()

	var bodyReader io.Reader
	if len(bodyBytes) > 0 {
		bodyReader = bytes.NewReader(bodyBytes)
	}
	targetURL := &url.URL{
		Scheme:   parsed.Scheme,
		Host:     parsed.Host,
		Path:     parsed.Path,
		RawPath:  parsed.RawPath,
		RawQuery: parsed.RawQuery,
	}
	httpReq, err := http.NewRequestWithContext(reqCtx, method, targetURL.String(), bodyReader)
	if err != nil {
		return HTTPFetchResponse{}, failure("invalid_app_rpc", "Invalid HTTP request URL.")
	}
	for k, v := range req.Headers {
		lower := strings.ToLower(strings.TrimSpace(k))
		if lower == "" || lower == "host" || lower == "cookie" || lower == "content-length" || strings.HasPrefix(lower, "proxy-") || strings.HasPrefix(lower, "sec-") {
			continue
		}
		httpReq.Header.Set(k, v)
	}

	transport := m.httpTransport
	if transport == nil {
		transport = m.safeTransport
	}
	client := &http.Client{
		Transport: transport,
		Timeout:   proxyTimeout,
		CheckRedirect: func(next *http.Request, via []*http.Request) error {
			if len(via) >= maxProxyRedirects {
				return failure("app_http_failed", "Too many HTTP redirects.")
			}
			if _, err := validateProxyURL(next.URL.String(), allowedDomains, m.httpTransport != nil); err != nil {
				return err
			}
			return nil
		},
	}

	resp, err := client.Do(httpReq)
	if err != nil {
		var appErr *Error
		if err != nil && (isCode(err, "app_http_forbidden") || isCode(err, "app_http_failed")) {
			return HTTPFetchResponse{}, err
		}
		_ = appErr
		return HTTPFetchResponse{}, failure("app_http_failed", "The upstream HTTP request failed.")
	}
	defer resp.Body.Close()

	respBody, err := io.ReadAll(io.LimitReader(resp.Body, maxProxyRespBytes+1))
	if err != nil {
		return HTTPFetchResponse{}, failure("app_http_failed", "Could not read the upstream HTTP response.")
	}
	if len(respBody) > maxProxyRespBytes {
		return HTTPFetchResponse{}, failure("app_http_failed", "Upstream HTTP response exceeds 4 MiB.")
	}

	headers := make(map[string]string, len(resp.Header))
	for k, vals := range resp.Header {
		lower := strings.ToLower(k)
		if lower == "set-cookie" || lower == "set-cookie2" {
			continue
		}
		if len(vals) > 0 {
			headers[lower] = strings.Join(vals, ", ")
		}
	}

	out := HTTPFetchResponse{
		Status:     resp.StatusCode,
		StatusText: resp.Status,
		URL:        resp.Request.URL.String(),
		Headers:    headers,
	}
	if utf8.Valid(respBody) && !bytes.ContainsRune(respBody, 0) {
		out.Body = string(respBody)
	} else {
		out.IsBinary = true
		out.BodyBase64 = base64.StdEncoding.EncodeToString(respBody)
	}
	return out, nil
}

func validateProxyURL(raw string, allowedDomains []string, allowHTTPForTest bool) (*url.URL, error) {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || parsed.Host == "" {
		return nil, failure("invalid_app_rpc", "Provide a valid absolute HTTPS URL.")
	}
	if parsed.User != nil {
		return nil, failure("invalid_app_rpc", "Embedded URL credentials are not allowed.")
	}
	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "https" && !(allowHTTPForTest && scheme == "http") {
		return nil, failure("app_http_forbidden", "Only HTTPS URLs are allowed for app HTTP requests.")
	}
	host := parsed.Hostname()
	if !matchesAllowedDomains(host, allowedDomains) {
		return nil, failure("app_http_forbidden", fmt.Sprintf("Domain %q is not granted for this application.", host))
	}
	return parsed, nil
}
