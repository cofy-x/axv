package apps

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"
)

type fakeVMTarget struct {
	handler  http.Handler
	validErr error
	closed   bool
}

func (f *fakeVMTarget) Validate(context.Context) error                   { return f.validErr }
func (f *fakeVMTarget) ServeHTTP(w http.ResponseWriter, r *http.Request) { f.handler.ServeHTTP(w, r) }
func (f *fakeVMTarget) Close()                                           { f.closed = true }

func TestServiceConfigValidation(t *testing.T) {
	if _, err := normalizeServiceConfig(ServiceConfig{TargetType: ServiceTargetLocal, Port: 80}); err == nil {
		t.Fatal("expected privileged local port to be rejected")
	}
	if _, err := normalizeServiceConfig(ServiceConfig{TargetType: ServiceTargetURL, URL: "http://example.com"}); err == nil {
		t.Fatal("expected non-HTTPS external URL to be rejected")
	}
	if _, err := normalizeServiceConfig(ServiceConfig{TargetType: ServiceTargetURL, URL: "https://127.0.0.1:8443"}); err == nil {
		t.Fatal("expected private IP external URL to be rejected")
	}
	if _, err := normalizeServiceConfig(ServiceConfig{TargetType: ServiceTargetLocal, Port: 5173, Path: "//evil"}); err == nil {
		t.Fatal("expected protocol-relative path to be rejected")
	}
	cfg, err := normalizeServiceConfig(ServiceConfig{
		TargetType: ServiceTargetLocal,
		Port:       5173,
		Path:       "",
		RemoteURL:  "https://tool.example.com/app",
	})
	if err != nil || cfg.Path != "/" || cfg.RemoteURL != "https://tool.example.com/app" {
		t.Fatalf("unexpected normalized config: %+v %v", cfg, err)
	}
}

func TestLocalServiceLaunchIsolationAndRemoteFallback(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'")
		http.SetCookie(w, &http.Cookie{Name: "sid", Value: "abc", Domain: "example.com", Path: "/"})
		_, _ = io.WriteString(w, "hello from "+r.URL.Path)
	}))
	defer upstream.Close()
	u, _ := url.Parse(upstream.URL)
	port, _ := strconv.Atoi(u.Port())

	store, mgr, mux := openTestManager(t)
	defer mgr.Close()

	// Create local service app without remoteUrl.
	createBody, _ := json.Marshal(UpsertServiceInput{
		ID:          "service.dev-tool",
		Title:       "Dev Tool",
		Description: "Local dev helper",
		Icon:        "sliders",
		Service: ServiceConfig{
			TargetType: ServiceTargetLocal,
			Port:       port,
			Path:       "/ui",
		},
	})
	w := appReq(t, mux, store.ID(), http.MethodPost, "/api/apps/services", "application/json", createBody, false)
	if w.Code != http.StatusCreated {
		t.Fatalf("create service failed: %d %s", w.Code, w.Body.String())
	}

	// Remote launch without remoteUrl -> local-only.
	w = appReq(t, mux, store.ID(), http.MethodPost, "/api/apps/service.dev-tool/launch", "application/json", []byte(`{}`), true)
	if w.Code != http.StatusOK {
		t.Fatalf("remote launch failed: %d %s", w.Code, w.Body.String())
	}
	var remoteRes LaunchResult
	if err := json.Unmarshal(w.Body.Bytes(), &remoteRes); err != nil {
		t.Fatal(err)
	}
	if remoteRes.Mode != "local-only" || remoteRes.EmbedURL != "" {
		t.Fatalf("expected local-only remote launch, got %+v", remoteRes)
	}

	// Local launch -> isolated .localhost proxy embedding upstream!
	w = appReq(t, mux, store.ID(), http.MethodPost, "/api/apps/service.dev-tool/launch", "application/json", []byte(`{}`), false)
	if w.Code != http.StatusOK {
		t.Fatalf("local launch failed: %d %s", w.Code, w.Body.String())
	}
	var localRes LaunchResult
	if err := json.Unmarshal(w.Body.Bytes(), &localRes); err != nil {
		t.Fatal(err)
	}
	if localRes.Mode != "embed" || !localRes.Reachable || !strings.Contains(localRes.EmbedURL, ".localhost:") || !strings.HasSuffix(localRes.EmbedURL, "/ui") {
		t.Fatalf("unexpected local launch result: %+v", localRes)
	}

	// Fetch through the isolated proxy (dialing 127.0.0.1 with the exact .localhost Host header).
	embedParsed, err := url.Parse(localRes.EmbedURL)
	if err != nil {
		t.Fatal(err)
	}
	proxyReq, _ := http.NewRequest(http.MethodGet, fmt.Sprintf("http://127.0.0.1:%s%s", embedParsed.Port(), embedParsed.Path), nil)
	proxyReq.Host = embedParsed.Host
	resp, err := http.DefaultClient.Do(proxyReq)
	if err != nil {
		t.Fatalf("proxy request failed: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || string(body) != "hello from /ui" {
		t.Fatalf("unexpected proxy response: %d %q", resp.StatusCode, string(body))
	}
	if resp.Header.Get("X-Frame-Options") != "" {
		t.Fatalf("expected X-Frame-Options stripped, got %q", resp.Header.Get("X-Frame-Options"))
	}
	if csp := resp.Header.Get("Content-Security-Policy"); !strings.Contains(csp, "frame-ancestors http://localhost:3001") || strings.Contains(csp, "frame-ancestors 'none'") {
		t.Fatalf("unexpected proxy CSP: %q", csp)
	}
	if cookie := resp.Header.Get("Set-Cookie"); strings.Contains(strings.ToLower(cookie), "domain=") {
		t.Fatalf("expected host-only cookie, got %q", cookie)
	}

	// Wrong Host header on the ephemeral proxy must be rejected with 403.
	badHostReq, _ := http.NewRequest(http.MethodGet, fmt.Sprintf("http://127.0.0.1:%s/ui", embedParsed.Port()), nil)
	badHostReq.Host = "evil.localhost:" + embedParsed.Port()
	badResp, err := http.DefaultClient.Do(badHostReq)
	if err != nil {
		t.Fatal(err)
	}
	_ = badResp.Body.Close()
	if badResp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for wrong Host, got %d", badResp.StatusCode)
	}

	// Update service with RemoteURL -> remote launch becomes remote-fallback and old proxy closes.
	gen1 := int64(1)
	updateBody, _ := json.Marshal(UpsertServiceInput{
		ID:                 "service.dev-tool",
		Title:              "Dev Tool",
		Icon:               "sliders",
		ExpectedGeneration: &gen1,
		Service: ServiceConfig{
			TargetType: ServiceTargetLocal,
			Port:       port,
			Path:       "/ui",
			RemoteURL:  "https://dev-tool.example.com/ui",
		},
	})
	w = appReq(t, mux, store.ID(), http.MethodPost, "/api/apps/services", "application/json", updateBody, false)
	if w.Code != http.StatusOK {
		t.Fatalf("update service failed: %d %s", w.Code, w.Body.String())
	}

	w = appReq(t, mux, store.ID(), http.MethodPost, "/api/apps/service.dev-tool/launch", "application/json", []byte(`{}`), true)
	if w.Code != http.StatusOK {
		t.Fatalf("remote fallback launch failed: %d %s", w.Code, w.Body.String())
	}
	if err := json.Unmarshal(w.Body.Bytes(), &remoteRes); err != nil {
		t.Fatal(err)
	}
	if remoteRes.Mode != "remote-fallback" || remoteRes.EmbedURL != "https://dev-tool.example.com/ui" {
		t.Fatalf("expected remote-fallback, got %+v", remoteRes)
	}
}

