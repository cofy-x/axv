//go:build linux || darwin

package guest

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/cofy-x/axv/apps/server/internal/guest/protocol"
)

const (
	githubUnixLocalSHA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	githubUnixHeadSHA  = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
)

func githubShellLiteral(value string) string {
	return "'" + strings.ReplaceAll(value, "'", "'\"'\"'") + "'"
}

func githubUnixFixture(t *testing.T, extra string) {
	t.Helper()
	repo := map[string]any{"id": "R_selected", "nameWithOwner": "octo/work", "url": "https://github.com/octo/work"}
	emptyConn := map[string]any{"totalCount": 0, "pageInfo": map[string]any{"hasNextPage": false}, "nodes": []any{}}
	check := map[string]any{
		"__typename": "CheckRun", "id": "C_local", "name": "build", "status": "COMPLETED", "conclusion": "SUCCESS",
		"url": "https://github.com/octo/work/actions/runs/123/job/456", "repository": repo,
		"checkSuite": map[string]any{"commit": map[string]any{"oid": githubUnixLocalSHA}},
	}
	payload := map[string]any{
		"data": map[string]any{
			"viewer": map[string]any{"id": "U_selected", "login": "octocat"},
			"review": map[string]any{
				"__typename": "Repository", "id": "R_selected", "nameWithOwner": "octo/work", "url": "https://github.com/octo/work",
				"localCommit": map[string]any{
					"__typename": "Commit", "oid": githubUnixLocalSHA, "repository": repo,
					"statusCheckRollup":      map[string]any{"state": "SUCCESS", "contexts": map[string]any{"totalCount": 1, "pageInfo": map[string]any{"hasNextPage": false}, "nodes": []any{check}}},
					"associatedPullRequests": emptyConn,
				},
				"branchPullRequests": emptyConn,
			},
			"selected": nil,
		},
	}
	payload["data"].(map[string]any)["selected"] = payload["data"].(map[string]any)["review"]
	encoded, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	home := filepath.Join(t.TempDir(), "home")
	if err := os.Mkdir(home, 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", home)
	for _, relative := range []string{".local/bin", ".config/axv/github"} {
		if err := os.MkdirAll(filepath.Join(home, relative), 0700); err != nil {
			t.Fatal(err)
		}
	}
	for relative, data := range map[string][]byte{
		".config/axv/github/hosts.yml": []byte("github.com:\n  user: octocat\n  oauth_token: fixture-dedicated-file-token\n  users:\n    octocat:\n      oauth_token: fixture-dedicated-file-token\n"),
		"github-response.json":         encoded,
		".local/bin/gh":                []byte("#!/bin/sh\nset -eu\ncat > /dev/null\n" + extra + "\nprintf 'HTTP/1.1 200 OK\\r\\nContent-Type: application/json\\r\\n\\r\\n'\ncat \"$HOME/github-response.json\"\n"),
	} {
		mode := os.FileMode(0600)
		if relative == ".local/bin/gh" {
			mode = 0700
		}
		if err := os.WriteFile(filepath.Join(home, relative), data, mode); err != nil {
			t.Fatal(err)
		}
	}
}

func TestProjectGitHubRouteCombinesGuestMetadataAndBoundedProviderRead(t *testing.T) {
	s, scope := githubGitFixture(t)
	githubUnixFixture(t, "")
	for _, action := range []string{"review", "snapshot"} {
		req := protocol.ProjectGitHubRequest{ProjectFileScope: scope}
		if action == "review" {
			req.Repository = "octo/work"
		} else {
			req.RepositoryID, req.AccountID = "R_selected", "U_selected"
		}
		response := projectGitHubRequest(t, s, action, req)
		var observation protocol.ProjectGitHubObservation
		if response.Code != 200 || json.Unmarshal(response.Body.Bytes(), &observation) != nil {
			t.Fatalf("%s response = %d %s", action, response.Code, response.Body)
		}
		if observation.Git.Branch != "feature/main" || observation.Git.HeadSHA != githubUnixLocalSHA || observation.Account.ID != "U_selected" || observation.Repository.ID != "R_selected" || s.tasks != nil {
			t.Fatalf("%s observation lost original Git identities or allocated task state: %+v", action, observation)
		}
		if action == "review" {
			if observation.LocalChecks != nil || len(observation.PullRequests) != 0 {
				t.Fatal("review fetched commit or pull-request checks before association")
			}
		} else if observation.LocalChecks == nil || observation.LocalChecks.SHA != observation.Git.HeadSHA {
			t.Fatal("snapshot checks lost their captured commit identity")
		}
	}
}

func TestProjectGitHubRouteRejectsMetadataOrRootReplacementDuringProviderRead(t *testing.T) {
	for _, mode := range []string{"head-changed", "head-replaced", "metadata-removed", "config-changed", "root-replaced"} {
		t.Run(mode, func(t *testing.T) {
			s, scope := githubGitFixture(t)
			root := filepath.Join(s.config.ProjectRoot, "repo")
			head := filepath.Join(root, ".git/HEAD")
			extra := ""
			code := "github_git_changed"
			switch mode {
			case "head-changed":
				extra = "printf '%s\\n' 'ref: refs/heads/other' > " + githubShellLiteral(head) + "\nprintf '%s\\n' '" + githubUnixHeadSHA + "' > " + githubShellLiteral(filepath.Join(root, ".git/refs/heads/other"))
			case "head-replaced":
				extra = "mv " + githubShellLiteral(head) + " " + githubShellLiteral(head+".old") + "\nprintf '%s\\n' 'ref: refs/heads/feature/main' > " + githubShellLiteral(head)
			case "metadata-removed":
				extra = "mv " + githubShellLiteral(filepath.Join(root, ".git")) + " " + githubShellLiteral(filepath.Join(root, "metadata.old"))
			case "config-changed":
				extra = "printf '%s\\n' '# metadata edited during network read' >> " + githubShellLiteral(filepath.Join(root, ".git/config"))
			case "root-replaced":
				extra = "mv " + githubShellLiteral(root) + " " + githubShellLiteral(root+".old") + "\nmkdir " + githubShellLiteral(root)
				code = "project_changed"
			}
			githubUnixFixture(t, extra)
			response := projectGitHubRequest(t, s, "snapshot", protocol.ProjectGitHubRequest{ProjectFileScope: scope, RepositoryID: "R_selected", AccountID: "U_selected"})
			assertProblem(t, response, 409, code)
			if strings.Contains(response.Body.String(), "headSha") || strings.Contains(response.Body.String(), "localChecks") || s.tasks != nil {
				t.Fatal("a stale provider observation was published or acquired task state")
			}
		})
	}
}
