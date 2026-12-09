package guest

import (
	"errors"
	"net/http"
	"os"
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
	var payload any
	switch action {
	case "workspace":
		provider := githubread.Provider{
			ProjectRoot:        s.config.ProjectRoot,
			Ctx:                s.ctx,
			Executions:         s.executions,
			ConfigureExecution: configureExecution,
		}
		payload, err = provider.ReadWorkspace(r.Context(), req, before.State)
	case "diff":
		provider := githubread.Provider{
			ProjectRoot:        s.config.ProjectRoot,
			Ctx:                s.ctx,
			Executions:         s.executions,
			ConfigureExecution: configureExecution,
		}
		payload, err = provider.ReadDiff(r.Context(), root, req, before.State)
	case "git":
		payload = protocol.ProjectGitHubObservation{Git: before.State, ObservedAt: time.Now().UTC().Format(time.RFC3339Nano)}
	default:
		provider := githubread.Provider{
			ProjectRoot:        s.config.ProjectRoot,
			Ctx:                s.ctx,
			Executions:         s.executions,
			ConfigureExecution: configureExecution,
		}
		var obs protocol.ProjectGitHubObservation
		obs, err = provider.Read(r.Context(), req, before.State)
		obs.Git = before.State
		payload = obs
	}
	if err != nil {
		projectGitHubFailure(w, err)
		return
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
	respond(w, http.StatusOK, payload)
}

func projectGitHubFailure(w http.ResponseWriter, err error) {
	var problem *projectfs.Error
	if !errors.As(err, &problem) {
		if errors.Is(err, os.ErrNotExist) {
			err = projectfs.Problem(404, "not_found", "The selected file no longer exists in this project.")
		} else {
			err = projectfs.Problem(503, "github_git_unavailable", "The project's Git metadata could not be read in its original environment.")
		}
	}
	projectfs.WriteFailure(w, err)
}

func validateProjectGitHubRequest(action string, req protocol.ProjectGitHubRequest) error {
	for _, value := range []string{req.Repository, req.RepositoryID, req.AccountID} {
		if !utf8.ValidString(value) || len(value) > 256 || strings.IndexFunc(value, unicode.IsControl) >= 0 {
			return projectfs.Problem(400, "invalid_request", "GitHub selectors require bounded valid text without control characters.")
		}
	}
	for _, value := range []string{req.Path, req.DiffScope} {
		if !utf8.ValidString(value) || len(value) > 4096 || strings.IndexFunc(value, unicode.IsControl) >= 0 {
			return projectfs.Problem(400, "invalid_request", "Git selectors require bounded valid text without control characters.")
		}
	}
	valid := false
	switch action {
	case "git", "workspace":
		valid = req.Repository == "" && req.RepositoryID == "" && req.AccountID == "" && req.Path == "" && req.DiffScope == ""
	case "review":
		valid = githubread.RemoteRepository("https://github.com/"+req.Repository) == req.Repository && req.Repository != "" && req.RepositoryID == "" && req.AccountID == "" && req.Path == "" && req.DiffScope == ""
	case "snapshot":
		valid = req.Repository == "" && req.RepositoryID != "" && req.AccountID != "" && req.Path == "" && req.DiffScope == ""
	case "diff":
		if _, err := projectfs.Relative(req.Path, false); err != nil {
			return err
		}
		valid = req.Repository == "" && req.RepositoryID == "" && req.AccountID == "" && (req.DiffScope == "" || req.DiffScope == "unstaged" || req.DiffScope == "staged" || req.DiffScope == "untracked")
	}
	if !valid {
		return projectfs.Problem(400, "invalid_request", "Supply valid selectors for the requested Git or GitHub action.")
	}
	return nil
}
