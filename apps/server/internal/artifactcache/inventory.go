package artifactcache

import (
	"context"
	"encoding/hex"
	"fmt"
	"os"
	"strings"

	"github.com/cofy-x/axv/apps/server/internal/platform/filelock"
)

type Status struct {
	SHA256    string `json:"sha256"`
	State     string `json:"state"`
	Path      string `json:"path"`
	SizeBytes int64  `json:"sizeBytes,omitempty"`
	Name      string `json:"name,omitempty"`
}

func checkEntry(r *os.Root) error {
	d, err := r.Open(".")
	if err != nil {
		return err
	}
	entries, err := d.ReadDir(-1)
	d.Close()
	if err != nil {
		return err
	}
	for _, entry := range entries {
		mode := os.FileMode(0600)
		if entry.Name() == "artifact" {
			mode = 0444
		}
		switch entry.Name() {
		case "artifact", "source.json", "download.part", "download.part.json":
		default:
			if !metadataFile(entry.Name()) {
				return fmt.Errorf("unrecognized file in cache entry")
			}
		}
		f, e := checkedFile(r, entry.Name(), mode)
		if e != nil {
			return e
		}
		f.Close()
	}
	return nil
}

// openCachedArtifact returns the verified file to the caller when the entry is ready.
func (c *Cache) openCachedArtifact(ctx context.Context, r *os.Root, a Artifact) (Status, *os.File, error) {
	result := Status{SHA256: a.SHA256, State: "missing", Path: c.path(a.SHA256), Name: a.Name}
	entry, err := openDirectoryIn(r, namespace+"/sha256/"+a.SHA256, false)
	if os.IsNotExist(err) {
		return result, nil, nil
	}
	if err != nil {
		return result, nil, c.damaged(a.SHA256, err)
	}
	defer entry.Close()
	if err = checkEntry(entry); err != nil {
		return result, nil, c.damaged(a.SHA256, err)
	}
	var source Artifact
	if metadataErr := readJSON(entry, "source.json", &source); metadataErr == nil {
		if metadataErr = source.Validate(); metadataErr != nil || source.SHA256 != a.SHA256 {
			return result, nil, c.damaged(a.SHA256, fmt.Errorf("cache source metadata does not match the pinned artifact"))
		}
	} else if !os.IsNotExist(metadataErr) {
		return result, nil, c.damaged(a.SHA256, metadataErr)
	} else {
		for _, name := range []string{"artifact", "download.part"} {
			if _, existsErr := entry.Lstat(name); existsErr == nil {
				return result, nil, c.damaged(a.SHA256, fmt.Errorf("cache source metadata is missing"))
			}
		}
	}
	f, err := checkedFile(entry, "artifact", 0444)
	if os.IsNotExist(err) {
		if _, e := entry.Lstat("download.part"); e == nil {
			result.State = "partial"
		}
		return result, nil, nil
	}
	if err != nil {
		return result, nil, c.damaged(a.SHA256, err)
	}
	if err = verifyOpen(ctx, f, a.SHA256, a.MaxBytes); err != nil {
		f.Close()
		if ctx.Err() != nil {
			return result, nil, ctx.Err()
		}
		return result, nil, c.damaged(a.SHA256, err)
	}
	info, err := f.Stat()
	if err != nil {
		f.Close()
		return result, nil, err
	}
	result.State, result.SizeBytes = "ready", info.Size()
	return result, f, nil
}

func (c *Cache) statusIn(ctx context.Context, r *os.Root, a Artifact) (Status, error) {
	status, payload, err := c.openCachedArtifact(ctx, r, a)
	if payload != nil {
		payload.Close()
	}
	return status, err
}

