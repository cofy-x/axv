package projectfs

import (
	"io"
	"io/fs"
	"net/http"
	"os"
	"path"
	"sort"
	"strconv"
	"strings"

	"github.com/cofy-x/axv/apps/server/internal/guest/protocol"
)

func projectRead(root *os.Root, name string) (protocol.ProjectFile, fs.FileInfo, error) {
	file, info, err := Regular(root, name)
	if err != nil {
		return protocol.ProjectFile{}, nil, err
	}
	defer file.Close()
	if info.Size() > protocol.MaxProjectFileSize {
		return protocol.ProjectFile{}, nil, Problem(413, "file_too_large", "Project text files are limited to one MiB.")
	}
	data, err := io.ReadAll(io.LimitReader(file, protocol.MaxProjectFileSize+1))
	if err != nil {
		return protocol.ProjectFile{}, nil, err
	}
	if len(data) > protocol.MaxProjectFileSize {
		return protocol.ProjectFile{}, nil, Problem(413, "file_too_large", "Project text files are limited to one MiB.")
	}
	if !Text(data) {
		return protocol.ProjectFile{}, nil, Problem(415, "not_text", "Choose a UTF-8 text file.")
	}
	after, err := file.Stat()
	if err != nil {
		return protocol.ProjectFile{}, nil, err
	}
	if info.Size() != after.Size() || !info.ModTime().Equal(after.ModTime()) {
		return protocol.ProjectFile{}, nil, Problem(409, "file_conflict", "The project file changed while it was read.")
	}
	return protocol.ProjectFile{Path: name, Content: string(data), SHA256: Digest(data), Size: int64(len(data)), ModifiedAt: after.ModTime().UTC()}, after, nil
}

func (s *Service) read(w http.ResponseWriter, r *http.Request) {
	var in protocol.ProjectFileReadRequest
	if err := DecodeFile(w, r, &in, false); err != nil {
		WriteFailure(w, err)
		return
	}
	name, err := Relative(in.Path, false)
	if err != nil {
		WriteFailure(w, err)
		return
	}
	root, info, _, err := s.Open(in.ProjectFileScope, false)
	if err != nil {
		WriteFailure(w, err)
		return
	}
	defer root.Close()
	result, _, err := projectRead(root, name)
	if err == nil {
		err = s.Verify(in.ProjectFileScope, info)
	}
	if err != nil {
		WriteFailure(w, err)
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

func (s *Service) list(w http.ResponseWriter, r *http.Request) {
	var in protocol.ProjectFileListRequest
	if err := DecodeFile(w, r, &in, false); err != nil {
		WriteFailure(w, err)
		return
	}
	name, err := Relative(in.Path, true)
	if err != nil {
		WriteFailure(w, err)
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
		WriteFailure(w, Problem(400, "invalid_request", "Use a page limit of 1–200 and the returned cursor."))
		return
	}
	root, rootInfo, _, err := s.Open(in.ProjectFileScope, false)
	if err != nil {
		WriteFailure(w, err)
		return
	}
	defer root.Close()
	dir, _, err := Directory(root, name)
	if err != nil {
		WriteFailure(w, err)
		return
	}
	defer dir.Close()
	file, err := dir.Open(".")
	if err != nil {
		WriteFailure(w, err)
		return
	}
	defer file.Close()
	entries, err := file.ReadDir(10001)
	if err != nil && err != io.EOF {
		WriteFailure(w, err)
		return
	}
	result := protocol.ProjectFileListing{Entries: []protocol.ProjectFileEntry{}, Truncated: len(entries) > 10000}
	if result.Truncated {
		entries = entries[:10000]
	}
	filtered := make([]os.DirEntry, 0, len(entries))
	for _, entry := range entries {
		if _, err := Relative(entry.Name(), false); err != nil {
			continue
		}
		t := entry.Type()
		if !t.IsDir() && !t.IsRegular() && t&os.ModeSymlink == 0 {
			continue
		}
		filtered = append(filtered, entry)
	}
	sort.Slice(filtered, func(i, j int) bool {
		iDir := filtered[i].Type().IsDir()
		jDir := filtered[j].Type().IsDir()
		if iDir != jDir {
			return iDir
		}
		iLower := strings.ToLower(filtered[i].Name())
		jLower := strings.ToLower(filtered[j].Name())
		if iLower != jLower {
			return iLower < jLower
		}
		return filtered[i].Name() < filtered[j].Name()
	})
	if offset > len(filtered) {
		WriteFailure(w, Problem(400, "invalid_cursor", "The directory changed; refresh the listing."))
		return
	}
	end := min(offset+in.Limit, len(filtered))
	if end < len(filtered) {
		result.NextCursor = strconv.Itoa(end)
	}
	for _, entry := range filtered[offset:end] {
		info, err := entry.Info()
		if err != nil || (!info.IsDir() && !info.Mode().IsRegular() && info.Mode()&os.ModeSymlink == 0) {
			continue
		}
		result.Entries = append(result.Entries, projectEntry(path.Join(in.Path, entry.Name()), info))
	}
	if err := s.Verify(in.ProjectFileScope, rootInfo); err != nil {
		WriteFailure(w, err)
		return
	}
	respond(w, 200, result)
}
