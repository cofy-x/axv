package guest

import (
	"errors"
	"net/http"
	"os"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/cofy-x/axv/apps/server/internal/guest/protocol"
)

func (s *service) projectGitHub(w http.ResponseWriter, r *http.Request) {
	var req protocol.ProjectGitHubRequest
	if err := decodeProjectFile(w, r, &req, false); err != nil {
		projectGitHubFailure(w, err)
		return
	}
	action := r.PathValue("action")
	if err := validateProjectGitHubRequest(action, req); err != nil {
		projectGitHubFailure(w, err)
		return
	}
	root, original, _, err := s.openProjectFiles(req.ProjectFileScope, false)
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
		payload, err = s.readProjectGitWorkspace(r.Context(), req, before.state)
	case "diff":
		payload, err = s.readProjectGitDiff(r.Context(), root, req, before.state)
	case "git":
		payload = protocol.ProjectGitHubObservation{Git: before.state, ObservedAt: time.Now().UTC().Format(time.RFC3339Nano)}
	default:
		var obs protocol.ProjectGitHubObservation
		obs, err = s.readProjectGitHub(r.Context(), req, before.state)
		obs.Git = before.state
		payload = obs
	}
	if err != nil {
		projectGitHubFailure(w, err)
		return
	}
	after, err := s.projectGitHubGitSnapshot(req.ProjectFileScope)
	if err == nil && !sameGitHubGitSnapshot(before, after) {
		err = githubGitChanged()
	}
	if err == nil {
		err = s.verifyProjectFiles(req.ProjectFileScope, original)
	}
	if err != nil {
		projectGitHubFailure(w, err)
		return
	}
	respond(w, http.StatusOK, payload)
}

func projectGitHubFailure(w http.ResponseWriter, err error) {
	var problem *projectFileError
	if !errors.As(err, &problem) {
		if errors.Is(err, os.ErrNotExist) {
			err = projectProblem(404, "not_found", "The selected file no longer exists in this project.")
		} else {
			err = projectProblem(503, "github_git_unavailable", "The project's Git metadata could not be read in its original environment.")
		}
	}
	projectFailure(w, err)
}

func validateProjectGitHubRequest(action string, req protocol.ProjectGitHubRequest) error {
	for _, value := range []string{req.Repository, req.RepositoryID, req.AccountID} {
		if !utf8.ValidString(value) || len(value) > 256 || strings.IndexFunc(value, unicode.IsControl) >= 0 {
			return projectProblem(400, "invalid_request", "GitHub selectors require bounded valid text without control characters.")
		}
	}
	for _, value := range []string{req.Path, req.DiffScope} {
		if !utf8.ValidString(value) || len(value) > 4096 || strings.IndexFunc(value, unicode.IsControl) >= 0 {
			return projectProblem(400, "invalid_request", "Git selectors require bounded valid text without control characters.")
		}
	}
	valid := false
	switch action {
	case "git", "workspace":
		valid = req.Repository == "" && req.RepositoryID == "" && req.AccountID == "" && req.Path == "" && req.DiffScope == ""
	case "review":
		valid = gitHubRemoteRepository("https://github.com/"+req.Repository) == req.Repository && req.Repository != "" && req.RepositoryID == "" && req.AccountID == "" && req.Path == "" && req.DiffScope == ""
	case "snapshot":
		valid = req.Repository == "" && req.RepositoryID != "" && req.AccountID != "" && req.Path == "" && req.DiffScope == ""
	case "diff":
		if _, err := projectRelative(req.Path, false); err != nil {
			return err
		}
		valid = req.Repository == "" && req.RepositoryID == "" && req.AccountID == "" && (req.DiffScope == "" || req.DiffScope == "unstaged" || req.DiffScope == "staged" || req.DiffScope == "untracked")
	}
	if !valid {
		return projectProblem(400, "invalid_request", "Supply valid selectors for the requested Git or GitHub action.")
	}
	return nil
}
