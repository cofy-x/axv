package artifactcache

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/cofy-x/axv/apps/server/internal/platform/diagnostics"
	"github.com/cofy-x/axv/apps/server/internal/platform/filelock"
)

const Format = 1
const namespace = "artifacts/v1"

type Cache struct{ Home string }

func New(home string) (*Cache, error) {
	if !filepath.IsAbs(home) || strings.ContainsAny(home, "\x00\r\n") {
		return nil, fmt.Errorf("AXV_CACHE_HOME must be an absolute directory")
	}
	return &Cache{Home: filepath.Clean(home)}, nil
}

func (c *Cache) damaged(sum string, err error) error {
	return fmt.Errorf("cache entry %s is invalid: %w; repair explicitly with axv cache remove %s (cache: %s)", sum, err, sum, c.Home)
}

// CopyTo serializes one digest across processes, verifies it after acquiring the
// lock, then copies independent bytes into the profile's existing destination.
// source may only be supplied by a caller that matched a reviewed official digest.
func (c *Cache) CopyTo(ctx context.Context, client *http.Client, a Artifact, destination, partial, source string, progress Progress) (result Status, resultErr error) {
	logger := artifactLogger(ctx, a)
	ctx = diagnostics.Context(ctx, logger)
	logger.Info("artifact.cache.request", "profileCopy", destination != "")
	defer func() {
		if resultErr != nil {
			logger.Error("artifact.cache.failed", resultErr)
		} else {
			logger.Info("artifact.cache.complete", "state", result.State, "profileCopy", destination != "")
		}
	}()
	if err := a.Validate(); err != nil {
		return Status{}, err
	}
	r, err := c.prepare(ctx)
	if err != nil {
		return Status{}, err
	}
	defer r.Close()
	if destination != "" {
		if err := c.checkProfileDestination(destination); err != nil {
			return Status{}, err
		}
	}
	lock, _, err := acquire(ctx, r, namespace+"/locks/"+a.SHA256+".lock", true)
	if err != nil {
		return Status{}, err
	}
	defer lock.Close()
	status, payload, err := c.prepareArtifact(ctx, r, client, a, source, progress)
	if err != nil {
		return status, err
	}
	defer payload.Close()
	if destination == "" {
		return status, nil
	}
	return status, c.copyToProfile(ctx, r, payload, a, destination, partial, progress)
}

// The caller holds the digest lock until the profile copy is complete.
func (c *Cache) prepareArtifact(ctx context.Context, r *os.Root, client *http.Client, a Artifact, source string, progress Progress) (Status, *os.File, error) {
	status, payload, err := c.openCachedArtifact(ctx, r, a)
	if err != nil {
		return status, nil, err
	}
	logger := diagnostics.FromContext(ctx)
	if payload != nil {
		logger.Info("artifact.cache.hit", "bytes", status.SizeBytes)
		return status, payload, nil
	}
	logger.Info("artifact.cache.miss", "state", status.State)
	if err := populateArtifact(ctx, r, client, a, source, progress); err != nil {
		if errors.Is(err, ErrIntegrity) {
			err = c.damaged(a.SHA256, err)
		}
		return status, nil, err
	}
	status, payload, err = c.openCachedArtifact(ctx, r, a)
	if err == nil && payload == nil {
		err = fmt.Errorf("cache artifact disappeared after publication")
	}
	return status, payload, err
}

func populateArtifact(ctx context.Context, r *os.Root, client *http.Client, a Artifact, source string, progress Progress) error {
	entry, err := openDirectoryIn(r, namespace+"/sha256/"+a.SHA256, true)
	if err != nil {
		return err
	}
	defer entry.Close()
	if source == "" {
		if _, _, err := resumeDownload(entry, a, "download.part"); err != nil {
			return err
		}
	}
	if err := atomicJSON(entry, "source.json", a); err != nil {
		return err
	}
	if source != "" {
		err = copyInto(ctx, entry, source, "artifact", "download.part", a, progress)
	} else {
		err = fetchInto(ctx, client, a, entry, "artifact", "download.part", progress)
	}
	if err != nil {
		return err
	}
	f, err := entry.Open("artifact")
	if err != nil {
		return err
	}
	defer f.Close()
	if err := f.Chmod(0444); err != nil {
		return err
	}
	return f.Sync()
}

func outsideCache(cacheRoot, directory string) bool {
	rel, err := filepath.Rel(cacheRoot, directory)
	return err == nil && (rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)))
}

func (c *Cache) checkProfileDestination(destination string) error {
	if !filepath.IsAbs(destination) {
		return fmt.Errorf("profile destination must be absolute")
	}
	directory, err := resolveDirectory(filepath.Dir(destination))
	if err != nil {
		return err
	}
	cacheRoot, err := filepath.EvalSymlinks(c.Home)
	if err != nil {
		return err
	}
	if !outsideCache(cacheRoot, directory) {
		return fmt.Errorf("profile destination must be outside AXV_CACHE_HOME, including symlinked paths")
	}
	return nil
}

func (c *Cache) copyToProfile(ctx context.Context, r *os.Root, payload *os.File, a Artifact, destination, partial string, progress Progress) error {
	// Hold both directory handles through validation and copying. Reopening an
	// absolute path after validation would allow an ancestor replacement to redirect it.
	output, err := openDirectory(destination, partial)
	if err != nil {
		return err
	}
	defer output.Close()
	outputInfo, err := output.Stat(".")
	if err != nil {
		return err
	}
	namedOutput, err := os.Stat(filepath.Dir(destination))
	if err != nil || !os.SameFile(outputInfo, namedOutput) {
		return fmt.Errorf("profile output directory changed while opening")
	}
	resolvedOutput, err := filepath.EvalSymlinks(filepath.Dir(destination))
	if err != nil {
		return err
	}
	cacheInfo, err := r.Stat(".")
	if err != nil {
		return err
	}
	namedCache, err := os.Stat(c.Home)
	if err != nil || !os.SameFile(cacheInfo, namedCache) {
		return fmt.Errorf("cache directory changed during profile copy")
	}
	resolvedCache, err := filepath.EvalSymlinks(c.Home)
	if err != nil {
		return err
	}
	if !outsideCache(resolvedCache, resolvedOutput) {
		return fmt.Errorf("profile output resolves inside AXV_CACHE_HOME")
	}
	if existing, statErr := output.Lstat(filepath.Base(destination)); statErr == nil {
		if !existing.Mode().IsRegular() || !filelock.OwnedByCurrentUser(existing) || !filelock.SingleLink(existing) {
			return fmt.Errorf("existing profile artifact must be an independently owned regular file")
		}
		return verifyIn(ctx, output, filepath.Base(destination), a.SHA256, a.MaxBytes)
	} else if !os.IsNotExist(statErr) {
		return statErr
	}
	return copyFileInto(ctx, output, payload, filepath.Base(destination), filepath.Base(partial), a, progress)
}
