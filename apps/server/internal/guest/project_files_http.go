package guest

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"syscall"

	"github.com/cofy-x/axv/apps/server/internal/guest/protocol"
	"github.com/cofy-x/axv/apps/server/internal/jsonunicode"
)

type projectFileError struct {
	status int
	code   string
	text   string
}

func (e *projectFileError) Error() string { return e.text }

func projectProblem(status int, code, text string) error {
	return &projectFileError{status: status, code: code, text: text}
}

func projectFailure(w http.ResponseWriter, err error) {
	var problem *projectFileError
	if errors.As(err, &problem) {
		fail(w, problem.status, problem.code, problem)
		return
	}
	code, status := "file_unavailable", http.StatusServiceUnavailable
	switch {
	case errors.Is(err, syscall.ENOSPC), errors.Is(err, syscall.EDQUOT):
		code, status = "disk_full", http.StatusInsufficientStorage
	case errors.Is(err, fs.ErrNotExist):
		code, status = "not_found", http.StatusNotFound
	case errors.Is(err, fs.ErrExist):
		code, status = "file_conflict", http.StatusConflict
	case errors.Is(err, fs.ErrPermission):
		code, status = "file_forbidden", http.StatusForbidden
	}
	fail(w, status, code, fmt.Errorf("project file operation failed: %w", err))
}

// JSON escaping can expand one MiB of text to six MiB. Only writes receive
// this larger envelope; the decoded content has its own one-MiB byte limit.
func decodeProjectFile(w http.ResponseWriter, r *http.Request, target any, write bool) error {
	limit := int64(64 << 10)
	if write {
		limit = 8 << 20
	}
	return decodeProjectJSON(w, r, target, limit, write)
}

func decodeProjectJSON(w http.ResponseWriter, r *http.Request, target any, limit int64, write bool) error {
	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mediaType != "application/json" {
		return projectProblem(400, "invalid_request", "Project file requests require application/json.")
	}
	if r.URL.RawQuery != "" {
		return projectProblem(400, "invalid_request", "Project file requests do not accept query parameters.")
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	if err != nil {
		return projectProblem(400, "invalid_request", "The project file request body exceeds its limit.")
	}
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return projectProblem(400, "invalid_request", "Expected one JSON object.")
	}
	if !jsonunicode.Valid(data) {
		return projectProblem(400, "invalid_request", "Project file requests require valid Unicode without unpaired surrogates.")
	}
	d := json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	if err := d.Decode(target); err != nil {
		return projectProblem(400, "invalid_request", "Invalid project file request: "+err.Error())
	}
	if d.Decode(new(any)) != io.EOF {
		return projectProblem(400, "invalid_request", "Expected one JSON object.")
	}
	if write {
		var explicit struct {
			Content *string `json:"content"`
		}
		if err := json.Unmarshal(data, &explicit); err != nil || explicit.Content == nil {
			return projectProblem(400, "invalid_request", "Supply content explicitly as a JSON string; use an empty string to write an empty file.")
		}
	}
	return nil
}

func (s *service) inspectProjectFiles(w http.ResponseWriter, r *http.Request) {
	var in protocol.ProjectFileInspectRequest
	if err := decodeProjectFile(w, r, &in, false); err != nil {
		projectFailure(w, err)
		return
	}
	root, _, identity, err := s.openProjectFiles(in, true)
	if err != nil {
		projectFailure(w, err)
		return
	}
	defer root.Close()
	respond(w, 200, protocol.ProjectFileRoot{Root: in.Root, RootIdentity: identity})
}
