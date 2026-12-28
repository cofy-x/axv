package selfupdate

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func buildTestTarGz(t *testing.T, entryName string, body []byte) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	if err := tw.WriteHeader(&tar.Header{
		Name:     entryName,
		Mode:     0755,
		Size:     int64(len(body)),
		Typeflag: tar.TypeReg,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := tw.Write(body); err != nil {
		t.Fatal(err)
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestRunResolvesHighestReleaseVerifiesChecksumAndInstalls(t *testing.T) {
	binaryContent := []byte("#!/bin/sh\necho axv 0.2.0\n")
	archive := buildTestTarGz(t, "axv_0.2.0_darwin_arm64/axv", binaryContent)
	sumBytes := sha256.Sum256(archive)
	checksum := hex.EncodeToString(sumBytes[:])

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/releases/latest":
			http.NotFound(w, r)
		case "/api/releases":
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"tag_name": "v0.1.0-guest.6", "draft": false, "assets": []map[string]string{{"name": "axv_guest_0.1.0-guest.6_lima_arm64.qcow2"}}},
				{"tag_name": "v0.1.0-rc.14", "draft": false, "assets": []map[string]string{{"name": "axv_0.1.0-rc.14_darwin_arm64.tar.gz"}}},
				{"tag_name": "v0.2.0", "draft": false, "assets": []map[string]string{{"name": "axv_0.2.0_darwin_arm64.tar.gz"}}},
				{"tag_name": "v0.3.0", "draft": true, "assets": []map[string]string{{"name": "axv_0.3.0_darwin_arm64.tar.gz"}}},
			})
		case "/dl/v0.2.0/SHA256SUMS":
			_, _ = w.Write([]byte(checksum + "  axv_0.2.0_darwin_arm64.tar.gz\n"))
		case "/dl/v0.2.0/axv_0.2.0_darwin_arm64.tar.gz":
			_, _ = w.Write(archive)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	dest := filepath.Join(t.TempDir(), "axv")
	checkRes, err := Run(context.Background(), Options{
		CurrentVersion: "0.1.0-rc.14",
		OS:             "darwin",
		Arch:           "arm64",
		DestPath:       dest,
		CheckOnly:      true,
		APIBase:        srv.URL + "/api",
		DownloadBase:   srv.URL + "/dl",
		AllowHTTP:      true,
		HTTPClient:     srv.Client(),
	})
	if err != nil || checkRes.TargetVersion != "0.2.0" || checkRes.UpToDate || checkRes.Updated {
		t.Fatalf("unexpected check result: %+v, err=%v", checkRes, err)
	}
	if _, err := os.Stat(dest); !os.IsNotExist(err) {
		t.Fatalf("check-only modified destination: %v", err)
	}

	res, err := Run(context.Background(), Options{
		CurrentVersion: "0.1.0-rc.14",
		OS:             "darwin",
		Arch:           "arm64",
		DestPath:       dest,
		APIBase:        srv.URL + "/api",
		DownloadBase:   srv.URL + "/dl",
		AllowHTTP:      true,
		HTTPClient:     srv.Client(),
	})
	if err != nil || !res.Updated || res.TargetVersion != "0.2.0" {
		t.Fatalf("unexpected install result: %+v, err=%v", res, err)
	}
	got, err := os.ReadFile(dest)
	if err != nil || !bytes.Equal(got, binaryContent) {
		t.Fatalf("installed content = %q, err=%v", string(got), err)
	}
}

func TestRunRejectsChecksumMismatch(t *testing.T) {
	archive := buildTestTarGz(t, "axv_0.2.0_darwin_arm64/axv", []byte("corrupted"))
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/dl/v0.2.0/SHA256SUMS":
			_, _ = w.Write([]byte(strings.Repeat("0", 64) + "  axv_0.2.0_darwin_arm64.tar.gz\n"))
		case "/dl/v0.2.0/axv_0.2.0_darwin_arm64.tar.gz":
			_, _ = w.Write(archive)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	_, err := Run(context.Background(), Options{
		CurrentVersion: "0.1.0",
		TargetVersion:  "0.2.0",
		OS:             "darwin",
		Arch:           "arm64",
		DestPath:       filepath.Join(t.TempDir(), "axv"),
		DownloadBase:   srv.URL + "/dl",
		AllowHTTP:      true,
		HTTPClient:     srv.Client(),
	})
	if err == nil || !strings.Contains(err.Error(), "checksum mismatch") {
		t.Fatalf("expected checksum mismatch error, got %v", err)
	}
}

func TestGitDescribeBuildAheadOfReleaseIsUpToDate(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/releases/latest":
			http.NotFound(w, r)
		case "/api/releases":
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"tag_name": "v0.1.0-rc.14", "draft": false, "assets": []map[string]string{{"name": "axv_0.1.0-rc.14_darwin_arm64.tar.gz"}}},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	res, err := Run(context.Background(), Options{
		CurrentVersion: "0.1.0-rc.14-11-g02d8154-dirty",
		OS:             "darwin",
		Arch:           "arm64",
		CheckOnly:      true,
		APIBase:        srv.URL + "/api",
		AllowHTTP:      true,
		HTTPClient:     srv.Client(),
	})
	if err != nil || !res.UpToDate {
		t.Fatalf("expected dev build ahead of rc.14 to be up to date, got %+v err=%v", res, err)
	}
}
