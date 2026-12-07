package prepare

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/cofy-x/axv/apps/server/internal/compute/artifacts"
	guestimage "github.com/cofy-x/axv/apps/server/internal/guest/image"
	guestproto "github.com/cofy-x/axv/apps/server/internal/guest/protocol"
	"github.com/cofy-x/axv/apps/server/internal/platform/jsonfile"
	"github.com/cofy-x/axv/apps/server/internal/profile"
)

func TestLocalBundlePlan(t *testing.T) {
	e, _ := testEngine(t, nil)
	e.platform = "darwin"
	dir := t.TempDir()
	data := []byte("local bundle disk")
	sum := sha256.Sum256(data)
	digest := hex.EncodeToString(sum[:])
	disk := filepath.Join(dir, "disk.qcow2")
	if err := os.WriteFile(disk, data, 0600); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, digest, status string
	}{
		{"verified", digest, "ready"},
		{"wrong digest", strings.Repeat("0", 64), "blocked"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			bundle := guestimage.Bundle{
				Version: guestimage.Version, ID: "local-image", Name: "Local image", Provider: "lima", Arch: e.arch,
				Rootfs: guestimage.Artifact{File: filepath.Base(disk), SHA256: tc.digest},
			}
			manifest := filepath.Join(dir, "manifest.json")
			if err := jsonfile.Write(manifest, bundle, 0600); err != nil {
				t.Fatal(err)
			}
			plan, err := e.Plan(t.Context(), Request{ImageBundle: manifest})
			if err != nil {
				t.Fatal(err)
			}
			bundleCheck := Requirement{}
			for _, check := range plan.Checks {
				if check.ID == "image_bundle" {
					bundleCheck = check
				}
			}
			if plan.Request.ImageSource != "bundle" || bundleCheck.Status != tc.status {
				t.Fatalf("local bundle selection = %+v, check = %+v", plan.Request, bundleCheck)
			}
			for _, download := range plan.Downloads {
				if download.ID != e.catalog.Lima[e.arch].ID {
					t.Fatalf("local bundle planned a remote image download: %+v", download)
				}
			}
			saved, err := e.store.plan(t.Context(), plan.ID)
			if err != nil {
				t.Fatal(err)
			}
			if tc.status == "blocked" {
				if plan.CanStart || !strings.Contains(bundleCheck.Detail, "SHA-256 mismatch") || saved.ImageSource != "" || saved.ImageArtifact.SHA256 != "" {
					t.Fatalf("bundle checksum failure = %+v, source = %q, artifact = %+v", bundleCheck, saved.ImageSource, saved.ImageArtifact)
				}
				return
			}
			if saved.ImageShared || saved.ImageSource != disk || saved.ImageBundle.ID != bundle.ID || saved.ImageArtifact.SHA256 != digest {
				t.Fatalf("frozen bundle source = %q, shared = %t, image = %+v, artifact = %+v", saved.ImageSource, saved.ImageShared, saved.ImageBundle, saved.ImageArtifact)
			}
		})
	}
}

func TestUbuntuTransitionDefaultAndExplicitOfficialPublicationBlocker(t *testing.T) {
	e, _ := testEngine(t, nil)
	e.platform = "darwin"
	e.arch = "amd64"
	delete(e.catalog.AXV, "lima/amd64")
	plan, err := e.Plan(context.Background(), Request{ImageSource: "official"})
	if err != nil {
		t.Fatal(err)
	}
	if plan.Request.ImageSource != "official" || plan.CanStart {
		t.Fatalf("default source: %+v", plan)
	}
	pending := false
	for _, check := range plan.Checks {
		if check.ID == "release_pending" {
			pending = true
		}
	}
	if !pending {
		t.Fatal("missing publication blocker")
	}
	for _, download := range plan.Downloads {
		if download.ID == "ubuntu" {
			t.Fatal("silently substituted Ubuntu")
		}
	}
	body := []byte("reviewed public image fixture")
	var requests atomic.Int32
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { requests.Add(1); _, _ = w.Write(body) }))
	defer server.Close()
	digest := sha256.Sum256(body)
	base := artifact{ID: "ubuntu", Name: "Ubuntu fixture", URL: server.URL, SHA256: hex.EncodeToString(digest[:]), MaxBytes: 1 << 20, Bytes: int64(len(body))}
	e.catalog.Ubuntu[e.arch] = base
	if _, err = e.cache.CopyTo(context.Background(), server.Client(), base, "", "", "", nil); err != nil {
		t.Fatal(err)
	}
	plan, err = e.Plan(context.Background(), Request{})
	if err != nil {
		t.Fatal(err)
	}
	hit := false
	for _, download := range plan.Downloads {
		if download.ID == "ubuntu" {
			hit = download.Cached && download.CacheState == "ready"
		}
	}
	if plan.Request.ImageSource != "ubuntu-base" || !hit || plan.CacheHome != e.cache.Home || requests.Load() != 1 {
		t.Fatalf("verified cache not reflected: %+v, requests=%d", plan, requests.Load())
	}
	saved, err := e.store.plan(context.Background(), plan.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !saved.ImageShared || saved.ImageBundle.Guest != nil || saved.ImageArtifact.SHA256 != base.SHA256 {
		t.Fatalf("basic contract: %+v", saved)
	}
	e.catalog.Ubuntu[e.arch] = artifact{SHA256: strings.Repeat("a", 64)}
	saved, err = e.store.plan(context.Background(), plan.ID)
	if err != nil || saved.ImageArtifact.SHA256 != base.SHA256 || saved.ImageArtifact.URL != server.URL {
		t.Fatal("reviewed pin changed with catalog", err)
	}
}

