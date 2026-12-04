package guest

import (
	"context"
	"crypto/rand"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path"
	"strings"

	"github.com/cofy-x/axv/apps/server/internal/guest/protocol"
)

func projectVerifyParent(root *os.Root, name string, original fs.FileInfo) error {
	parent, info, err := projectDirectory(root, path.Dir(name))
	if err != nil {
		return err
	}
	defer parent.Close()
	if !os.SameFile(original, info) {
		return projectProblem(409, "file_conflict", "The destination parent changed during this request.")
	}
	return nil
}

func projectSyncDirectory(root *os.Root) error {
	file, err := root.Open(".")
	if err != nil {
		return err
	}
	defer file.Close()
	return file.Sync()
}

func (s *service) writeProjectFile(w http.ResponseWriter, r *http.Request) {
	var in protocol.ProjectFileWriteRequest
	if err := decodeProjectFile(w, r, &in, true); err != nil {
		projectFailure(w, err)
		return
	}
	if in.ExpectedSHA256 == nil || (*in.ExpectedSHA256 != "" && (len(*in.ExpectedSHA256) != 64 || strings.Trim(*in.ExpectedSHA256, "0123456789abcdef") != "")) {
		projectFailure(w, projectProblem(400, "invalid_request", "Supply expectedSha256 explicitly: an empty string to create or the reviewed file's SHA-256 to replace."))
		return
	}
	if len(in.Content) > protocol.MaxProjectFileSize {
		projectFailure(w, projectProblem(413, "file_too_large", "Project text files are limited to one MiB."))
		return
	}
	if !projectText([]byte(in.Content)) {
		projectFailure(w, projectProblem(415, "not_text", "Write UTF-8 text without binary control characters."))
		return
	}
	name, err := projectRelative(in.Path, false)
	if err != nil {
		projectFailure(w, err)
		return
	}
	s.projectFilesMu.Lock()
	defer s.projectFilesMu.Unlock()
	result, err := s.publishProjectFile(r.Context(), in, name)
	if err != nil {
		projectFailure(w, err)
		return
	}
	respond(w, 200, result)
}

