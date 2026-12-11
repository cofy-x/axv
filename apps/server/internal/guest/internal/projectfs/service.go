package projectfs

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"

	"github.com/cofy-x/axv/apps/server/internal/guest/protocol"
	"github.com/cofy-x/axv/apps/server/internal/platform/httpx"
	"github.com/cofy-x/axv/apps/server/internal/platform/jsonunicode"
)

type Host interface {
	Context() context.Context
	BootID() string
	InstanceID() string
	ProjectRoot() string
	ProjectReady() error
}

type Service struct {
	host Host
	mu   sync.Mutex
}

func New(host Host) *Service {
	return &Service{host: host}
}

func (s *Service) Register(mux *http.ServeMux) {
	mux.HandleFunc("POST /v1/project-files/inspect", s.inspect)
	mux.HandleFunc("POST /v1/project-files/restore-check", s.checkRestored)
	mux.HandleFunc("POST /v1/project-files/list", s.list)
	mux.HandleFunc("POST /v1/project-files/read", s.read)
	mux.HandleFunc("POST /v1/project-files/write", s.write)
	mux.HandleFunc("POST /v1/project-files/mkdir", s.mkdir)
	mux.HandleFunc("/v1/project-preview", s.preview)
}

func respond(w http.ResponseWriter, status int, value any) {
	httpx.WriteJSON(w, status, value)
}

func fail(w http.ResponseWriter, status int, code string, err error) {
	httpx.WriteError(w, status, code, err.Error())
}

func WriteFailure(w http.ResponseWriter, err error) {
	var problem *Error
	if errors.As(err, &problem) {
		fail(w, problem.Status, problem.Code, problem)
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
func DecodeFile(w http.ResponseWriter, r *http.Request, target any, write bool) error {
	limit := int64(64 << 10)
	if write {
		limit = 8 << 20
	}
	return DecodeJSON(w, r, target, limit, write)
}

func DecodeJSON(w http.ResponseWriter, r *http.Request, target any, limit int64, write bool) error {
	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mediaType != "application/json" {
		return Problem(400, "invalid_request", "Project file requests require application/json.")
	}
	if r.URL.RawQuery != "" {
		return Problem(400, "invalid_request", "Project file requests do not accept query parameters.")
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	if err != nil {
		return Problem(400, "invalid_request", "The project file request body exceeds its limit.")
	}
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return Problem(400, "invalid_request", "Expected one JSON object.")
	}
	if !jsonunicode.Valid(data) {
		return Problem(400, "invalid_request", "Project file requests require valid Unicode without unpaired surrogates.")
	}
	d := json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	if err := d.Decode(target); err != nil {
		return Problem(400, "invalid_request", "Invalid project file request: "+err.Error())
	}
	if d.Decode(new(any)) != io.EOF {
		return Problem(400, "invalid_request", "Expected one JSON object.")
	}
	if write {
		var explicit struct {
			Content *string `json:"content"`
		}
		if err := json.Unmarshal(data, &explicit); err != nil || explicit.Content == nil {
			return Problem(400, "invalid_request", "Supply content explicitly as a JSON string; use an empty string to write an empty file.")
		}
	}
	return nil
}

func (s *Service) Open(scope protocol.ProjectFileScope, inspect bool) (*os.Root, fs.FileInfo, string, error) {
	if scope.BootID == "" || scope.InstanceID == "" || (!inspect && scope.RootIdentity == "") {
		return nil, nil, "", Problem(400, "invalid_request", "Boot, guest-service and project-root identities are required.")
	}
	if scope.BootID != s.host.BootID() {
		return nil, nil, "", Problem(409, "boot_changed", "The VM boot changed. Obtain a new project binding.")
	}
	if scope.InstanceID != s.host.InstanceID() {
		return nil, nil, "", Problem(409, "instance_changed", "The guest service changed. Obtain a new project binding.")
	}
	if err := s.host.ProjectReady(); err != nil {
		return nil, nil, "", Problem(503, "project_unavailable", err.Error())
	}
	name, err := Relative(scope.Root, true)
	if err != nil {
		return nil, nil, "", err
	}
	volumeInfo, err := os.Lstat(s.host.ProjectRoot())
	if err != nil {
		return nil, nil, "", err
	}
	if !volumeInfo.IsDir() {
		return nil, nil, "", Problem(503, "project_unavailable", "The mounted project volume is not a directory.")
	}
	volume, err := os.OpenRoot(s.host.ProjectRoot())
	if err != nil {
		return nil, nil, "", err
	}
	defer volume.Close()
	openedVolume, err := volume.Stat(".")
	if err != nil || !os.SameFile(volumeInfo, openedVolume) {
		return nil, nil, "", Problem(409, "project_changed", "The project volume changed while it was opened.")
	}
	root, info, err := Directory(volume, name)
	if err != nil {
		return nil, nil, "", err
	}
	identity, err := RootIdentity(root, info)
	if err != nil || (scope.RootIdentity != "" && scope.RootIdentity != identity) {
		root.Close()
		if err != nil {
			return nil, nil, "", err
		}
		return nil, nil, "", Problem(409, "project_changed", "The project root no longer has its registered identity.")
	}
	return root, info, identity, nil
}

func (s *Service) Verify(scope protocol.ProjectFileScope, original fs.FileInfo) error {
	root, info, _, err := s.Open(scope, false)
	if err != nil {
		return err
	}
	defer root.Close()
	if !os.SameFile(original, info) {
		return Problem(409, "project_changed", "The mounted project directory changed during this request.")
	}
	return nil
}

func (s *Service) ResolveDir(relative string) (string, error) {
	if err := s.host.ProjectReady(); err != nil {
		return "", err
	}
	if filepath.IsAbs(relative) {
		return "", fmt.Errorf("directory must be relative to the project volume")
	}
	root, err := filepath.EvalSymlinks(s.host.ProjectRoot())
	if err != nil {
		return "", err
	}
	resolved, err := filepath.EvalSymlinks(filepath.Join(root, relative))
	if err != nil {
		return "", err
	}
	rel, err := filepath.Rel(root, resolved)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("directory is outside the project volume")
	}
	dirRoot, err := os.OpenRoot(root)
	if err != nil {
		return "", err
	}
	defer dirRoot.Close()
	info, err := dirRoot.Stat(rel)
	if err != nil || !info.IsDir() {
		return "", fmt.Errorf("working directory does not exist")
	}
	return resolved, nil
}

func (s *Service) inspect(w http.ResponseWriter, r *http.Request) {
	var in protocol.ProjectFileInspectRequest
	if err := DecodeFile(w, r, &in, false); err != nil {
		WriteFailure(w, err)
		return
	}
	root, _, identity, err := s.Open(in, true)
	if err != nil {
		WriteFailure(w, err)
		return
	}
	defer root.Close()
	respond(w, 200, protocol.ProjectFileRoot{Root: in.Root, RootIdentity: identity})
}
