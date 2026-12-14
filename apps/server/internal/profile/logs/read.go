package logs

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/platform/filelock"
)

// Tail reads a bounded canonical log without creating or following files.
func Tail(home string, limit int64) ([]byte, error) {
	return tail(home, "daemon.log", limit)
}

// TailRole reads bounded native-supervisor stdout/stderr output for a service role.
func TailRole(home, role string, limit int64) ([]byte, error) {
	if role != "desktop" && role != "host" {
		return nil, fmt.Errorf("unknown service log role")
	}
	return tail(home, role+".log", limit)
}

func tail(home, name string, limit int64) ([]byte, error) {
	dir := filepath.Join(home, "logs")
	info, err := os.Lstat(dir)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() || !filelock.OwnedByEffectiveUser(info) || info.Mode().Perm()&0077 != 0 {
		return nil, fmt.Errorf("unsafe profile log directory")
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	opened, err := root.Stat(".")
	if err != nil {
		return nil, err
	}
	if !os.SameFile(opened, info) {
		return nil, fmt.Errorf("profile log directory changed during read")
	}
	path := name
	before, err := root.Lstat(path)
	if err != nil {
		return nil, err
	}
	if err = privateFile(before); err != nil {
		return nil, err
	}
	f, err := filelock.OpenRootNoFollow(root, path, os.O_RDONLY, 0)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	after, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if !os.SameFile(before, after) {
		return nil, errors.New("log changed during read")
	}
	start := after.Size() - limit
	if start < 0 {
		start = 0
	}
	if _, err = f.Seek(start, io.SeekStart); err != nil {
		return nil, err
	}
	b, err := io.ReadAll(io.LimitReader(f, limit))
	if start > 0 {
		if i := strings.IndexByte(string(b), '\n'); i >= 0 {
			b = b[i+1:]
		} else {
			b = nil
		}
	}
	return b, err
}

// PrepareRole validates the private log destination before a native supervisor
// receives its role-log path.
func PrepareRole(home, role string) error {
	if role != "desktop" && role != "host" {
		return fmt.Errorf("unknown service log role")
	}
	l, err := Open(home, "launcher", nil)
	if err != nil {
		return err
	}
	if l.sink == nil {
		return fmt.Errorf("private profile logging is unavailable on this platform")
	}
	root, err := os.OpenRoot(l.sink.dir)
	if err != nil {
		return err
	}
	defer root.Close()
	info, err := root.Stat(".")
	if err != nil {
		return err
	}
	if !os.SameFile(info, l.sink.identity) {
		return fmt.Errorf("profile log directory changed")
	}
	f, err := checkedFile(root, role+".log", true)
	if err != nil {
		return err
	}
	return f.Close()
}

// LimitTailLines keeps at most the last `lines` newline-delimited lines from data.
func LimitTailLines(data []byte, lines int) []byte {
	if lines <= 0 || len(data) == 0 {
		return data
	}
	trimmed := bytes.TrimRight(data, "\n")
	parts := bytes.Split(trimmed, []byte("\n"))
	if len(parts) <= lines {
		return data
	}
	out := bytes.Join(parts[len(parts)-lines:], []byte("\n"))
	return append(out, '\n')
}

// FollowFile streams trailing lines from path and follows appends across log rotation until ctx is canceled.
func FollowFile(ctx context.Context, path string, lines int, out io.Writer) error {
	f, err := os.Open(path)
	if err != nil {
		return fmt.Errorf("open log %s: %w", path, err)
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return err
	}
	start := info.Size() - (64 << 10)
	if start < 0 {
		start = 0
	}
	if _, err := f.Seek(start, io.SeekStart); err != nil {
		return err
	}
	initial, err := io.ReadAll(f)
	if err != nil {
		return err
	}
	if start > 0 {
		if idx := bytes.IndexByte(initial, '\n'); idx >= 0 {
			initial = initial[idx+1:]
		}
	}
	if len(initial) > 0 {
		if _, err := out.Write(LimitTailLines(initial, lines)); err != nil {
			return err
		}
	}
	offset := info.Size()
	ticker := time.NewTicker(250 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
			currentInfo, statErr := os.Stat(path)
			if statErr != nil {
				continue
			}
			// Handle log rotation or truncation.
			if !os.SameFile(info, currentInfo) || currentInfo.Size() < offset {
				_ = f.Close()
				reopened, openErr := os.Open(path)
				if openErr != nil {
					continue
				}
				f = reopened
				info = currentInfo
				offset = 0
			}
			if currentInfo.Size() == offset {
				continue
			}
			if _, seekErr := f.Seek(offset, io.SeekStart); seekErr != nil {
				continue
			}
			reader := bufio.NewReader(f)
			n, copyErr := io.Copy(out, reader)
			offset += n
			if copyErr != nil && copyErr != io.EOF {
				return copyErr
			}
		}
	}
}
