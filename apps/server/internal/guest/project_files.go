package guest

import (
	"io/fs"
	"os"

	"github.com/cofy-x/axv/apps/server/internal/guest/internal/projectfs"
	"github.com/cofy-x/axv/apps/server/internal/guest/protocol"
)

func projectRelative(value string, allowRoot bool) (string, error) {
	return projectfs.Relative(value, allowRoot)
}

func projectDigest(data []byte) string { return projectfs.Digest(data) }

func projectText(data []byte) bool { return projectfs.Text(data) }

func projectDirectory(root *os.Root, name string) (*os.Root, fs.FileInfo, error) {
	return projectfs.Directory(root, name)
}

func projectRegular(root *os.Root, name string) (*os.File, fs.FileInfo, error) {
	return projectfs.Regular(root, name)
}

func (s *service) openProjectFiles(scope protocol.ProjectFileScope, inspect bool) (*os.Root, fs.FileInfo, string, error) {
	if scope.BootID == "" || scope.InstanceID == "" || (!inspect && scope.RootIdentity == "") {
		return nil, nil, "", projectProblem(400, "invalid_request", "Boot, guest-service and project-root identities are required.")
	}
	if scope.BootID != s.bootID {
		return nil, nil, "", projectProblem(409, "boot_changed", "The VM boot changed. Obtain a new project binding.")
	}
	if scope.InstanceID != s.instanceID {
		return nil, nil, "", projectProblem(409, "instance_changed", "The guest service changed. Obtain a new project binding.")
	}
	if err := s.projectReady(); err != nil {
		return nil, nil, "", projectProblem(503, "project_unavailable", err.Error())
	}
	name, err := projectRelative(scope.Root, true)
	if err != nil {
		return nil, nil, "", err
	}
	volumeInfo, err := os.Lstat(s.config.ProjectRoot)
	if err != nil {
		return nil, nil, "", err
	}
	if !volumeInfo.IsDir() {
		return nil, nil, "", projectProblem(503, "project_unavailable", "The mounted project volume is not a directory.")
	}
	volume, err := os.OpenRoot(s.config.ProjectRoot)
	if err != nil {
		return nil, nil, "", err
	}
	defer volume.Close()
	openedVolume, err := volume.Stat(".")
	if err != nil || !os.SameFile(volumeInfo, openedVolume) {
		return nil, nil, "", projectProblem(409, "project_changed", "The project volume changed while it was opened.")
	}
	root, info, err := projectDirectory(volume, name)
	if err != nil {
		return nil, nil, "", err
	}
	identity, err := projectfs.RootIdentity(root, info)
	if err != nil || (scope.RootIdentity != "" && scope.RootIdentity != identity) {
		root.Close()
		if err != nil {
			return nil, nil, "", err
		}
		return nil, nil, "", projectProblem(409, "project_changed", "The project root no longer has its registered identity.")
	}
	return root, info, identity, nil
}

func (s *service) verifyProjectFiles(scope protocol.ProjectFileScope, original fs.FileInfo) error {
	root, info, _, err := s.openProjectFiles(scope, false)
	if err != nil {
		return err
	}
	defer root.Close()
	if !os.SameFile(original, info) {
		return projectProblem(409, "project_changed", "The mounted project directory changed during this request.")
	}
	return nil
}
