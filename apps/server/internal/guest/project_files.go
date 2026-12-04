package guest

import (
	"crypto/sha256"
	"encoding/hex"
	"io/fs"
	"os"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/cofy-x/axv/apps/server/internal/guest/protocol"
)

func projectRelative(value string, allowRoot bool) (string, error) {
	if value == "" && allowRoot {
		return ".", nil
	}
	if value == "." || len(value) > 4096 || !utf8.ValidString(value) || strings.ContainsAny(value, "\\\x00") || !fs.ValidPath(value) || strings.IndexFunc(value, unicode.IsControl) >= 0 {
		return "", projectProblem(400, "invalid_path", "Use a canonical relative project path.")
	}
	for _, part := range strings.Split(value, "/") {
		if part == ".axv" || strings.HasPrefix(part, ".axv-") {
			return "", projectProblem(400, "invalid_path", "AXV internal paths are reserved.")
		}
	}
	return value, nil
}

func projectDigest(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func projectText(data []byte) bool {
	return utf8.Valid(data) && strings.IndexFunc(string(data), func(r rune) bool {
		return unicode.IsControl(r) && r != '\n' && r != '\r' && r != '\t' && r != '\f'
	}) < 0
}

func projectDirectory(root *os.Root, name string) (*os.Root, fs.FileInfo, error) {
	info, err := root.Lstat(name)
	if err != nil {
		return nil, nil, err
	}
	if !info.IsDir() {
		return nil, nil, projectProblem(400, "invalid_directory", "Choose an existing directory; symbolic links are not project roots or selected directories.")
	}
	dir, err := root.OpenRoot(name)
	if err != nil {
		return nil, nil, err
	}
	opened, err := dir.Stat(".")
	if err != nil || !os.SameFile(info, opened) {
		dir.Close()
		return nil, nil, projectProblem(409, "project_changed", "The project directory changed while it was opened.")
	}
	return dir, opened, nil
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
	identity, err := projectFileRootIdentity(root, info)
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
