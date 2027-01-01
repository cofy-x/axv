package compute

import (
	"encoding/json"
	"path"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/cofy-x/axv/apps/server/internal/guest/protocol"
)

// Project identifies persistent project data, independently of a machine or run.
type Project struct {
	ID             string                    `json:"id"`
	HostID         string                    `json:"hostId"`
	Kind           string                    `json:"kind"`
	Name           string                    `json:"name"`
	VolumeID       string                    `json:"volumeId"`
	Root           string                    `json:"root"`
	RootIdentity   string                    `json:"rootIdentity"`
	Revision       int64                     `json:"revision"`
	CreatedAt      time.Time                 `json:"createdAt"`
	GitHubRevision int64                     `json:"githubRevision,omitempty"`
	GitHub         *ProjectGitHubAssociation `json:"github,omitempty"`
}

type RegisterProjectRequest struct {
	RequestID      string `json:"requestId"`
	VolumeID       string `json:"volumeId"`
	VolumeRevision int64  `json:"volumeRevision"`
	MachineID      string `json:"machineId"`
	Root           string `json:"root"`
	Name           string `json:"name,omitempty"`
}

// ProjectBinding fences a file operation to the environment explicitly opened
// by its caller. A fresh binding must never be substituted during retries.
type ProjectBinding struct {
	HostID          string `json:"hostId"`
	ProjectID       string `json:"projectId"`
	ProjectRevision int64  `json:"projectRevision"`
	VolumeID        string `json:"volumeId"`
	VolumeRevision  int64  `json:"volumeRevision"`
	MachineID       string `json:"machineId"`
	BootID          string `json:"bootId"`
	InstanceID      string `json:"instanceId"`
}

type ProjectBindingResult struct {
	Project Project        `json:"project"`
	Binding ProjectBinding `json:"binding"`
}

type ProjectFileRequest struct {
	Binding        ProjectBinding `json:"binding"`
	Path           string         `json:"path"`
	Cursor         string         `json:"cursor,omitempty"`
	Limit          int            `json:"limit,omitempty"`
	Content        string         `json:"content,omitempty"`
	ExpectedSHA256 *string        `json:"expectedSha256,omitempty"`
	KnownSHA256    string         `json:"knownSha256,omitempty"`
}

// Empty file contents are significant on writes. Keep them in the JSON when
// an explicit write expectation is present, while omitting write-only fields
// from read/list/directory requests.
func (r ProjectFileRequest) MarshalJSON() ([]byte, error) {
	type request ProjectFileRequest
	var content *string
	if r.ExpectedSHA256 != nil || r.Content != "" {
		content = &r.Content
	}
	return json.Marshal(struct {
		request
		Content *string `json:"content,omitempty"`
	}{request: request(r), Content: content})
}

func ValidateProjectRoot(root string) error {
	if root == "" {
		return nil
	}
	if !utf8.ValidString(root) || len(root) > 4096 || path.IsAbs(root) || path.Clean(root) != root || strings.Contains(root, "\\") || strings.IndexFunc(root, unicode.IsControl) >= 0 {
		return Problem("invalid_request", "Project roots must be canonical paths relative to the project volume.")
	}
	for _, component := range strings.Split(root, "/") {
		if component == "." || component == ".." || component == ".axv" || strings.HasPrefix(component, ".axv-") {
			return Problem("invalid_request", "Project roots cannot escape the volume or use AXV's reserved names.")
		}
	}
	return nil
}

// InitializeProjectRequest creates one new directory inside an explicitly opened
// parent project. Its request ID is the durable task submission identity.
type InitializeProjectRequest struct {
	RequestID  string         `json:"requestId"`
	Binding    ProjectBinding `json:"binding"`
	Directory  string         `json:"directory"`
	Repository string         `json:"repository,omitempty"`
	Name       string         `json:"name,omitempty"`
}

// ValidateRepositoryURL shares the private guest initializer's URL policy.
func ValidateRepositoryURL(repository string) error {
	if err := protocol.ValidateRepositoryURL(repository); err != nil {
		return Problem("invalid_request", "%v", err)
	}
	return nil
}