func (s *service) publishProjectFile(ctx context.Context, in protocol.ProjectFileWriteRequest, name string) (protocol.ProjectFile, error) {
	if err := ctx.Err(); err != nil {
		return protocol.ProjectFile{}, err
	}
	root, rootInfo, _, err := s.openProjectFiles(in.ProjectFileScope, false)
	if err != nil {
		return protocol.ProjectFile{}, err
	}
	defer root.Close()
	parent, parentInfo, err := projectDirectory(root, path.Dir(name))
	if err != nil {
		return protocol.ProjectFile{}, err
	}
	defer parent.Close()
	base := path.Base(name)
	mode := fs.FileMode(0644)
	var reviewed fs.FileInfo
	if *in.ExpectedSHA256 == "" {
		if _, err := parent.Lstat(base); err == nil {
			return protocol.ProjectFile{}, projectProblem(409, "file_conflict", "The destination already exists; read it before replacing it.")
		} else if !errors.Is(err, fs.ErrNotExist) {
			return protocol.ProjectFile{}, err
		}
	} else {
		current, info, err := projectRead(parent, base)
		if errors.Is(err, fs.ErrNotExist) {
			return protocol.ProjectFile{}, projectProblem(409, "file_conflict", "The reviewed file no longer exists.")
		}
		if err != nil {
			return protocol.ProjectFile{}, err
		}
		if current.SHA256 != *in.ExpectedSHA256 {
			return protocol.ProjectFile{}, projectProblem(409, "file_conflict", "The project file changed since it was reviewed.")
		}
		reviewed, mode = info, info.Mode().Perm()
	}
	stage := ".axv-project-write-" + rand.Text()
	file, err := parent.OpenFile(stage, os.O_CREATE|os.O_EXCL|os.O_WRONLY, mode)
	if err != nil {
		return protocol.ProjectFile{}, err
	}
	defer parent.Remove(stage)
	if _, err = io.WriteString(file, in.Content); err == nil {
		err = file.Chmod(mode)
	}
	if err == nil {
		err = file.Sync()
	}
	var staged fs.FileInfo
	if err == nil {
		staged, err = file.Stat()
	}
	closeErr := file.Close()
	if err == nil {
		err = closeErr
	}
	if err != nil {
		return protocol.ProjectFile{}, err
	}
	if err = s.verifyProjectFiles(in.ProjectFileScope, rootInfo); err != nil {
		return protocol.ProjectFile{}, err
	}
	if err = projectVerifyParent(root, name, parentInfo); err != nil {
		return protocol.ProjectFile{}, err
	}
	if err = ctx.Err(); err != nil {
		return protocol.ProjectFile{}, err
	}
	stagedFile, stagedInfo, err := projectRead(parent, stage)
	if err != nil {
		return protocol.ProjectFile{}, err
	}
	if !os.SameFile(staged, stagedInfo) || stagedFile.SHA256 != projectDigest([]byte(in.Content)) {
		return protocol.ProjectFile{}, projectProblem(409, "file_conflict", "The staged project file changed before publication.")
	}
	if reviewed != nil {
		current, info, err := projectRead(parent, base)
		if err != nil {
			return protocol.ProjectFile{}, err
		}
		if !os.SameFile(reviewed, info) || current.SHA256 != *in.ExpectedSHA256 {
			return protocol.ProjectFile{}, projectProblem(409, "file_conflict", "The reviewed file changed before publication.")
		}
		// The final hash/identity check and rename serialize AXV writers. An
		// unrelated guest process can still write between them; this is not a
		// filesystem compare-and-swap primitive.
		err = parent.Rename(stage, base)
	} else {
		// Hard-link publication creates a new entry atomically without replacing
		// a file that appeared after the initial absence check.
		err = parent.Link(stage, base)
	}
	if err != nil {
		return protocol.ProjectFile{}, err
	}
	if reviewed == nil {
		if err = parent.Remove(stage); err != nil {
			return protocol.ProjectFile{}, err
		}
	}
	if err = projectSyncDirectory(parent); err != nil {
		return protocol.ProjectFile{}, err
	}
	if err = s.verifyProjectFiles(in.ProjectFileScope, rootInfo); err != nil {
		return protocol.ProjectFile{}, err
	}
	if err = projectVerifyParent(root, name, parentInfo); err != nil {
		return protocol.ProjectFile{}, err
	}
	result, _, err := projectRead(parent, base)
	if err == nil && result.SHA256 != projectDigest([]byte(in.Content)) {
		err = projectProblem(409, "file_conflict", "The published file changed before confirmation. Read it before retrying.")
	}
	result.Path = name
	return result, err
}

func (s *service) mkdirProjectFile(w http.ResponseWriter, r *http.Request) {
	var in protocol.ProjectFileMkdirRequest
	if err := decodeProjectFile(w, r, &in, false); err != nil {
		projectFailure(w, err)
		return
	}
	name, err := projectRelative(in.Path, false)
	if err != nil {
		projectFailure(w, err)
		return
	}
	s.projectFilesMu.Lock()
	defer s.projectFilesMu.Unlock()
	root, rootInfo, _, err := s.openProjectFiles(in.ProjectFileScope, false)
	if err != nil {
		projectFailure(w, err)
		return
	}
	defer root.Close()
	parent, parentInfo, err := projectDirectory(root, path.Dir(name))
	if err != nil {
		projectFailure(w, err)
		return
	}
	defer parent.Close()
	if err = s.verifyProjectFiles(in.ProjectFileScope, rootInfo); err == nil {
		err = projectVerifyParent(root, name, parentInfo)
	}
	if err == nil {
		err = r.Context().Err()
	}
	if err == nil {
		err = parent.Mkdir(path.Base(name), 0755)
	}
	if err == nil {
		err = projectSyncDirectory(parent)
	}
	if err == nil {
		err = s.verifyProjectFiles(in.ProjectFileScope, rootInfo)
	}
	if err == nil {
		err = projectVerifyParent(root, name, parentInfo)
	}
	if err != nil {
		projectFailure(w, err)
		return
	}
	info, err := parent.Lstat(path.Base(name))
	if err != nil {
		projectFailure(w, err)
		return
	}
	respond(w, 201, projectEntry(name, info))
}
