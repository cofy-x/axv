package artifacts

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"

	guestimage "github.com/cofy-x/axv/apps/server/internal/guest/image"
	"github.com/cofy-x/axv/apps/server/internal/guest/protocol"
)

type guestReleaseTransport func(*http.Request) (*http.Response, error)

func (f guestReleaseTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	return f(r)
}

func releaseFixture(t *testing.T, version string, protocolVersion int) (guestReleaseEntry, []byte) {
	t.Helper()
	disk := "axv_guest_" + version + "_lima_arm64.qcow2"
	sum := strings.Repeat("a", 64)
	candidate, err := json.Marshal(guestCandidate{
		Version: version, Disk: disk,
		Image: guestimage.Bundle{
			Version: guestimage.Version, ID: "guest-fixture", Name: "AXV Lima", Provider: "lima", Arch: "arm64",
			Guest:  &guestimage.Contract{ImageVersion: guestimage.Version, ProtocolVersion: protocolVersion, BinarySHA256: sum},
			Rootfs: guestimage.Artifact{File: "root.qcow2", SHA256: sum},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	manifest := sha256.Sum256(candidate)
	return guestReleaseEntry{
		Tag: "v" + version, PublishedAt: "2026-12-01T00:00:00Z", Immutable: true,
		Assets: []guestReleaseAsset{
			{Name: disk, State: "uploaded", Size: 1 << 20, Digest: "sha256:" + sum},
			{Name: "candidate.json", State: "uploaded", Size: int64(len(candidate)), Digest: "sha256:" + hex.EncodeToString(manifest[:])},
		},
	}, candidate
}

func TestPublishedLimaGuestSelectsLatestCompatibleImmutableVersion(t *testing.T) {
	old, oldCandidate := releaseFixture(t, "0.1.0-guest.3", protocol.Version)
	current, currentCandidate := releaseFixture(t, "0.1.0-guest.10", protocol.Version)
	future, futureCandidate := releaseFixture(t, "0.1.0-guest.11", protocol.Version+1)
	draft, _ := releaseFixture(t, "0.1.0-guest.12", protocol.Version)
	draft.Draft = true
	mutable, _ := releaseFixture(t, "0.1.0-guest.13", protocol.Version)
	mutable.Immutable = false
	list, err := json.Marshal([]guestReleaseEntry{old, draft, mutable, current, future})
	if err != nil {
		t.Fatal(err)
	}
	var requested []string
	client := &http.Client{Transport: guestReleaseTransport(func(req *http.Request) (*http.Response, error) {
		requested = append(requested, req.URL.String())
		var data []byte
		switch req.URL.String() {
		case guestReleasesAPI + "?per_page=100&page=1":
			data = list
		case guestAssetsURL + future.Tag + "/candidate.json":
			data = futureCandidate
		case guestAssetsURL + current.Tag + "/candidate.json":
			data = currentCandidate
		case guestAssetsURL + old.Tag + "/candidate.json":
			data = oldCandidate
		case guestReleasesAPI + "/tags/" + old.Tag:
			data, _ = json.Marshal(old)
		default:
			return nil, fmt.Errorf("unexpected URL %s", req.URL)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(data))}, nil
	})}

	releases, err := publishedLimaReleases(t.Context(), client, "arm64", "latest")
	selected, selectionErr := SelectGuestRelease(releases, "latest")
	if err != nil || selectionErr != nil || len(releases) != 1 || selected.Version != "0.1.0-guest.10" || len(requested) != 3 {
		t.Fatalf("latest = %+v, %v / %v, requested %v", selected, err, selectionErr, requested)
	}
	requested = nil
	releases, err = publishedLimaReleases(t.Context(), client, "arm64", "0.1.0-guest.3")
	selected, selectionErr = SelectGuestRelease(releases, "0.1.0-guest.3")
	if err != nil || selectionErr != nil || selected.Version != "0.1.0-guest.3" || len(requested) != 2 {
		t.Fatalf("pinned = %+v, %v / %v, requested %v", selected, err, selectionErr, requested)
	}
	oldCandidate[0] = '!'
	if _, err = publishedLimaReleases(t.Context(), client, "arm64", "0.1.0-guest.3"); err == nil || !strings.Contains(err.Error(), "SHA-256") {
		t.Fatalf("tampered metadata = %v", err)
	}
}
