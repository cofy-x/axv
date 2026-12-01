package artifacts

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/artifactcache"
	guestimage "github.com/cofy-x/axv/apps/server/internal/guest/image"
)

const (
	guestReleasesAPI = "https://api.github.com/repos/cofy-x/axv/releases"
	guestAssetsURL   = "https://github.com/cofy-x/axv/releases/download/"
	maxGuestManifest = 64 << 10
)

var ErrGuestCatalogUnavailable = errors.New("the official Guest catalog could not be reached")

var guestCatalogClient = func() *http.Client {
	client := artifactcache.DownloadClient()
	check := client.CheckRedirect
	client.CheckRedirect = func(req *http.Request, previous []*http.Request) error {
		if previous[0].URL.Host == "api.github.com" {
			return fmt.Errorf("unexpected Guest catalog redirect")
		}
		return check(req, previous)
	}
	return client
}()

type guestReleaseAsset struct {
	Name   string `json:"name"`
	State  string `json:"state"`
	Size   int64  `json:"size"`
	Digest string `json:"digest"`
}

type guestReleaseEntry struct {
	Tag         string              `json:"tag_name"`
	PublishedAt string              `json:"published_at"`
	Draft       bool                `json:"draft"`
	Immutable   bool                `json:"immutable"`
	Assets      []guestReleaseAsset `json:"assets"`
}

type guestCandidate struct {
	Version   string            `json:"version"`
	Disk      string            `json:"disk"`
	LocalOnly bool              `json:"localOnly"`
	Image     guestimage.Bundle `json:"image"`
}

// PublishedLimaReleases reads the official catalog for an operator action.
// An empty version lists all compatible releases. Latest resolves only the
// highest compatible version, and an exact version only reads that release.
func PublishedLimaReleases(ctx context.Context, arch, version string) ([]Release, error) {
	return publishedLimaReleases(ctx, guestCatalogClient, arch, version)
}

func publishedLimaReleases(ctx context.Context, client *http.Client, arch, version string) ([]Release, error) {
	if err := guestimage.ValidatePlatform("lima", arch); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	if version != "" && version != "latest" {
		if _, ok := guestimage.ParseReleaseVersion(version); !ok {
			return nil, fmt.Errorf("select a valid Guest release version")
		}
		tag := "v" + version
		body, err := readGuestReleaseData(ctx, client, guestReleasesAPI+"/tags/"+tag, 8<<20)
		if err != nil {
			return nil, err
		}
		var entry guestReleaseEntry
		if err := json.Unmarshal(body, &entry); err != nil {
			return nil, fmt.Errorf("invalid official Guest release: %w", err)
		}
		if entry.Tag != tag {
			return nil, fmt.Errorf("GitHub returned a different Guest release")
		}
		release, ok, err := entry.limaRelease(ctx, client, arch)
		if !ok {
			return nil, err
		}
		return []Release{release}, nil
	}
	var eligible []guestReleaseEntry
	const pageSize = 100
	for page := 1; ; page++ {
		body, err := readGuestReleaseData(ctx, client, guestReleasesAPI+"?per_page=100&page="+strconv.Itoa(page), 8<<20)
		if err != nil {
			return nil, err
		}
		var entries []guestReleaseEntry
		if err := json.Unmarshal(body, &entries); err != nil {
			return nil, fmt.Errorf("invalid official Guest release list: %w", err)
		}
		for _, entry := range entries {
			if _, ok := entry.version(); ok {
				eligible = append(eligible, entry)
			}
		}
		if len(entries) < pageSize {
			break
		}
	}
	slices.SortFunc(eligible, func(a, b guestReleaseEntry) int {
		left, _ := guestimage.ParseReleaseVersion(a.Tag[1:])
		right, _ := guestimage.ParseReleaseVersion(b.Tag[1:])
		return slices.Compare(right[:], left[:])
	})
	releases := []Release{}
	for _, entry := range slices.CompactFunc(eligible, func(a, b guestReleaseEntry) bool { return a.Tag == b.Tag }) {
		release, ok, err := entry.limaRelease(ctx, client, arch)
		if err != nil {
			return nil, err
		}
		if ok {
			releases = append(releases, release)
			if version == "latest" {
				break
			}
		}
	}
	return releases, nil
}

