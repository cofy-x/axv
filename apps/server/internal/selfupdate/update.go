// Package selfupdate checks and installs verified AXV GitHub Releases using
// SHA-256 checksums and atomic binary replacement.
package selfupdate

import (
	"archive/tar"
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/platform/netproxy"
)

const (
	DefaultRepo     = "cofy-x/axv"
	maxAPIBytes     = 4 << 20
	maxSumsBytes    = 256 << 10
	maxArchiveBytes = 200 << 20
	maxBinaryBytes  = 200 << 20
)

var (
	semverPattern      = regexp.MustCompile(`^([0-9]+)\.([0-9]+)\.([0-9]+)(?:-rc\.([0-9]+))?$`)
	gitDescribePattern = regexp.MustCompile(`^([0-9]+)\.([0-9]+)\.([0-9]+)(?:-rc\.([0-9]+))?-([0-9]+)-g[0-9a-f]+(?:-dirty)?$`)
)

type Options struct {
	CurrentVersion string
	TargetVersion  string // optional; empty resolves highest matching release
	OS             string // defaults to runtime.GOOS
	Arch           string // defaults to runtime.GOARCH
	DestPath       string // target executable path when CheckOnly is false
	CheckOnly      bool
	APIBase        string // defaults to https://api.github.com/repos/cofy-x/axv
	DownloadBase   string // defaults to https://github.com/cofy-x/axv/releases/download
	AllowHTTP      bool   // test-only override
	HTTPClient     *http.Client
}

type Result struct {
	CurrentVersion string `json:"currentVersion"`
	TargetVersion  string `json:"targetVersion"`
	UpToDate       bool   `json:"upToDate"`
	Updated        bool   `json:"updated"`
	AssetName      string `json:"assetName"`
	DestPath       string `json:"destPath,omitempty"`
}

type releaseEntry struct {
	Tag    string `json:"tag_name"`
	Draft  bool   `json:"draft"`
	Assets []struct {
		Name string `json:"name"`
	} `json:"assets"`
}

type parsedVersion struct {
	major, minor, patch int
	stable              bool
	rc                  int
	commitsAhead        int
}

func parseVersion(raw string) (parsedVersion, bool) {
	raw = strings.TrimPrefix(strings.TrimSpace(raw), "v")
	m := semverPattern.FindStringSubmatch(raw)
	if m == nil {
		return parsedVersion{}, false
	}
	maj, _ := strconv.Atoi(m[1])
	min, _ := strconv.Atoi(m[2])
	pat, _ := strconv.Atoi(m[3])
	if m[4] == "" {
		return parsedVersion{major: maj, minor: min, patch: pat, stable: true}, true
	}
	rc, _ := strconv.Atoi(m[4])
	return parsedVersion{major: maj, minor: min, patch: pat, stable: false, rc: rc}, true
}

func parseCurrentVersion(raw string) (parsedVersion, bool) {
	if v, ok := parseVersion(raw); ok {
		return v, true
	}
	raw = strings.TrimPrefix(strings.TrimSpace(raw), "v")
	m := gitDescribePattern.FindStringSubmatch(raw)
	if m == nil {
		return parsedVersion{}, false
	}
	maj, _ := strconv.Atoi(m[1])
	min, _ := strconv.Atoi(m[2])
	pat, _ := strconv.Atoi(m[3])
	ahead, _ := strconv.Atoi(m[5])
	if m[4] == "" {
		return parsedVersion{major: maj, minor: min, patch: pat, stable: true, commitsAhead: ahead}, true
	}
	rc, _ := strconv.Atoi(m[4])
	return parsedVersion{major: maj, minor: min, patch: pat, stable: false, rc: rc, commitsAhead: ahead}, true
}

func compareVersions(a, b parsedVersion) int {
	if a.major != b.major {
		return cmpInt(a.major, b.major)
	}
	if a.minor != b.minor {
		return cmpInt(a.minor, b.minor)
	}
	if a.patch != b.patch {
		return cmpInt(a.patch, b.patch)
	}
	if a.stable != b.stable {
		if a.stable {
			return 1
		}
		return -1
	}
	if a.rc != b.rc {
		return cmpInt(a.rc, b.rc)
	}
	return cmpInt(a.commitsAhead, b.commitsAhead)
}

func cmpInt(a, b int) int {
	if a < b {
		return -1
	}
	if a > b {
		return 1
	}
	return 0
}

