package cli

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/app/launch"
	"github.com/cofy-x/axv/apps/server/internal/apps"
	"github.com/cofy-x/axv/apps/server/internal/cli/internal/appcmd"
	"github.com/cofy-x/axv/apps/server/internal/platform/jsonfile"
	"github.com/cofy-x/axv/apps/server/internal/storage"
)

func liveAppsDesktopFixture(t *testing.T) (string, *apps.Store, *apps.Manager) {
	t.Helper()
	home := t.TempDir()
	db, err := storage.Open(filepath.Join(home, "axv.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })

	appsStore, err := apps.OpenShared(db.DB(), filepath.Join(home, "apps-data"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = appsStore.Close() })

	manager := apps.New(appsStore)
	t.Cleanup(manager.Close)

	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/runtime", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]string{
			"instanceId": "desktop-apps-cli-test",
			"launchId":   "launch-apps-cli-test",
		})
	})
	manager.Register(mux)

	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)

	if err := os.MkdirAll(filepath.Join(home, "run"), 0700); err != nil {
		t.Fatal(err)
	}
	state := launch.State{
		InstanceID: "desktop-apps-cli-test",
		LaunchID:   "launch-apps-cli-test",
		URL:        server.URL,
	}
	if err := jsonfile.Write(filepath.Join(home, "run", "desktop.json"), state, 0600); err != nil {
		t.Fatal(err)
	}
	return home, appsStore, manager
}

