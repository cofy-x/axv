package cli

import (
	"testing"

	"github.com/cofy-x/axv/apps/server/internal/codex/runtimepkg"
)

func TestCodexArchiveLookupKeepsCanonicalCacheIDsAndArchitectureAliases(t *testing.T) {
	for _, tc := range []struct{ arch, alias, npmArch string }{
		{"amd64", "x86_64", "x64"}, {"arm64", "aarch64", "arm64"},
	} {
		id := "codex-" + tc.arch
		archive, ok := cacheArtifact(id)
		if !ok || archive.ID != id || archive.Validate() != nil || archive.MaxBytes != archive.Bytes || archive.Bytes == 0 {
			t.Fatalf("lookup %q = %+v, %t", id, archive, ok)
		}
		wantName := "codex-" + runtimepkg.Version + "-linux-" + tc.npmArch + ".tgz"
		if archive.Name != wantName || archive.URL != "https://registry.npmjs.org/@openai/codex/-/"+wantName {
			t.Fatalf("unexpected package location for %q: %+v", id, archive)
		}
		alias, err := runtimepkg.LinuxArchive(tc.alias)
		if err != nil || alias.ID != "codex-"+tc.alias {
			t.Fatalf("alias %q = %+v, %v", tc.alias, alias, err)
		}
		alias.ID = id
		if alias != archive {
			t.Fatalf("alias selects a different archive for %s", id)
		}
		if _, ok := cacheArtifact("codex-" + tc.alias); ok {
			t.Fatalf("alias %q became a distinct CLI cache entry", tc.alias)
		}
	}
}
