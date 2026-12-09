package artifactcache

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/platform/filelock"
)

func privateDirectory(info os.FileInfo) error {
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 || info.Mode().Perm() != 0700 || !filelock.OwnedByCurrentUser(info) {
		return fmt.Errorf("cache directories must be real, owned by the current user and mode 0700")
	}
	return nil
}

func openDirectoryIn(r *os.Root, name string, create bool) (*os.Root, error) {
	if create {
		if err := r.MkdirAll(name, 0700); err != nil {
			return nil, err
		}
	}
	before, err := r.Lstat(name)
	if err != nil {
		return nil, err
	}
	if err = privateDirectory(before); err != nil {
		return nil, err
	}
	child, err := r.OpenRoot(name)
	if err != nil {
		return nil, err
	}
	after, err := child.Stat(".")
	if err != nil || !os.SameFile(before, after) {
		child.Close()
		return nil, fmt.Errorf("cache directory changed while opening")
	}
	return child, nil
}

func checkedFile(r *os.Root, name string, mode os.FileMode) (*os.File, error) {
	before, err := r.Lstat(name)
	if err != nil {
		return nil, err
	}
	if !before.Mode().IsRegular() || !filelock.OwnedByCurrentUser(before) || before.Mode().Perm() != mode || !filelock.SingleLink(before) {
		return nil, fmt.Errorf("cache file must be an owned regular file with mode %04o and one link", mode)
	}
	f, err := r.Open(name)
	if err != nil {
		return nil, err
	}
	after, err := f.Stat()
	entry, ee := r.Lstat(name)
	if err != nil || ee != nil || !os.SameFile(before, after) || !os.SameFile(entry, after) {
		f.Close()
		return nil, fmt.Errorf("cache file changed while opening")
	}
	return f, nil
}

func openLock(r *os.Root, name string) (*os.File, error) {
	f, err := r.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	if os.IsExist(err) {
		before, e := r.Lstat(name)
		if e != nil {
			return nil, e
		}
		if !before.Mode().IsRegular() || before.Mode().Perm() != 0600 || !filelock.OwnedByCurrentUser(before) || !filelock.SingleLink(before) {
			return nil, fmt.Errorf("unsafe cache lock file")
		}
		f, err = r.OpenFile(name, os.O_RDWR, 0600)
		if err == nil {
			after, e := f.Stat()
			entry, ee := r.Lstat(name)
			if e != nil || ee != nil || !os.SameFile(before, after) || !os.SameFile(entry, after) {
				f.Close()
				return nil, fmt.Errorf("cache lock changed while opening")
			}
		}
	}
	return f, err
}

func acquire(ctx context.Context, r *os.Root, name string, wait bool) (*os.File, bool, error) {
	if err := ctx.Err(); err != nil {
		return nil, false, err
	}
	f, err := openLock(r, name)
	if err != nil {
		return nil, false, err
	}
	for {
		ok, e := filelock.TryLockFile(f)
		if e != nil {
			f.Close()
			return nil, false, e
		}
		if ok {
			info, statErr := f.Stat()
			entry, entryErr := r.Lstat(name)
			if statErr != nil || entryErr != nil || !entry.Mode().IsRegular() || !os.SameFile(info, entry) || !filelock.OwnedByCurrentUser(info) || !filelock.SingleLink(info) || info.Mode().Perm() != 0600 {
				f.Close()
				return nil, false, fmt.Errorf("cache lock changed while acquiring")
			}
			return f, true, nil
		}
		if !wait {
			f.Close()
			return nil, false, nil
		}
		select {
		case <-ctx.Done():
			f.Close()
			return nil, false, ctx.Err()
		case <-time.After(25 * time.Millisecond):
		}
	}
}

func (c *Cache) prepare(ctx context.Context) (*os.Root, error) {
	if err := os.MkdirAll(c.Home, 0700); err != nil {
		return nil, err
	}
	before, err := os.Lstat(c.Home)
	if err != nil {
		return nil, err
	}
	if err = privateDirectory(before); err != nil {
		return nil, fmt.Errorf("%s: %w", c.Home, err)
	}
	r, err := os.OpenRoot(c.Home)
	if err != nil {
		return nil, err
	}
	fail := func(e error) (*os.Root, error) { r.Close(); return nil, e }
	after, err := r.Stat(".")
	if err != nil || !os.SameFile(before, after) {
		return fail(fmt.Errorf("cache root changed while opening"))
	}
	lock, _, err := acquire(ctx, r, ".init.lock", true)
	if err != nil {
		return fail(err)
	}
	defer lock.Close()
	marker, err := checkedFile(r, "format.json", 0600)
	if os.IsNotExist(err) {
		d, e := r.Open(".")
		if e != nil {
			return fail(e)
		}
		entries, e := d.ReadDir(-1)
		d.Close()
		if e != nil {
			return fail(e)
		}
		for _, entry := range entries {
			if entry.Name() != ".init.lock" {
				return fail(fmt.Errorf("cache root is nonempty without an AXV format marker; choose another AXV_CACHE_HOME"))
			}
		}
		if err = atomicJSON(r, "format.json", struct {
			Version int `json:"version"`
		}{Format}); err != nil {
			return fail(err)
		}
	} else if err != nil {
		return fail(err)
	} else {
		var saved struct {
			Version int `json:"version"`
		}
		decoder := json.NewDecoder(io.LimitReader(marker, 1024))
		decoder.DisallowUnknownFields()
		err = decoder.Decode(&saved)
		if err == nil && decoder.Decode(new(any)) != io.EOF {
			err = fmt.Errorf("cache marker must contain one object")
		}
		marker.Close()
		if err != nil || saved.Version != Format {
			return fail(fmt.Errorf("unsupported or damaged AXV cache format in %s", c.Home))
		}
	}
	for _, dir := range []string{"artifacts", namespace, namespace + "/sha256", namespace + "/locks"} {
		child, e := openDirectoryIn(r, dir, true)
		if e != nil {
			return fail(e)
		}
		child.Close()
	}
	return r, nil
}

func (c *Cache) path(sum string) string {
	return filepath.Join(c.Home, namespace, "sha256", sum, "artifact")
}

func resolveDirectory(path string) (string, error) {
	ancestor := path
	for {
		info, err := os.Stat(ancestor)
		if err == nil {
			if !info.IsDir() {
				return "", fmt.Errorf("profile output parent is not a directory")
			}
			real, err := filepath.EvalSymlinks(ancestor)
			if err != nil {
				return "", err
			}
			rel, err := filepath.Rel(ancestor, path)
			if err != nil {
				return "", err
			}
			return filepath.Join(real, rel), nil
		}
		if !os.IsNotExist(err) {
			return "", err
		}
		parent := filepath.Dir(ancestor)
		if parent == ancestor {
			return "", err
		}
		ancestor = parent
	}
}