func defaultClient(allowHTTP bool) *http.Client {
	return &http.Client{
		Timeout: 10 * time.Minute,
		Transport: &http.Transport{
			Proxy:                 netproxy.ProxyFunc(""),
			DialContext:           (&net.Dialer{Timeout: 15 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
			TLSHandshakeTimeout:   15 * time.Second,
			ResponseHeaderTimeout: 30 * time.Second,
		},
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 5 {
				return fmt.Errorf("too many redirects")
			}
			if !allowHTTP && req.URL.Scheme != "https" {
				return fmt.Errorf("refusing non-HTTPS redirect to %s", req.URL.Scheme)
			}
			return nil
		},
	}
}

func Run(ctx context.Context, opts Options) (Result, error) {
	goos := opts.OS
	if goos == "" {
		goos = runtime.GOOS
	}
	goarch := opts.Arch
	if goarch == "" {
		goarch = runtime.GOARCH
	}
	if goos != "darwin" && goos != "linux" {
		return Result{}, fmt.Errorf("unsupported operating system %q (supported: darwin, linux)", goos)
	}
	if goarch != "amd64" && goarch != "arm64" {
		return Result{}, fmt.Errorf("unsupported architecture %q (supported: amd64, arm64)", goarch)
	}
	apiBase := strings.TrimRight(opts.APIBase, "/")
	if apiBase == "" {
		apiBase = "https://api.github.com/repos/" + DefaultRepo
	}
	downloadBase := strings.TrimRight(opts.DownloadBase, "/")
	if downloadBase == "" {
		downloadBase = "https://github.com/" + DefaultRepo + "/releases/download"
	}
	client := opts.HTTPClient
	if client == nil {
		client = defaultClient(opts.AllowHTTP)
	}

	target := strings.TrimPrefix(strings.TrimSpace(opts.TargetVersion), "v")
	if target == "" {
		var err error
		target, err = resolveLatest(ctx, client, apiBase, goos, goarch, opts.AllowHTTP)
		if err != nil {
			return Result{}, err
		}
	} else if _, ok := parseVersion(target); !ok {
		return Result{}, fmt.Errorf("invalid release version %q", opts.TargetVersion)
	}

	bundle := fmt.Sprintf("axv_%s_%s_%s", target, goos, goarch)
	asset := bundle + ".tar.gz"
	current := strings.TrimPrefix(strings.TrimSpace(opts.CurrentVersion), "v")
	upToDate := current == target
	if curV, okCur := parseCurrentVersion(current); okCur {
		if tgtV, okTgt := parseVersion(target); okTgt {
			upToDate = compareVersions(curV, tgtV) >= 0 && opts.TargetVersion == ""
		}
	}

	res := Result{
		CurrentVersion: opts.CurrentVersion,
		TargetVersion:  target,
		UpToDate:       upToDate,
		AssetName:      asset,
		DestPath:       opts.DestPath,
	}
	if opts.CheckOnly || (upToDate && opts.TargetVersion == "") {
		return res, nil
	}
	if opts.DestPath == "" {
		return Result{}, fmt.Errorf("destination binary path is required")
	}

	tag := "v" + target
	sumsURL := fmt.Sprintf("%s/%s/SHA256SUMS", downloadBase, tag)
	archiveURL := fmt.Sprintf("%s/%s/%s", downloadBase, tag, asset)

	sumsData, err := fetchBytes(ctx, client, sumsURL, maxSumsBytes, opts.AllowHTTP)
	if err != nil {
		return Result{}, fmt.Errorf("download SHA256SUMS: %w", err)
	}
	expectedSum, err := lookupChecksum(sumsData, asset)
	if err != nil {
		return Result{}, err
	}
	archiveData, err := fetchBytes(ctx, client, archiveURL, maxArchiveBytes, opts.AllowHTTP)
	if err != nil {
		return Result{}, fmt.Errorf("download %s: %w", asset, err)
	}
	actualBytes := sha256.Sum256(archiveData)
	actualSum := hex.EncodeToString(actualBytes[:])
	if !strings.EqualFold(actualSum, expectedSum) {
		return Result{}, fmt.Errorf("SHA-256 checksum mismatch for %s: expected %s, got %s", asset, expectedSum, actualSum)
	}

	binBytes, err := extractBinary(archiveData, bundle+"/axv")
	if err != nil {
		return Result{}, err
	}
	if err := atomicInstall(opts.DestPath, binBytes); err != nil {
		return Result{}, err
	}
	res.Updated = true
	return res, nil
}

func resolveLatest(ctx context.Context, client *http.Client, apiBase, goos, goarch string, allowHTTP bool) (string, error) {
	var bestVer string
	var bestParsed parsedVersion
	found := false

	consider := func(entry releaseEntry) {
		if entry.Draft || !strings.HasPrefix(entry.Tag, "v") {
			return
		}
		ver := strings.TrimPrefix(entry.Tag, "v")
		parsed, ok := parseVersion(ver)
		if !ok {
			return
		}
		wantAsset := fmt.Sprintf("axv_%s_%s_%s.tar.gz", ver, goos, goarch)
		hasAsset := false
		for _, a := range entry.Assets {
			if a.Name == wantAsset {
				hasAsset = true
				break
			}
		}
		if !hasAsset {
			return
		}
		if !found || compareVersions(parsed, bestParsed) > 0 {
			found = true
			bestVer = ver
			bestParsed = parsed
		}
	}

	if body, err := fetchBytes(ctx, client, apiBase+"/releases/latest", maxAPIBytes, allowHTTP); err == nil {
		var latest releaseEntry
		if json.Unmarshal(body, &latest) == nil {
			consider(latest)
		}
	}
	if !found {
		body, err := fetchBytes(ctx, client, apiBase+"/releases?per_page=30", maxAPIBytes, allowHTTP)
		if err != nil {
			return "", fmt.Errorf("query GitHub releases: %w", err)
		}
		var entries []releaseEntry
		if err := json.Unmarshal(body, &entries); err != nil {
			return "", fmt.Errorf("decode GitHub releases: %w", err)
		}
		for _, entry := range entries {
			consider(entry)
		}
	}
	if !found {
		return "", fmt.Errorf("no published AXV release found for %s/%s", goos, goarch)
	}
	return bestVer, nil
}

func fetchBytes(ctx context.Context, client *http.Client, rawURL string, limit int64, allowHTTP bool) ([]byte, error) {
	if !allowHTTP && !strings.HasPrefix(rawURL, "https://") {
		return nil, fmt.Errorf("refusing non-HTTPS URL %q", rawURL)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "axv-selfupdate")
	res, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %d from %s", res.StatusCode, rawURL)
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > limit {
		return nil, fmt.Errorf("response from %s exceeds size limit (%d bytes)", rawURL, limit)
	}
	return data, nil
}

func lookupChecksum(sums []byte, filename string) (string, error) {
	scanner := bufio.NewScanner(bytes.NewReader(sums))
	for scanner.Scan() {
		fields := strings.Fields(scanner.Text())
		if len(fields) < 2 {
			continue
		}
		name := strings.TrimPrefix(fields[1], "*")
		if name == filename {
			sum := strings.ToLower(fields[0])
			if len(sum) != 64 {
				return "", fmt.Errorf("invalid SHA-256 entry for %s", filename)
			}
			return sum, nil
		}
	}
	return "", fmt.Errorf("%s is not listed in SHA256SUMS", filename)
}

func extractBinary(archive []byte, wantEntry string) ([]byte, error) {
	gz, err := gzip.NewReader(bytes.NewReader(archive))
	if err != nil {
		return nil, fmt.Errorf("open gzip archive: %w", err)
	}
	defer gz.Close()
	tr := tar.NewReader(gz)
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, fmt.Errorf("read tar archive: %w", err)
		}
		clean := strings.TrimPrefix(filepath.ToSlash(hdr.Name), "./")
		if clean != wantEntry {
			continue
		}
		if hdr.Typeflag != tar.TypeReg {
			return nil, fmt.Errorf("archive entry %s is not a regular file", wantEntry)
		}
		data, err := io.ReadAll(io.LimitReader(tr, maxBinaryBytes+1))
		if err != nil {
			return nil, err
		}
		if int64(len(data)) > maxBinaryBytes {
			return nil, fmt.Errorf("extracted binary exceeds size limit")
		}
		return data, nil
	}
	return nil, fmt.Errorf("archive did not contain %s", wantEntry)
}

func atomicInstall(dest string, content []byte) error {
	dir := filepath.Dir(dest)
	if err := os.MkdirAll(dir, 0755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".axv.update-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()
	if _, err := tmp.Write(content); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Chmod(0755); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpName, dest); err != nil {
		return err
	}
	cleanup = false
	return nil
}
