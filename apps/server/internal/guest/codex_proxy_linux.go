//go:build linux

package guest

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/codex/vmproxy"
	"github.com/cofy-x/axv/apps/server/internal/guest/protocol"
	"github.com/mdlayher/vsock"
)

// guestProxyBridge forwards guest loopback HTTP/WebSocket requests to the
// host-side zero-credential LLM proxy over vsock (Firecracker) or a Unix socket (Lima/tests).
type guestProxyBridge struct {
	mu       sync.Mutex
	listener net.Listener
	addr     string
	closed   bool
}

type proxySessionSettings struct {
	env         []string
	config      []string
	historyHome string
}

func dialHostProxy(ctx context.Context) (net.Conn, error) {
	if sock := os.Getenv("AXV_GUEST_CODEX_PROXY_SOCKET"); sock != "" {
		return (&net.Dialer{Timeout: 2 * time.Second}).DialContext(ctx, "unix", sock)
	}
	return vsock.Dial(vsock.Host, protocol.ProxyPort, nil)
}

func (b *guestProxyBridge) probeInfo(ctx context.Context) (vmproxy.HealthInfo, bool) {
	probeCtx, cancel := context.WithTimeout(ctx, 1200*time.Millisecond)
	defer cancel()
	transport := &http.Transport{
		DialContext: func(c context.Context, _, _ string) (net.Conn, error) {
			return dialHostProxy(c)
		},
	}
	defer transport.CloseIdleConnections()
	req, err := http.NewRequestWithContext(probeCtx, http.MethodGet, "http://host-proxy/healthz", nil)
	if err != nil {
		return vmproxy.HealthInfo{}, false
	}
	resp, err := (&http.Client{Transport: transport}).Do(req)
	if err != nil {
		return vmproxy.HealthInfo{}, false
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<10))
	if resp.StatusCode != http.StatusOK {
		return vmproxy.HealthInfo{}, false
	}
	var info vmproxy.HealthInfo
	if err := json.Unmarshal(body, &info); err == nil && info.OK {
		if info.Mode == "" {
			info.Mode = vmproxy.ModeAPIKey
		}
		return info, true
	}
	if strings.HasPrefix(strings.TrimSpace(string(body)), "ok") {
		return vmproxy.HealthInfo{OK: true, Mode: vmproxy.ModeAPIKey}, true
	}
	return vmproxy.HealthInfo{}, false
}

func (b *guestProxyBridge) ensure(ctx context.Context) (string, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.closed {
		return "", fmt.Errorf("guest proxy bridge is closed")
	}
	if b.addr != "" {
		return b.addr, nil
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return "", err
	}
	b.listener = listener
	b.addr = listener.Addr().String()
	go func() {
		for {
			client, err := listener.Accept()
			if err != nil {
				return
			}
			go func(local net.Conn) {
				defer local.Close()
				upstream, err := dialHostProxy(ctx)
				if err != nil {
					return
				}
				defer upstream.Close()
				done := make(chan struct{}, 2)
				copySide := func(dst io.Writer, src io.Reader) {
					_, _ = io.Copy(dst, src)
					done <- struct{}{}
				}
				go copySide(upstream, local)
				go copySide(local, upstream)
				<-done
			}(client)
		}
	}()
	return b.addr, nil
}

func materializeSyntheticOAuthHome(profileHome, planType string) (string, error) {
	proxyHome := filepath.Join(profileHome, "proxy-home")
	if err := os.MkdirAll(proxyHome, 0700); err != nil {
		return "", err
	}
	data, err := vmproxy.SyntheticAuthJSON(planType)
	if err != nil {
		return "", err
	}
	target := filepath.Join(proxyHome, "auth.json")
	tmp, err := os.CreateTemp(proxyHome, ".auth-*.tmp")
	if err != nil {
		return "", err
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()
	if err := tmp.Chmod(0600); err != nil {
		_ = tmp.Close()
		return "", err
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return "", err
	}
	if err := tmp.Close(); err != nil {
		return "", err
	}
	if err := os.Rename(tmpPath, target); err != nil {
		return "", err
	}
	cleanup = false
	return proxyHome, nil
}

func (b *guestProxyBridge) sessionSettings(ctx context.Context, profileHome string) proxySessionSettings {
	health, ok := b.probeInfo(ctx)
	if !ok {
		return proxySessionSettings{}
	}
	addr, err := b.ensure(ctx)
	if err != nil {
		return proxySessionSettings{}
	}
	if health.Mode == vmproxy.ModeOAuth {
		proxyHome, err := materializeSyntheticOAuthHome(profileHome, health.PlanType)
		if err != nil {
			return proxySessionSettings{}
		}
		chatGPTURL := "http://" + addr + "/backend-api/"
		openAIURL := "http://" + addr + "/backend-api/codex"
		return proxySessionSettings{
			historyHome: proxyHome,
			env: []string{
				"OPENAI_BASE_URL=" + openAIURL,
			},
			config: []string{
				fmt.Sprintf("chatgpt_base_url=%q", chatGPTURL),
				fmt.Sprintf("openai_base_url=%q", openAIURL),
			},
		}
	}
	return proxySessionSettings{
		env: []string{
			"OPENAI_BASE_URL=http://" + addr + "/v1",
			"OPENAI_API_KEY=" + vmproxy.ProxyToken,
		},
	}
}

func (b *guestProxyBridge) close() {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.closed = true
	if b.listener != nil {
		_ = b.listener.Close()
		b.listener = nil
		b.addr = ""
	}
}
