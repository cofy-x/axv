package filelock

import (
	"errors"
	"fmt"
	"os"

	"golang.org/x/sys/windows"
)

// TryLock opens path and attempts an exclusive lock without waiting.
func TryLock(path string) (*os.File, error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err = windows.LockFileEx(windows.Handle(f.Fd()), windows.LOCKFILE_EXCLUSIVE_LOCK|windows.LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, &windows.Overlapped{}); err != nil {
		f.Close()
		return nil, fmt.Errorf("another AXV process already owns this directory: %w", err)
	}
	return f, nil
}

// TryLockFile attempts an exclusive non-blocking lock on an already open file.
func TryLockFile(f *os.File) (bool, error) {
	err := windows.LockFileEx(windows.Handle(f.Fd()), windows.LOCKFILE_EXCLUSIVE_LOCK|windows.LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, &windows.Overlapped{})
	if errors.Is(err, windows.ERROR_LOCK_VIOLATION) {
		return false, nil
	}
	return err == nil, err
}

// UnlockFile releases an advisory lock held on f.
func UnlockFile(f *os.File) {
	_ = windows.UnlockFileEx(windows.Handle(f.Fd()), 0, 1, 0, &windows.Overlapped{})
}

// SingleLink reports whether info refers to a single-link file on platforms that track link counts.
func SingleLink(os.FileInfo) bool { return true }

// FileIdentity returns false on platforms without POSIX device/inode metadata.
func FileIdentity(os.FileInfo) (dev, ino uint64, ok bool) { return 0, 0, false }

// OwnedByCurrentUser reports whether info is owned by the current user on platforms with POSIX ownership.
func OwnedByCurrentUser(os.FileInfo) bool { return true }

// OwnedByEffectiveUser reports whether info is owned by the effective user on platforms with POSIX ownership.
func OwnedByEffectiveUser(os.FileInfo) bool { return true }

// OpenRootNoFollow opens path inside root.
func OpenRootNoFollow(root *os.Root, path string, flags int, mode os.FileMode) (*os.File, error) {
	return root.OpenFile(path, flags, mode)
}
