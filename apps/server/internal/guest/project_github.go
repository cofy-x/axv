package guest

import (
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/cofy-x/axv/apps/server/internal/guest/internal/githubread"
	"github.com/cofy-x/axv/apps/server/internal/guest/internal/projectfs"
	"github.com/cofy-x/axv/apps/server/internal/guest/protocol"
)

func (s *service) githubScopeOps() githubread.ScopeOps {
	return githubread.ScopeOps{
		ProjectRoot:    s.config.ProjectRoot,
		Open:           s.files.Open,
		Verify:         s.files.Verify,
		RestoreGitPath: s.files.RestoreGitPath,
	}
}

func (s *service) projectGitHubGit(scope protocol.ProjectFileScope) (protocol.GitHubGitState, error) {
	return githubread.ReadGitState(s.githubScopeOps(), scope)
}

func (s *service) projectGitHubGitSnapshot(scope protocol.ProjectFileScope) (githubread.GitSnapshot, error) {
	return githubread.ReadGitSnapshot(s.githubScopeOps(), scope)
}

func (s *service) projectGitHub(w http.ResponseWriter, r *http.Request) {
	var req protocol.ProjectGitHubRequest
	if err := projectfs.DecodeFile(w, r, &req, false); err != nil {
		projectGitHubFailure(w, err)
		return
	}
	action := r.PathValue("action")
	if err := validateProjectGitHubRequest(action, req); err != nil {
		projectGitHubFailure(w, err)
		return
	}
	root, original, _, err := s.files.Open(req.ProjectFileScope, false)
	if err != nil {
		projectGitHubFailure(w, err)
		return
	}
	defer root.Close()
	before, err := s.projectGitHubGitSnapshot(req.ProjectFileScope)
	if err != nil {
		projectGitHubFailure(w, err)
		return
	}
	observation := protocol.ProjectGitHubObservation{Git: before.State, ObservedAt: time.Now().UTC().Format(time.RFC3339Nano)}
	if action != "git" {
		provider := githubread.Provider{
			Ctx:                s.ctx,
			Executions:         s.executions,
			ConfigureExecution: configureExecution,
		}
		observation, err = provider.Read(r.Context(), req, before.State)
		if err != nil {
			projectGitHubFailure(w, err)
			return
		}
	}
	after, err := s.projectGitHubGitSnapshot(req.ProjectFileScope)
	if err == nil && !githubread.SameGitSnapshot(before, after) {
		err = githubread.GitChanged()
	}
	if err == nil {
		err = s.files.Verify(req.ProjectFileScope, original)
	}
	if err != nil {
		projectGitHubFailure(w, err)
		return
	}
	observation.Git = before.State
	respond(w, http.StatusOK, observation)
}

func projectGitHubFailure(w http.ResponseWriter, err error) {
	var problem *projectfs.Error
	if !errors.As(err, &problem) {
		err = projectfs.Problem(503, "github_git_unavailable", "The project's Git metadata could not be read in its original environment.")
	}
	projectfs.WriteFailure(w, err)
}

func validateProjectGitHubRequest(action string, req protocol.ProjectGitHubRequest) error {
	for _, value := range []string{req.Repository, req.RepositoryID, req.AccountID} {
		if !utf8.ValidString(value) || len(value) > 256 || strings.IndexFunc(value, unicode.IsControl) >= 0 {
			return projectfs.Problem(400, "invalid_request", "GitHub selectors require bounded valid text without control characters.")
		}
	}
	valid := false
	switch action {
	case "git":
		valid = req.Repository == "" && req.RepositoryID == "" && req.AccountID == ""
	case "review":
		valid = githubread.RemoteRepository("https://github.com/"+req.Repository) == req.Repository && req.Repository != "" && req.RepositoryID == "" && req.AccountID == ""
	case "snapshot":
		valid = req.Repository == "" && req.RepositoryID != "" && req.AccountID != ""
	}
	if !valid {
		return projectfs.Problem(400, "invalid_request", "Supply only the repository selector for review, the reviewed repository/account IDs for snapshot, or no selectors for Git metadata.")
	}
	return nil
}