func TestAppCLILifecycleAndServiceConnect(t *testing.T) {
	home, _, _ := liveAppsDesktopFixture(t)
	t.Setenv("AXV_HOME", home)

	// 1. Scaffold starter directory via `axv app init`.
	appDir := filepath.Join(t.TempDir(), "my-toy")
	var out bytes.Buffer
	if err := Execute(context.Background(), []string{"app", "init", appDir, "--id", "local.my-toy", "--title", "My Toy"}, nil, &out, nil, "dev"); err != nil {
		t.Fatalf("app init failed: %v", err)
	}
	if !strings.Contains(out.String(), "local.my-toy") {
		t.Fatalf("unexpected init output: %q", out.String())
	}
	// Refuses overwrite without --force.
	if err := Execute(context.Background(), []string{"app", "init", appDir}, nil, &bytes.Buffer{}, nil, "dev"); err == nil {
		t.Fatalf("expected app init without --force to fail on existing files")
	}

	// 2. Install without --grant-all fails cleanly because starter requests storage & notifications.
	if err := Execute(context.Background(), []string{"app", "install", appDir}, nil, &bytes.Buffer{}, nil, "dev"); err == nil || !strings.Contains(err.Error(), "storage") {
		t.Fatalf("expected capability review error, got: %v", err)
	}

	// 3. Install with --grant-all --json succeeds.
	out.Reset()
	if err := Execute(context.Background(), []string{"app", "install", appDir, "--grant-all", "--json"}, nil, &out, nil, "dev"); err != nil {
		t.Fatalf("app install --grant-all failed: %v", err)
	}
	var installed struct {
		App apps.Record `json:"app"`
	}
	if err := json.Unmarshal(out.Bytes(), &installed); err != nil {
		t.Fatalf("decode install json: %v (%s)", err, out.String())
	}
	if installed.App.ID != "local.my-toy" || installed.App.Generation != 1 || !installed.App.Grants.Storage || !installed.App.Grants.Notifications {
		t.Fatalf("unexpected installed record: %+v", installed.App)
	}

	// 4. Re-install after editing HTML without --grant-all preserves existing grants automatically.
	htmlPath := filepath.Join(appDir, "index.html")
	rawHTML, err := os.ReadFile(htmlPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(htmlPath, append(rawHTML, []byte("<!-- v2 -->\n")...), 0644); err != nil {
		t.Fatal(err)
	}
	out.Reset()
	if err := Execute(context.Background(), []string{"app", "install", appDir, "--json"}, nil, &out, nil, "dev"); err != nil {
		t.Fatalf("re-install preserving grants failed: %v", err)
	}
	if err := json.Unmarshal(out.Bytes(), &installed); err != nil {
		t.Fatal(err)
	}
	if installed.App.Generation != 2 || !installed.App.Grants.Storage {
		t.Fatalf("expected gen 2 with preserved grants, got %+v", installed.App)
	}

	// 5. Connect a local service app via `axv app connect`.
	out.Reset()
	if err := Execute(context.Background(), []string{"app", "connect", "--title", "Local Tool", "--local-port", "8080", "--path", "/ui", "--json"}, nil, &out, nil, "dev"); err != nil {
		t.Fatalf("app connect failed: %v", err)
	}
	var svcRes struct {
		App apps.Record `json:"app"`
	}
	if err := json.Unmarshal(out.Bytes(), &svcRes); err != nil {
		t.Fatal(err)
	}
	if svcRes.App.ID != "service.local-tool" || svcRes.App.Kind != apps.KindService || svcRes.App.Service == nil || svcRes.App.Service.Port != 8080 {
		t.Fatalf("unexpected service app: %+v", svcRes.App)
	}

	// 6. List shows both apps in table output.
	out.Reset()
	if err := Execute(context.Background(), []string{"app", "list"}, nil, &out, nil, "dev"); err != nil {
		t.Fatalf("app list failed: %v", err)
	}
	if !strings.Contains(out.String(), "local.my-toy") || !strings.Contains(out.String(), "service.local-tool") {
		t.Fatalf("unexpected list output:\n%s", out.String())
	}

	// 7. Disable, enable, and uninstall --purge-data.
	if err := Execute(context.Background(), []string{"app", "disable", "local.my-toy"}, nil, &bytes.Buffer{}, nil, "dev"); err != nil {
		t.Fatalf("disable failed: %v", err)
	}
	if err := Execute(context.Background(), []string{"app", "enable", "local.my-toy"}, nil, &bytes.Buffer{}, nil, "dev"); err != nil {
		t.Fatalf("enable failed: %v", err)
	}
	if err := Execute(context.Background(), []string{"app", "uninstall", "local.my-toy", "--purge-data"}, nil, &bytes.Buffer{}, nil, "dev"); err != nil {
		t.Fatalf("uninstall --purge-data failed: %v", err)
	}

	// Verify official repository starter template packs & validates cleanly.
	starterDir := filepath.Join("..", "..", "..", "..", "examples", "apps", "starter")
	if _, parsed, err := appcmd.LoadBundleSource(starterDir); err != nil || parsed.Manifest.ID != "local.starter" {
		t.Fatalf("examples/apps/starter failed LoadBundleSource: %v (%+v)", err, parsed)
	}
}

func TestAppDevWatchesAndReloadsOnEdit(t *testing.T) {
	home, store, _ := liveAppsDesktopFixture(t)
	t.Setenv("AXV_HOME", home)

	appDir := filepath.Join(t.TempDir(), "live-watch")
	if err := Execute(context.Background(), []string{"app", "init", appDir, "--id", "local.live-watch", "--title", "Live Watch"}, nil, &bytes.Buffer{}, nil, "dev"); err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	var out, diag bytes.Buffer
	done := make(chan error, 1)
	go func() {
		done <- Execute(ctx, []string{"app", "dev", appDir, "--grant-all", "--interval", "100ms"}, nil, &out, &diag, "dev")
	}()

	// Wait for initial install (gen 1).
	deadline := time.Now().Add(5 * time.Second)
	for {
		rec, err := store.Get(context.Background(), "local.live-watch")
		if err == nil && rec.Generation == 1 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for initial dev install; out=%q diag=%q", out.String(), diag.String())
		}
		time.Sleep(50 * time.Millisecond)
	}

	// Modify a file on disk and expect automatic reload to gen 2.
	htmlPath := filepath.Join(appDir, "index.html")
	orig, err := os.ReadFile(htmlPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(htmlPath, append(orig, []byte("\n<!-- hot reload edit -->\n")...), 0644); err != nil {
		t.Fatal(err)
	}

	deadline = time.Now().Add(5 * time.Second)
	for {
		rec, err := store.Get(context.Background(), "local.live-watch")
		if err == nil && rec.Generation >= 2 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for hot reload gen 2; out=%q diag=%q", out.String(), diag.String())
		}
		time.Sleep(50 * time.Millisecond)
	}

	cancel()
	err = <-done
	if !errors.Is(err, context.Canceled) || ExitCode(err) != 130 {
		t.Fatalf("app dev cancel = %v (exit %d), want context.Canceled (130)", err, ExitCode(err))
	}
}
