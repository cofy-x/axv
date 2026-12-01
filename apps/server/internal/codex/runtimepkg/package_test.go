package runtimepkg

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func archive(t *testing.T, names ...string) ([]byte, string) {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	for _, name := range names {
		body := []byte(name)
		if err := tw.WriteHeader(&tar.Header{Name: "package/vendor/aarch64-unknown-linux-musl/" + name, Typeflag: tar.TypeReg, Mode: 0755, Size: int64(len(body))}); err != nil {
			t.Fatal(err)
		}
		if _, err := tw.Write(body); err != nil {
			t.Fatal(err)
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes(), fmt.Sprintf("%x", sha256.Sum256(buf.Bytes()))
}

func TestActivateCompletePackageAndPreserveItOnFailedUpdate(t *testing.T) {
	home := t.TempDir()
	data, digest := archive(t, "bin/codex", "bin/codex-code-mode-host", "codex-resources/bwrap")
	install := func(data []byte, digest string) error {
		return Receive(t.Context(), home, "arm64", digest, bytes.NewReader(data))
	}
	if err := install(data, digest); err != nil {
		t.Fatal(err)
	}
	entry := filepath.Join(home, ".local", "bin", "codex")
	resolved, err := filepath.EvalSymlinks(entry)
	if err != nil {
		t.Fatal(err)
	}
	for _, rel := range []string{"bin/codex-code-mode-host", "codex-resources/bwrap"} {
		got, err := os.ReadFile(filepath.Join(filepath.Dir(filepath.Dir(resolved)), rel))
		if err != nil || string(got) != rel {
			t.Fatalf("missing package member %s: %v", rel, err)
		}
	}
	incomplete, incompleteSum := archive(t, "bin/codex")
	unsafe, unsafeSum := archive(t, "../../escape")
	for _, tc := range []struct {
		data []byte
		sum  string
	}{{incomplete, incompleteSum}, {unsafe, unsafeSum}, {data, incompleteSum}} {
		if err := install(tc.data, tc.sum); err == nil {
			t.Fatal("invalid update succeeded")
		}
		if got := InstalledDigest(home, entry); got != digest {
			t.Fatalf("failed update replaced active package: %q", got)
		}
	}
	if err := os.Remove(filepath.Join(filepath.Dir(resolved), "codex-code-mode-host")); err != nil {
		t.Fatal(err)
	}
	if InstalledDigest(home, entry) != "" {
		t.Fatal("incomplete runtime reported as installed")
	}
	if err := install(data, digest); err != nil {
		t.Fatal(err)
	}
	if InstalledDigest(home, entry) != digest {
		t.Fatal("repeat install did not repair the missing command runner")
	}

}