func TestPublishedCatalogUsesTheSameFrozenBundleContract(t *testing.T) {
	e, _ := testEngine(t, nil)
	e.platform = "darwin"
	a := artifact{ID: "axv", Name: "AXV fixture release", URL: "https://release.invalid/controlled-test.img", SHA256: strings.Repeat("a", 64), MaxBytes: 1 << 20}
	release := artifacts.Release{Version: "test-v1", Artifact: a, Bundle: guestimage.Bundle{Version: guestimage.Version, ID: "axv-test-v1", Name: a.Name, Provider: "lima", Arch: e.arch, Guest: &guestimage.Contract{ImageVersion: 1, ProtocolVersion: guestproto.Version, Capabilities: []string{"exec"}}, Rootfs: guestimage.Artifact{SHA256: a.SHA256}}}
	e.catalog.AXV["lima/"+e.arch] = release
	if !e.Snapshot().OfficialImageAvailable {
		t.Fatal("published reviewed release missing from diagnostics")
	}
	plan, err := e.Plan(context.Background(), Request{ImageSource: "official"})
	if err != nil {
		t.Fatal(err)
	}
	for _, check := range plan.Checks {
		if check.ID == "release_pending" || check.ID == "release_invalid" {
			t.Fatalf("fixture release rejected: %+v", check)
		}
	}
	saved, err := e.store.plan(context.Background(), plan.ID)
	if err != nil {
		t.Fatal(err)
	}
	versionRecorded := false
	for _, check := range saved.Plan.Checks {
		if check.ID == "official_image" && strings.Contains(check.Detail, release.Version) {
			versionRecorded = true
		}
	}
	if !versionRecorded {
		t.Fatal("reviewed release version was not persisted")
	}
	if !saved.ImageShared || saved.ImageBundle.Guest == nil || saved.ImageArtifact.URL != a.URL {
		t.Fatalf("official path lost bundle contract: %+v", saved)
	}
}

