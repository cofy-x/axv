package hostexec

import (
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
)

func TestShellEnvConfigAndDarwinPermissions(t *testing.T) {
	darwin := shellEnvConfig("darwin")
	if !strings.Contains(darwin, "/opt/homebrew/bin") || !strings.Contains(darwin, `LANG="en_US.UTF-8"`) {
		t.Fatalf("unexpected darwin shell env: %s", darwin)
	}
	linux := shellEnvConfig("linux")
	if !strings.Contains(linux, `LANG="C.UTF-8"`) || strings.Contains(linux, "/opt/homebrew/bin") {
		t.Fatalf("unexpected linux shell env: %s", linux)
	}
	perms := codexPermissions(t.TempDir(), true)
	if runtime.GOOS == "darwin" {
		if _, err := os.Stat("/Library/Developer/CommandLineTools"); err == nil && !strings.Contains(perms, `"/Library/Developer/CommandLineTools"="read"`) {
			t.Fatalf("expected macOS CLT read root in permissions: %s", perms)
		}
		if _, err := os.Stat("/opt/homebrew"); err == nil && !strings.Contains(perms, `"/opt/homebrew"="read"`) {
			t.Fatalf("expected macOS Homebrew read root in permissions: %s", perms)
		}
	}
	args := codexArgs(Invocation{ID: "x"}, t.TempDir(), "s.json", "o.json")
	if !slices.Contains(args, shellEnvConfig(runtime.GOOS)) {
		t.Fatalf("codexArgs missing platform shell env config: %v", args)
	}
}

func TestModelCatalogSymlink(t *testing.T) {
	realDir, home := t.TempDir(), t.TempDir()
	target := filepath.Join(realDir, "models_cache.json")
	payload := []byte(`{"models":[{"slug":"symlink-model","visibility":"list"}]}`)
	if err := os.WriteFile(target, payload, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, filepath.Join(home, "models_cache.json")); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CODEX_HOME", home)
	got := ModelCatalog(t.Context(), t.TempDir())
	if string(got) != string(payload) {
		t.Fatalf("ModelCatalog symlink = %q, want %q", got, payload)
	}
}

func TestNormalizeCheckOutputStripsVolatileTokens(t *testing.T) {
	a := NormalizeCheckOutput([]byte("\x1b[31mFAIL\x1b[0m 2026-12-29T08:00:01Z test_x (0.42s) at 0x1a2b3c\n"))
	b := NormalizeCheckOutput([]byte("FAIL 2026-12-29T08:00:09Z test_x (1.95s)   at 0xdeadbeef"))
	if a != b {
		t.Fatalf("expected identical normalized output:\n  a=%q\n  b=%q", a, b)
	}
}
