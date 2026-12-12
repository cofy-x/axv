package artifacts

import (
	"maps"

	"github.com/cofy-x/axv/apps/server/internal/artifactcache"
)

func WithMirrors(c Catalog, configuration string) (Catalog, error) {
	// Also validate malformed configuration when a catalog is empty.
	mirrors, err := artifactcache.ParseMirrors(configuration)
	if err != nil {
		return c, err
	}
	c.Lima, c.Ubuntu, c.AXV = maps.Clone(c.Lima), maps.Clone(c.Ubuntu), maps.Clone(c.AXV)
	for arch, a := range c.Lima {
		c.Lima[arch] = mirrors.Select(a)
	}
	for arch, a := range c.Ubuntu {
		c.Ubuntu[arch] = mirrors.Select(a)
	}
	for key, release := range c.AXV {
		release.Artifact = mirrors.Select(release.Artifact)
		c.AXV[key] = release
	}
	return c, nil
}
