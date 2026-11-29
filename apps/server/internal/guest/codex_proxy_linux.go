//go:build linux

package guest

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"math/big"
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

// guestProxyBridge forwards guest loopback HTTP/HTTPS/WebSocket requests to the
// host-side zero-credential LLM proxy over vsock (Firecracker) or a Unix socket (Lima/tests).
type guestProxyBridge struct {
	mu          sync.Mutex
	listener    net.Listener
	addr        string
	tlsListener net.Listener
	tlsAddr     string
	caPEM       []byte
	closed      bool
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

func generateLoopbackTLSMaterial() (tls.Certificate, []byte, error) {
	caKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return tls.Certificate{}, nil, err
	}
	caSerial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 62))
	if err != nil {
		return tls.Certificate{}, nil, err
	}
	now := time.Now().UTC()
	caTmpl := &x509.Certificate{
		SerialNumber:          caSerial,
		Subject:               pkix.Name{CommonName: "AXV Guest Loopback Proxy CA"},
		NotBefore:             now.Add(-time.Hour),
		NotAfter:              now.Add(10 * 365 * 24 * time.Hour),
		KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageCRLSign,
		BasicConstraintsValid: true,
		IsCA:                  true,
	}
	caDER, err := x509.CreateCertificate(rand.Reader, caTmpl, caTmpl, &caKey.PublicKey, caKey)
	if err != nil {
		return tls.Certificate{}, nil, err
	}
	caCert, err := x509.ParseCertificate(caDER)
	if err != nil {
		return tls.Certificate{}, nil, err
	}
	caPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: caDER})

	leafKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return tls.Certificate{}, nil, err
	}
	leafSerial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 62))
	if err != nil {
		return tls.Certificate{}, nil, err
	}
	leafTmpl := &x509.Certificate{
		SerialNumber: leafSerial,
		Subject:      pkix.Name{CommonName: "127.0.0.1"},
		NotBefore:    now.Add(-time.Hour),
		NotAfter:     now.Add(10 * 365 * 24 * time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		IPAddresses:  []net.IP{net.ParseIP("127.0.0.1")},
		DNSNames:     []string{"localhost"},
	}
	leafDER, err := x509.CreateCertificate(rand.Reader, leafTmpl, caCert, &leafKey.PublicKey, caKey)
	if err != nil {
		return tls.Certificate{}, nil, err
	}
	leafPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: leafDER})
	keyDER, err := x509.MarshalECPrivateKey(leafKey)
	if err != nil {
		return tls.Certificate{}, nil, err
	}
	keyPEM := pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER})
	cert, err := tls.X509KeyPair(append(leafPEM, caPEM...), keyPEM)
	if err != nil {
		return tls.Certificate{}, nil, err
	}
	return cert, caPEM, nil
}

func serveProxyForwarder(listener net.Listener) {
	for {
		client, err := listener.Accept()
		if err != nil {
			return
		}
		go func(local net.Conn) {
			defer local.Close()
			dialCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			upstream, err := dialHostProxy(dialCtx)
			cancel()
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
	go serveProxyForwarder(listener)
	return b.addr, nil
}

func (b *guestProxyBridge) ensureTLS(ctx context.Context) (string, []byte, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.closed {
		return "", nil, fmt.Errorf("guest proxy bridge is closed")
	}
	if b.tlsAddr != "" && len(b.caPEM) > 0 {
		return b.tlsAddr, b.caPEM, nil
	}
	cert, caPEM, err := generateLoopbackTLSMaterial()
	if err != nil {
		return "", nil, err
	}
	rawListener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return "", nil, err
	}
	// Negotiate http/1.1 exclusively so standard HTTP and WebSocket upgrades work
	// directly over the raw vsock stream forwarder.
	tlsListener := tls.NewListener(rawListener, &tls.Config{
		Certificates: []tls.Certificate{cert},
		MinVersion:   tls.VersionTLS12,
		NextProtos:   []string{"http/1.1"},
	})
	b.tlsListener = tlsListener
	b.tlsAddr = rawListener.Addr().String()
	b.caPEM = caPEM
	go serveProxyForwarder(tlsListener)
	return b.tlsAddr, b.caPEM, nil
}

func writePrivateFile(dir, prefix, target string, data []byte) error {
	tmp, err := os.CreateTemp(dir, prefix)
	if err != nil {
		return err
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
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, target); err != nil {
		return err
	}
	cleanup = false
	return nil
}

func materializeSyntheticOAuthHome(profileHome, planType string, caPEM []byte) (string, string, error) {
	proxyHome := filepath.Join(profileHome, "proxy-home")
	if err := os.MkdirAll(proxyHome, 0700); err != nil {
		return "", "", err
	}
	data, err := vmproxy.SyntheticAuthJSON(planType)
	if err != nil {
		return "", "", err
	}
	if err := writePrivateFile(proxyHome, ".auth-*.tmp", filepath.Join(proxyHome, "auth.json"), data); err != nil {
		return "", "", err
	}
	caPath := filepath.Join(proxyHome, "proxy-ca.pem")
	if err := writePrivateFile(proxyHome, ".ca-*.tmp", caPath, caPEM); err != nil {
		return "", "", err
	}
	return proxyHome, caPath, nil
}

func (b *guestProxyBridge) sessionSettings(ctx context.Context, profileHome string) proxySessionSettings {
	health, ok := b.probeInfo(ctx)
	if !ok {
		return proxySessionSettings{}
	}
	if health.Mode == vmproxy.ModeOAuth {
		addr, caPEM, err := b.ensureTLS(ctx)
		if err != nil {
			return proxySessionSettings{}
		}
		proxyHome, caPath, err := materializeSyntheticOAuthHome(profileHome, health.PlanType, caPEM)
		if err != nil {
			return proxySessionSettings{}
		}
		chatGPTURL := "https://" + addr + "/backend-api/"
		openAIURL := "https://" + addr + "/backend-api/codex"
		return proxySessionSettings{
			historyHome: proxyHome,
			env: []string{
				"OPENAI_BASE_URL=" + openAIURL,
				"CODEX_CA_CERTIFICATE=" + caPath,
			},
			config: []string{
				fmt.Sprintf("chatgpt_base_url=%q", chatGPTURL),
				fmt.Sprintf("openai_base_url=%q", openAIURL),
			},
		}
	}
	addr, err := b.ensure(ctx)
	if err != nil {
		return proxySessionSettings{}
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
	if b.tlsListener != nil {
		_ = b.tlsListener.Close()
		b.tlsListener = nil
		b.tlsAddr = ""
	}
}
