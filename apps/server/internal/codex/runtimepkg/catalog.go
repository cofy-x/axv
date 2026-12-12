package runtimepkg

import (
	"fmt"

	"github.com/cofy-x/axv/apps/server/internal/artifactcache"
)

const Version = "0.172.0"

// LinuxArchive returns the pinned npm package for a guest architecture.
func LinuxArchive(arch string) (artifactcache.Artifact, error) {
	var sum, target string
	var size int64
	switch arch {
	case "arm64", "aarch64":
		target, sum, size = "arm64", "426f39a5b6200ae6706a137a141912c8ebbdbdfc62021999d681c1fd39928a2a", 178904250
	case "amd64", "x86_64":
		target, sum, size = "x64", "48a5ee5dba98c7745a48b8d72af84f91880fec5856269627328fd564f60d41a7", 174429086
	default:
		return artifactcache.Artifact{}, fmt.Errorf("unsupported Linux Codex architecture %q", arch)
	}
	name := "codex-" + Version + "-linux-" + target + ".tgz"
	return artifactcache.Artifact{ID: "codex-" + arch, Name: name, URL: "https://registry.npmjs.org/@openai/codex/-/" + name, SHA256: sum, Bytes: size, MaxBytes: size}, nil
}
