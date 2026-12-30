//go:build !linux && !darwin && !windows

package filelock

import (
	"fmt"
	"os"
)

// TryLock opens path and attempts an exclusive lock without waiting.
func TryLock(string) (*os.File, error) {
	return nil, fmt.Errorf("exclusive file locking is unavailable on this platform")
}

// TryLockFile attempts an exclusive non-blocking lock on an already open file.
func TryLockFile(*os.File) (bool, error) {
	return false, fmt.Errorf("exclusive file locking is unavailable on this platform")
}

// UnlockFile releases an advisory lock held on f.
func UnlockFile(*os.File) {}

// SingleLink reports whether info has a single link.
func SingleLink(os.FileInfo) bool { return false }

// FileIdentity returns false on unsupported platforms.
func FileIdentity(os.FileInfo) (dev, ino uint64, ok bool) { return 0, 0, false }

// OwnedByCurrentUser reports whether info is owned by the current user.
func OwnedByCurrentUser(os.FileInfo) bool { return false }

// OwnedByEffectiveUser reports whether info is owned by the effective user.
func OwnedByEffectiveUser(os.FileInfo) bool { return false }

// OpenRootNoFollow opens path inside root.
func OpenRootNoFollow(*os.Root, string, int, os.FileMode) (*os.File, error) {
	return nil, fmt.Errorf("private file opening is unsupported on this platform")
}