func TestVMAndURLServiceApps(t *testing.T) {
	store, mgr, mux := openTestManager(t)
	defer mgr.Close()

	// External HTTPS URL service app works on both local and remote.
	urlBody, _ := json.Marshal(UpsertServiceInput{
		ID:    "service.docs",
		Title: "Web Tool",
		Service: ServiceConfig{
			TargetType: ServiceTargetURL,
			URL:        "https://tools.example.com/app",
		},
	})
	w := appReq(t, mux, store.ID(), http.MethodPost, "/api/apps/services", "application/json", urlBody, false)
	if w.Code != http.StatusCreated {
		t.Fatalf("create url service failed: %d %s", w.Code, w.Body.String())
	}
	w = appReq(t, mux, store.ID(), http.MethodPost, "/api/apps/service.docs/launch", "application/json", []byte(`{}`), true)
	var urlRes LaunchResult
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &urlRes) != nil || urlRes.Mode != "embed" || urlRes.EmbedURL != "https://tools.example.com/app" {
		t.Fatalf("unexpected url launch: %d %+v", w.Code, urlRes)
	}

	// VM service app: unavailable when resolver fails, embed when resolver succeeds.
	vmBody, _ := json.Marshal(UpsertServiceInput{
		ID:    "service.vm-db",
		Title: "VM DB Admin",
		Service: ServiceConfig{
			TargetType:  ServiceTargetVM,
			ProjectID:   "proj-1",
			ProjectName: "demo-repo",
			Port:        8080,
			Path:        "/admin",
		},
	})
	w = appReq(t, mux, store.ID(), http.MethodPost, "/api/apps/services", "application/json", vmBody, false)
	if w.Code != http.StatusCreated {
		t.Fatalf("create vm service failed: %d %s", w.Code, w.Body.String())
	}

	mgr.SetVMResolver(func(context.Context, string, int) (VMServiceTarget, error) {
		return nil, errors.New("VM is stopped")
	})
	w = appReq(t, mux, store.ID(), http.MethodPost, "/api/apps/service.vm-db/launch", "application/json", []byte(`{}`), false)
	var vmRes LaunchResult
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &vmRes) != nil || vmRes.Mode != "unavailable" || !strings.Contains(vmRes.Error, "VM is stopped") {
		t.Fatalf("expected unavailable vm launch: %d %+v", w.Code, vmRes)
	}

	target := &fakeVMTarget{
		handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, _ = io.WriteString(w, "vm-ok:"+r.URL.Path)
		}),
	}
	mgr.SetVMResolver(func(_ context.Context, projectID string, port int) (VMServiceTarget, error) {
		if projectID != "proj-1" || port != 8080 {
			t.Fatalf("unexpected vm resolver args: %s %d", projectID, port)
		}
		return target, nil
	})
	w = appReq(t, mux, store.ID(), http.MethodPost, "/api/apps/service.vm-db/launch", "application/json", []byte(`{}`), false)
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &vmRes) != nil || vmRes.Mode != "embed" || !strings.HasSuffix(vmRes.EmbedURL, "/admin") {
		t.Fatalf("expected embed vm launch: %d %+v", w.Code, vmRes)
	}

	// Uninstall closes the VM target cleanly.
	w = appReq(t, mux, store.ID(), http.MethodDelete, "/api/apps/service.vm-db?generation=1", "", nil, false)
	if w.Code != http.StatusOK || !target.closed {
		t.Fatalf("expected uninstall to close VM target: %d closed=%v", w.Code, target.closed)
	}
}