func (c *Cache) Status(ctx context.Context, a Artifact) (Status, error) {
	if err := a.Validate(); err != nil {
		return Status{}, err
	}
	r, err := c.prepare(ctx)
	if err != nil {
		return Status{}, err
	}
	defer r.Close()
	lock, ok, err := acquire(ctx, r, namespace+"/locks/"+a.SHA256+".lock", false)
	if err != nil {
		return Status{}, err
	}
	if !ok {
		return Status{SHA256: a.SHA256, State: "in_use", Path: c.path(a.SHA256), Name: a.Name}, nil
	}
	defer lock.Close()
	return c.statusIn(ctx, r, a)
}

func (c *Cache) List(ctx context.Context) ([]Status, error) {
	r, err := c.prepare(ctx)
	if err != nil {
		return nil, err
	}
	defer r.Close()
	d, err := r.Open(namespace + "/sha256")
	if err != nil {
		return nil, err
	}
	defer d.Close()
	entries, err := d.ReadDir(-1)
	if err != nil {
		return nil, err
	}
	result := []Status{}
	for _, entry := range entries {
		sum := entry.Name()
		if !validDigest(sum) {
			return nil, fmt.Errorf("unrecognized cache entry in %s", c.Home)
		}
		lock, ok, e := acquire(ctx, r, namespace+"/locks/"+sum+".lock", false)
		if e != nil {
			return nil, e
		}
		if !ok {
			result = append(result, Status{SHA256: sum, State: "in_use", Path: c.path(sum)})
			continue
		}
		er, e := openDirectoryIn(r, namespace+"/sha256/"+sum, false)
		if e != nil {
			lock.Close()
			return nil, c.damaged(sum, e)
		}
		var a Artifact
		e = checkEntry(er)
		if e == nil {
			e = readJSON(er, "source.json", &a)
		}
		er.Close()
		if e == nil && a.SHA256 != sum {
			e = fmt.Errorf("cache metadata digest does not match its directory")
		}
		if e == nil {
			e = a.Validate()
		}
		if e != nil {
			lock.Close()
			return nil, c.damaged(sum, e)
		}
		status, e := c.statusIn(ctx, r, a)
		lock.Close()
		if e != nil {
			return nil, e
		}
		result = append(result, status)
	}
	return result, nil
}

// Remove never unlinks lock files. A busy entry remains owned by its downloader.
func (c *Cache) Remove(ctx context.Context, sum string) error {
	if !validDigest(sum) {
		return fmt.Errorf("supply the full lowercase SHA-256")
	}
	r, err := c.prepare(ctx)
	if err != nil {
		return err
	}
	defer r.Close()
	lock, ok, err := acquire(ctx, r, namespace+"/locks/"+sum+".lock", false)
	if err != nil {
		return err
	}
	if !ok {
		return fmt.Errorf("cache entry is in use; retry explicit cleanup later")
	}
	defer lock.Close()
	name := namespace + "/sha256/" + sum
	entry, err := openDirectoryIn(r, name, false)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	defer entry.Close()
	d, err := entry.Open(".")
	if err != nil {
		return err
	}
	entries, err := d.ReadDir(-1)
	d.Close()
	if err != nil {
		return err
	}
	for _, file := range entries {
		switch file.Name() {
		case "artifact", "source.json", "download.part", "download.part.json":
		default:
			if !metadataFile(file.Name()) {
				return fmt.Errorf("cache entry contains unknown files; automatic removal refused")
			}
		}
		info, e := entry.Lstat(file.Name())
		if e != nil {
			return e
		}
		if (!info.Mode().IsRegular() && info.Mode()&os.ModeSymlink == 0) || !filelock.OwnedByCurrentUser(info) {
			return fmt.Errorf("cache entry contains unowned or unsupported files; automatic removal refused")
		}
	}
	for _, file := range entries {
		if err = entry.Remove(file.Name()); err != nil {
			return err
		}
	}
	return r.Remove(name)
}

func metadataFile(name string) bool {
	suffix, ok := strings.CutPrefix(name, ".metadata-")
	if !ok || len(suffix) != 32 || suffix != strings.ToLower(suffix) {
		return false
	}
	_, err := hex.DecodeString(suffix)
	return err == nil
}