func TestAppleSiliconDefaultsToPublishedOfficialLimaImage(t *testing.T) {
	e, _ := testEngine(t, nil)
	e.platform = "darwin"
	e.arch = "arm64"
	check, err := e.Check(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if !check.OfficialImageAvailable || check.Defaults.ImageSource != "official" {
		t.Fatalf("darwin/arm64 defaults = %+v (officialAvailable=%t)", check.Defaults, check.OfficialImageAvailable)
	}
	plan, err := e.Plan(context.Background(), Request{})
	if err != nil {
		t.Fatal(err)
	}
	if plan.Request.ImageSource != "official" {
		t.Fatalf("default plan image source = %q, want official", plan.Request.ImageSource)
	}
	saved, err := e.store.plan(context.Background(), plan.ID)
	if err != nil {
		t.Fatal(err)
	}
	if saved.ImageBundle.Guest == nil || saved.ImageArtifact.ID != "axv-lima-arm64" {
		t.Fatalf("default arm64 plan missing official guest bundle: %+v", saved)
	}
}

func TestPreparationFreezesResolvedGuestVersion(t *testing.T) {
	e, _ := testEngine(t, nil)
	e.platform, e.arch = "darwin", "arm64"
	baseline := e.catalog.AXV["lima/arm64"]
	current := baseline
	current.Version = "0.1.0-guest.10"
	current.Artifact.URL = "https://github.com/cofy-x/axv/releases/download/v0.1.0-guest.10/disk.qcow2"
	e.publishedGuests = func(_ context.Context, arch, version string) ([]artifacts.Release, error) {
		if arch != e.arch {
			t.Fatalf("selected architecture = %s", arch)
		}
		if version == baseline.Version {
			return []artifacts.Release{baseline}, nil
		}
		return []artifacts.Release{current}, nil
	}
	plan, err := e.Plan(t.Context(), Request{})
	if err != nil || plan.GuestVersion != current.Version {
		t.Fatalf("default plan = %+v, %v", plan, err)
	}
	diskURL := current.Artifact.URL
	current.Version = "0.1.0-guest.11"
	current.Artifact.URL = "https://github.com/cofy-x/axv/releases/download/v0.1.0-guest.11/disk.qcow2"
	saved, err := e.store.plan(t.Context(), plan.ID)
	if err != nil || saved.Plan.GuestVersion != "0.1.0-guest.10" || saved.ImageArtifact.URL != diskURL {
		t.Fatalf("frozen plan changed when a new release appeared: %+v, %v", saved, err)
	}
	pinned, err := e.Plan(t.Context(), Request{GuestVersion: baseline.Version})
	if err != nil || pinned.GuestVersion != baseline.Version {
		t.Fatalf("explicit version = %+v, %v", pinned, err)
	}
}

func TestPreparationNeverWritesProfileRuntimeInsideCache(t *testing.T) {
	cacheHome := filepath.Join(t.TempDir(), "shared-cache")
	profileHome := filepath.Join(cacheHome, "profile")
	if engine, err := New(Options{Home: profileHome, CacheHome: cacheHome}); err == nil {
		_ = engine.Close()
		t.Fatal("profile inside cache accepted")
	}
	if _, err := os.Stat(cacheHome); !os.IsNotExist(err) {
		t.Fatal("invalid profile selection wrote to the cache", err)
	}
	e, _ := testEngine(t, nil)
	request := e.defaults()
	request.StorageRoot = e.cache.Home
	if _, err := e.validateStorage(request); err == nil {
		t.Fatal("runtime storage inside cache accepted")
	}
}

func TestNewPreparationNeverSharesASystemLimaInstallation(t *testing.T) {
	e, _ := testEngine(t, nil)
	systemRoot := t.TempDir()
	binary := filepath.Join(systemRoot, "bin", "limactl")
	agentArch := "x86_64"
	if e.arch == "arm64" {
		agentArch = "aarch64"
	}
	for _, directory := range []string{filepath.Dir(binary), filepath.Join(systemRoot, "share", "lima")} {
		if err := os.MkdirAll(directory, 0700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(binary, []byte("#!/bin/sh\nprintf 'limactl version 2.2.1\\n'\n"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(systemRoot, "share", "lima", "lima-guestagent.Linux-"+agentArch), []byte("fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", filepath.Dir(binary))
	if e.matchingLima(context.Background()) != "" || e.lightweightLima() != "" {
		t.Fatal("automatic preparation adopted a global Lima installation")
	}
}

func TestPlanFreezesMirrorSourceWithoutChangingArtifactIdentity(t *testing.T) {
	t.Setenv("AXV_ARTIFACT_MIRRORS", "")
	e, _ := testEngine(t, nil)
	e.platform = "darwin"
	canonical := e.catalog.Ubuntu[e.arch]
	config, _ := json.Marshal(map[string]string{canonical.SHA256: "https://operator.invalid/reviewed-exact.img"})
	var err error
	e.catalog, err = artifacts.WithMirrors(e.catalog, string(config))
	if err != nil {
		t.Fatal(err)
	}
	plan, err := e.Plan(context.Background(), Request{ImageSource: "ubuntu-base"})
	if err != nil {
		t.Fatal(err)
	}
	saved, err := e.store.plan(context.Background(), plan.ID)
	if err != nil {
		t.Fatal(err)
	}
	if saved.ImageArtifact.URL == canonical.URL || saved.ImageArtifact.OriginURL != canonical.URL || saved.ImageArtifact.SHA256 != canonical.SHA256 {
		t.Fatal("mirror changed identity", saved.ImageArtifact)
	}
	found := false
	for _, download := range plan.Downloads {
		if download.SHA256 == canonical.SHA256 {
			found = download.URL == saved.ImageArtifact.URL && download.OriginURL == canonical.URL
		}
	}
	if !found {
		t.Fatal("plan omitted mirror diagnostics")
	}
	// Catalogs are fixed for an engine's lifetime. A later launch can select a
	// different source, after the previous engine's dependency checks have stopped.
	if err := e.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := New(e.options)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = reopened.Close() })
	current := reopened.catalog.Ubuntu[reopened.arch]
	if current.URL != canonical.URL || current.URL == saved.ImageArtifact.URL || current.SHA256 != canonical.SHA256 {
		t.Fatalf("next launch did not select the changed catalog source: %+v", current)
	}
	savedAgain, err := reopened.store.plan(context.Background(), plan.ID)
	if err != nil || savedAgain.ImageArtifact.URL != saved.ImageArtifact.URL || savedAgain.ImageArtifact.OriginURL != canonical.URL || savedAgain.ImageArtifact.SHA256 != canonical.SHA256 {
		t.Fatal("catalog change redirected frozen plan", err)
	}
}

func TestExistingPreparationDoesNotInheritImageSelection(t *testing.T) {
	e, home := testEngine(t, nil)
	e.options.ImageBundle = "/explicit/build/manifest.json"
	if err := profile.SaveCompute(home, profile.Compute{Mode: "external", Socket: "/test/owned-host.sock"}); err != nil {
		t.Fatal(err)
	}
	check, err := e.Check(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if check.Defaults.ImageSource != "" || check.Defaults.ImageBundle != "" {
		t.Fatal("existing service inherited an image input", check.Defaults)
	}
	if !sameExistingRequest(check.Defaults, check.Defaults) {
		t.Fatal("reconnecting unchanged configuration was rejected")
	}
	for _, source := range []string{"official", "ubuntu-base", "bundle"} {
		if sameExistingRequest(check.Defaults, Request{ImageSource: source}) {
			t.Fatalf("image replacement %q was silently ignored", source)
		}
	}
}