func ProjectInitializeSpec(r InitializeProjectRequest) (TaskSpec, error) {
	if err := ValidateRequestID(r.RequestID); err != nil {
		return TaskSpec{}, err
	}
	intent := &protocol.ProjectInitialization{Directory: r.Directory, Repository: r.Repository, Name: r.Name}
	if err := intent.Validate(); err != nil {
		return TaskSpec{}, Problem("invalid_request", "%v", err)
	}
	spec := NormalizeTaskSpec(TaskSpec{Argv: []string{}, Initialization: intent})
	return spec, ValidateInitializationTaskSpec(spec)
}

// ProjectGitHubAssociation records a reviewed integration, never credentials.
// Its revision is independent of project/file/environment revisions.
type ProjectGitHubAssociation struct {
	Repository protocol.GitHubRepository `json:"repository"`
	Account    protocol.GitHubAccount    `json:"account"`
	MachineID  string                    `json:"machineId"`
	Profile    string                    `json:"profile"`
	UpdatedAt  time.Time                 `json:"updatedAt"`
}

type ProjectGitHubState struct {
	Revision    int64                     `json:"revision"`
	Association *ProjectGitHubAssociation `json:"association,omitempty"`
}

type ProjectGitHubRequest struct {
	Binding      ProjectBinding `json:"binding"`
	Revision     int64          `json:"revision"`
	Repository   string         `json:"repository,omitempty"`
	RepositoryID string         `json:"repositoryId,omitempty"`
	AccountID    string         `json:"accountId,omitempty"`
	Path         string         `json:"path,omitempty"`
	DiffScope    string         `json:"diffScope,omitempty"`
}

type ProjectGitHubResult struct {
	Binding     ProjectBinding                    `json:"binding"`
	Revision    int64                             `json:"revision"`
	Observation protocol.ProjectGitHubObservation `json:"observation"`
}

type ProjectGitWorkspaceResult struct {
	Binding   ProjectBinding               `json:"binding"`
	Revision  int64                        `json:"revision"`
	Workspace protocol.ProjectGitWorkspace `json:"workspace"`
}

type ProjectGitDiffResult struct {
	Binding  ProjectBinding          `json:"binding"`
	Revision int64                   `json:"revision"`
	Diff     protocol.ProjectGitDiff `json:"diff"`
}

// ProjectVolumeBackup records an offline whole-volume copy. Projects retain
// their original identities as provenance, never as identities for restored work.
type ProjectVolumeBackup struct {
	HostID                string    `json:"hostId"`
	SourceVolumeID        string    `json:"sourceVolumeId"`
	SourceVolumeRevision  int64     `json:"sourceVolumeRevision"`
	SourceMachineID       string    `json:"sourceMachineId"`
	SourceMachineRevision int64     `json:"sourceMachineRevision"`
	Projects              []Project `json:"projects"`
	CreatedAt             time.Time `json:"createdAt"`
}

type BackupProjectRequest struct {
	RequestID       string `json:"requestId"`
	ProjectRevision int64  `json:"projectRevision"`
	VolumeRevision  int64  `json:"volumeRevision"`
	MachineID       string `json:"machineId"`
	MachineRevision int64  `json:"machineRevision"`
	Name            string `json:"name"`
}

type RestoreProjectVolumeRequest struct {
	RequestID string `json:"requestId"`
	Revision  int64  `json:"revision"`
	Name      string `json:"name"`
}

type BindRestoredProjectRequest struct {
	RequestID       string `json:"requestId"`
	SourceProjectID string `json:"sourceProjectId"`
	VolumeID        string `json:"volumeId"`
	VolumeRevision  int64  `json:"volumeRevision"`
	MachineID       string `json:"machineId"`
	Name            string `json:"name,omitempty"`
}

func (v Volume) IsProjectBackup() bool { return v.Backup != nil && v.RestoredFrom == "" }