func (entry guestReleaseEntry) version() (string, bool) {
	version, prefixed := strings.CutPrefix(entry.Tag, "v")
	_, guest := guestimage.ParseReleaseVersion(version)
	return version, prefixed && guest && !entry.Draft && entry.Immutable && entry.PublishedAt != ""
}

func (entry guestReleaseEntry) limaRelease(ctx context.Context, client *http.Client, arch string) (Release, bool, error) {
	version, ok := entry.version()
	if !ok {
		return Release{}, false, nil
	}
	diskName := "axv_guest_" + version + "_lima_" + arch + ".qcow2"
	disk, ok := entry.artifact(diskName, (2<<30)-1)
	if !ok {
		return Release{}, false, nil
	}
	manifest, ok := entry.artifact("candidate.json", maxGuestManifest)
	if !ok {
		return Release{}, false, fmt.Errorf("Guest %s is missing verified candidate metadata", version)
	}
	return readGuestCandidate(ctx, client, version, arch, disk, manifest)
}

func SelectGuestRelease(releases []Release, version string) (Release, error) {
	for _, release := range releases {
		if version == "" || version == "latest" || version == release.Version {
			return release, nil
		}
	}
	if version == "" || version == "latest" {
		return Release{}, fmt.Errorf("no compatible official Guest release is published for this architecture")
	}
	return Release{}, fmt.Errorf("Guest %s is not a compatible published release for this architecture", version)
}

func (entry guestReleaseEntry) artifact(name string, limit int64) (artifactcache.Artifact, bool) {
	for _, asset := range entry.Assets {
		if asset.Name != name || asset.State != "uploaded" || asset.Size <= 0 || asset.Size > limit {
			continue
		}
		sum, ok := strings.CutPrefix(asset.Digest, "sha256:")
		if !ok {
			return artifactcache.Artifact{}, false
		}
		artifact := artifactcache.Artifact{
			ID: name, Name: name, URL: guestAssetsURL + entry.Tag + "/" + name,
			SHA256: sum, MaxBytes: asset.Size, Bytes: asset.Size,
		}
		return artifact, artifact.Validate() == nil
	}
	return artifactcache.Artifact{}, false
}

func readGuestCandidate(ctx context.Context, client *http.Client, version, arch string, disk, manifest artifactcache.Artifact) (Release, bool, error) {
	body, err := readGuestReleaseData(ctx, client, manifest.URL, manifest.Bytes)
	if err != nil {
		return Release{}, false, err
	}
	actual := sha256.Sum256(body)
	if int64(len(body)) != manifest.Bytes || hex.EncodeToString(actual[:]) != manifest.SHA256 {
		return Release{}, false, fmt.Errorf("Guest %s candidate metadata failed SHA-256 verification", version)
	}
	var candidate guestCandidate
	if err := json.Unmarshal(body, &candidate); err != nil {
		return Release{}, false, fmt.Errorf("invalid Guest %s candidate metadata: %w", version, err)
	}
	if candidate.LocalOnly || candidate.Version != version || candidate.Disk != disk.ID || candidate.Image.Rootfs.SHA256 != disk.SHA256 ||
		candidate.Image.Provider != "lima" || candidate.Image.Arch != arch || candidate.Image.Guest == nil || candidate.Image.Guest.BinarySHA256 == "" {
		return Release{}, false, fmt.Errorf("Guest %s candidate metadata does not match the released image", version)
	}
	if candidate.Image.Version != guestimage.Version || candidate.Image.Guest.Compatible() != nil {
		return Release{}, false, nil
	}
	if err := candidate.Image.Validate(); err != nil {
		return Release{}, false, fmt.Errorf("invalid Guest %s image contract: %w", version, err)
	}
	disk.ID = "axv-lima-" + arch
	disk.Name = "AXV Guest " + version + " (Lima " + arch + ")"
	return Release{Version: version, Bundle: candidate.Image, Artifact: disk}, true, nil
}

func readGuestReleaseData(ctx context.Context, client *http.Client, target string, limit int64) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	response, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrGuestCatalogUnavailable, err)
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusNotFound && strings.HasPrefix(target, guestReleasesAPI+"/tags/") {
		return nil, fmt.Errorf("the requested Guest version has no public release")
	}
	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%w: GitHub returned HTTP %d", ErrGuestCatalogUnavailable, response.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, limit+1))
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrGuestCatalogUnavailable, err)
	}
	if int64(len(data)) > limit {
		return nil, fmt.Errorf("official Guest release metadata exceeds its allowed size")
	}
	return data, nil
}
