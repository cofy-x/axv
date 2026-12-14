package artifactcache

import (
	"context"
	"fmt"
	"os"
	"path/filepath"

	"github.com/cofy-x/axv/apps/server/internal/platform/filedigest"
)

func openRegularFile(path, notRegularErr, changedErr string) (*os.File, error) {
	before, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !before.Mode().IsRegular() {
		return nil, fmt.Errorf("%s", notRegularErr)
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	after, err := f.Stat()
	if err != nil || !os.SameFile(before, after) {
		_ = f.Close()
		if err != nil {
			return nil, err
		}
		return nil, fmt.Errorf("%s", changedErr)
	}
	return f, nil
}

func openRegularInRoot(r *os.Root, name string) (*os.File, error) {
	before, err := r.Lstat(name)
	if err != nil {
		return nil, err
	}
	if !before.Mode().IsRegular() {
		return nil, fmt.Errorf("artifact must be a regular file")
	}
	f, err := r.Open(name)
	if err != nil {
		return nil, err
	}
	after, err := f.Stat()
	if err != nil || !os.SameFile(before, after) {
		_ = f.Close()
		if err != nil {
			return nil, err
		}
		return nil, fmt.Errorf("artifact changed while opening")
	}
	return f, nil
}

func VerifyFile(ctx context.Context, path, sum string, maxBytes int64) error {
	f, err := openRegularFile(
		path,
		fmt.Sprintf("artifact must be a regular file: %s", filepath.Base(path)),
		"artifact changed while opening",
	)
	if err != nil {
		return err
	}
	defer f.Close()
	return verifyOpen(ctx, f, sum, maxBytes)
}

func verifyOpen(ctx context.Context, f *os.File, sum string, maxBytes int64) error {
	info, err := f.Stat()
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Size() > maxBytes {
		return fmt.Errorf("artifact is not a bounded regular file")
	}
	actual, err := filedigest.Sum(ctx, f)
	if err != nil {
		return err
	}
	if actual != sum {
		return fmt.Errorf("%w: SHA-256 mismatch for %s; existing bytes were preserved", ErrIntegrity, filepath.Base(f.Name()))
	}
	return nil
}

func verifyIn(ctx context.Context, r *os.Root, name, sum string, limit int64) error {
	f, err := openRegularInRoot(r, name)
	if err != nil {
		return err
	}
	defer f.Close()
	return verifyOpen(ctx, f, sum, limit)
}

func openDirectory(destination, partial string) (*os.Root, error) {
	if filepath.Clean(destination) == filepath.Clean(partial) || filepath.Dir(destination) != filepath.Dir(partial) {
		return nil, fmt.Errorf("artifact staging must be beside its destination")
	}
	directory := filepath.Dir(destination)
	if err := os.MkdirAll(directory, 0700); err != nil {
		return nil, err
	}
	before, err := os.Lstat(directory)
	if err != nil {
		return nil, err
	}
	if !before.IsDir() || before.Mode()&os.ModeSymlink != 0 {
		return nil, fmt.Errorf("artifact directory must be a real directory")
	}
	r, err := os.OpenRoot(directory)
	if err != nil {
		return nil, err
	}
	after, err := r.Stat(".")
	if err != nil || !os.SameFile(before, after) {
		r.Close()
		return nil, fmt.Errorf("artifact directory changed while opening")
	}
	return r, nil
}
