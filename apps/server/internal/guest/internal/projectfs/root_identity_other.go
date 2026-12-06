//go:build !linux

package projectfs

import (
	"io/fs"
	"os"
)

func RootIdentity(*os.Root, fs.FileInfo) (string, error) {
	return "", Problem(501, "unsupported", "The AXV guest file service requires Linux filesystem file handles.")
}
