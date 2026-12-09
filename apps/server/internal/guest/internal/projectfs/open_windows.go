//go:build windows

package projectfs

import "os"

func FileOpen(*os.Root, string) (*os.File, error) {
	return nil, Problem(501, "unsupported", "The AXV guest file service requires Unix file access.")
}
