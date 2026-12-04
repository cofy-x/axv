package guest

import (
	"io"
	"io/fs"
	"net/http"
	"os"
	"path"
	"sort"
	"strconv"

	"github.com/cofy-x/axv/apps/server/internal/guest/protocol"
)

func projectRegular(root *os.Root, name string) (*os.File, fs.FileInfo, error) {
	info, err := root.Lstat(name)
	if err != nil {
		return nil, nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, nil, projectProblem(400, "not_file", "Choose a regular project file; symbolic links and special files cannot be opened.")
	}
	file, err := projectFileOpen(root, name)
	if err != nil {
		return nil, nil, err
	}
	opened, err := file.Stat()
	if err != nil || !opened.Mode().IsRegular() || !os.SameFile(info, opened) {
		file.Close()
		return nil, nil, projectProblem(409, "file_conflict", "The project file changed while it was opened.")
	}
	return file, opened, nil
}

func projectRead(root *os.Root, name string) (protocol.ProjectFile, fs.FileInfo, error) {
	file, info, err := projectRegular(root, name)
	if err != nil {
		return protocol.ProjectFile{}, nil, err
	}
	defer file.Close()
	if info.Size() > protocol.MaxProjectFileSize {
		return protocol.ProjectFile{}, nil, projectProblem(413, "file_too_large", "Project text files are limited to one MiB.")
	}
	data, err := io.ReadAll(io.LimitReader(file, protocol.MaxProjectFileSize+1))
	if err != nil {
		return protocol.ProjectFile{}, nil, err
	}
	if len(data) > protocol.MaxProjectFileSize {
		return protocol.ProjectFile{}, nil, projectProblem(413, "file_too_large", "Project text files are limited to one MiB.")
	}
	if !projectText(data) {
		return protocol.ProjectFile{}, nil, projectProblem(415, "not_text", "Choose a UTF-8 text file.")
	}
	after, err := file.Stat()
	if err != nil {
		return protocol.ProjectFile{}, nil, err
	}
	if info.Size() != after.Size() || !info.ModTime().Equal(after.ModTime()) {
		return protocol.ProjectFile{}, nil, projectProblem(409, "file_conflict", "The project file changed while it was read.")
	}
	return protocol.ProjectFile{Path: name, Content: string(data), SHA256: projectDigest(data), Size: int64(len(data)), ModifiedAt: after.ModTime().UTC()}, after, nil
}

func (s *service) readProjectFile(w http.ResponseWriter, r *http.Request) {
	var in protocol.ProjectFileReadRequest
	if err := decodeProjectFile(w, r, &in, false); err != nil {
		projectFailure(w, err)
		return
	}
	name, err := projectRelative(in.Path, false)
	if err != nil {
		projectFailure(w, err)
		return
	}
	root, info, _, err := s.openProjectFiles(in.ProjectFileScope, false)
	if err != nil {
		projectFailure(w, err)
		return
	}
	defer root.Close()
	result, _, err := projectRead(root, name)
	if err == nil {
		err = s.verifyProjectFiles(in.ProjectFileScope, info)
	}
	if err != nil {
		projectFailure(w, err)
		return
	}
	respond(w, 200, result)
}

func projectEntry(name string, info fs.FileInfo) protocol.ProjectFileEntry {
	kind := "file"
	if info.IsDir() {
		kind = "folder"
	} else if info.Mode()&os.ModeSymlink != 0 {
		kind = "symlink"
	}
	return protocol.ProjectFileEntry{Name: path.Base(name), Path: name, Kind: kind, Size: info.Size(), ModifiedAt: info.ModTime().UTC()}
}

func (s *service) listProjectFiles(w http.ResponseWriter, r *http.Request) {
	var in protocol.ProjectFileListRequest
	if err := decodeProjectFile(w, r, &in, false); err != nil {
		projectFailure(w, err)
		return
	}
	name, err := projectRelative(in.Path, true)
	if err != nil {
		projectFailure(w, err)
		return
	}
	if in.Limit == 0 {
		in.Limit = 100
	}
	offset := 0
	if in.Cursor != "" {
		offset, err = strconv.Atoi(in.Cursor)
	}
	if err != nil || offset < 0 || offset > 10000 || in.Limit < 1 || in.Limit > 200 {
		projectFailure(w, projectProblem(400, "invalid_request", "Use a page limit of 1–200 and the returned cursor."))
		return
	}
	root, rootInfo, _, err := s.openProjectFiles(in.ProjectFileScope, false)
	if err != nil {
		projectFailure(w, err)
		return
	}
	defer root.Close()
	dir, _, err := projectDirectory(root, name)
	if err != nil {
		projectFailure(w, err)
		return
	}
	defer dir.Close()
	file, err := dir.Open(".")
	if err != nil {
		projectFailure(w, err)
		return
	}
	defer file.Close()
	entries, err := file.ReadDir(10001)
	if err != nil && err != io.EOF {
		projectFailure(w, err)
		return
	}
	result := protocol.ProjectFileListing{Entries: []protocol.ProjectFileEntry{}, Truncated: len(entries) > 10000}
	if result.Truncated {
		entries = entries[:10000]
	}
	for _, entry := range entries {
		if _, err := projectRelative(entry.Name(), false); err != nil {
			continue
		}
		info, err := entry.Info()
		if err != nil || (!info.IsDir() && !info.Mode().IsRegular() && info.Mode()&os.ModeSymlink == 0) {
			continue
		}
		result.Entries = append(result.Entries, projectEntry(path.Join(in.Path, entry.Name()), info))
	}
	sort.Slice(result.Entries, func(i, j int) bool { return result.Entries[i].Name < result.Entries[j].Name })
	if offset > len(result.Entries) {
		projectFailure(w, projectProblem(400, "invalid_cursor", "The directory changed; refresh the listing."))
		return
	}
	end := min(offset+in.Limit, len(result.Entries))
	if end < len(result.Entries) {
		result.NextCursor = strconv.Itoa(end)
	}
	result.Entries = result.Entries[offset:end]
	if err := s.verifyProjectFiles(in.ProjectFileScope, rootInfo); err != nil {
		projectFailure(w, err)
		return
	}
	respond(w, 200, result)
}
