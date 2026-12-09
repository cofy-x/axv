//go:build !linux && !darwin

package githubread

import "os"

func projectGitHubProfileOwner(os.FileInfo) bool { return false }
