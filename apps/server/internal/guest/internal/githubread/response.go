package githubread

import (
	"bytes"
	"encoding/json"
	"io"
	"net/url"
	"reflect"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/guest/internal/projectfs"
	"github.com/cofy-x/axv/apps/server/internal/guest/protocol"
	"github.com/cofy-x/axv/apps/server/internal/platform/jsonunicode"
)

const (
	projectGitHubPRLimit      = 10
	projectGitHubContextLimit = 50
)

var (
	projectGitHubEnum      = regexp.MustCompile(`^[A-Z][A-Z_]{0,63}$`)
	projectGitHubCheckPath = regexp.MustCompile(`^/(actions/runs/[1-9][0-9]*(/(job|attempts)/[1-9][0-9]*)?|runs/[1-9][0-9]*|pull/[1-9][0-9]*/checks)$`)
)

type projectGitHubRepositoryNode struct {
	Type string `json:"__typename"`
	protocol.GitHubRepository
	LocalCommit        *projectGitHubCommit       `json:"localCommit"`
	BranchPullRequests *projectGitHubPRConnection `json:"branchPullRequests"`
}

type projectGitHubCommit struct {
	Type                   string                     `json:"__typename"`
	OID                    string                     `json:"oid"`
	Repository             *protocol.GitHubRepository `json:"repository"`
	Rollup                 json.RawMessage            `json:"statusCheckRollup"`
	AssociatedPullRequests *projectGitHubPRConnection `json:"associatedPullRequests"`
}

type projectGitHubPage struct {
	HasNextPage *bool `json:"hasNextPage"`
}

type projectGitHubPRConnection struct {
	TotalCount *int               `json:"totalCount"`
	PageInfo   *projectGitHubPage `json:"pageInfo"`
	Nodes      []*projectGitHubPR `json:"nodes"`
}

type projectGitHubPR struct {
	ID             string                     `json:"id"`
	Number         int                        `json:"number"`
	Title          string                     `json:"title"`
	URL            string                     `json:"url"`
	State          string                     `json:"state"`
	HeadBranch     string                     `json:"headRefName"`
	HeadSHA        string                     `json:"headRefOid"`
	Repository     *protocol.GitHubRepository `json:"repository"`
	HeadRepository *protocol.GitHubRepository `json:"headRepository"`
	HeadRef        *struct {
		Target *projectGitHubCommit `json:"target"`
	} `json:"headRef"`
	MergeCommit *projectGitHubCommit `json:"potentialMergeCommit"`
}

type projectGitHubContext struct {
	Type       string                     `json:"__typename"`
	ID         string                     `json:"id"`
	Name       string                     `json:"name"`
	Status     string                     `json:"status"`
	Conclusion string                     `json:"conclusion"`
	URL        string                     `json:"url"`
	Context    string                     `json:"context"`
	State      string                     `json:"state"`
	TargetURL  string                     `json:"targetUrl"`
	Repository *protocol.GitHubRepository `json:"repository"`
	CheckSuite *struct {
		Commit *struct {
			OID string `json:"oid"`
		} `json:"commit"`
	} `json:"checkSuite"`
	Commit *struct {
		OID        string                     `json:"oid"`
		Repository *protocol.GitHubRepository `json:"repository"`
	} `json:"commit"`
}

type projectGitHubResponse struct {
	Data *struct {
		Viewer   *protocol.GitHubAccount      `json:"viewer"`
		Review   *projectGitHubRepositoryNode `json:"review"`
		Selected *projectGitHubRepositoryNode `json:"selected"`
	} `json:"data"`
	Errors []struct {
		Type string `json:"type"`
	} `json:"errors"`
}

func parseProjectGitHub(body []byte, req protocol.ProjectGitHubRequest, git protocol.GitHubGitState) (protocol.ProjectGitHubObservation, error) {
	var empty protocol.ProjectGitHubObservation
	if len(body) > projectGitHubOutputLimit || !jsonunicode.Valid(body) {
		return empty, projectGitHubInvalid()
	}
	var response projectGitHubResponse
	d := json.NewDecoder(bytes.NewReader(body))
	if d.Decode(&response) != nil || d.Decode(new(any)) != io.EOF {
		return empty, projectGitHubInvalid()
	}
	if len(response.Errors) != 0 {
		for _, problem := range response.Errors {
			if problem.Type == "RATE_LIMITED" {
				return empty, projectGitHubHTTPError(429)
			}
			if problem.Type == "FORBIDDEN" || problem.Type == "INSUFFICIENT_SCOPES" {
				return empty, projectGitHubHTTPError(403)
			}
			if problem.Type == "NOT_FOUND" {
				return empty, projectGitHubHTTPError(404)
			}
		}
		return empty, projectGitHubInvalid()
	}
	if response.Data == nil || response.Data.Viewer == nil || !projectGitHubID.MatchString(response.Data.Viewer.ID) || !projectGitHubLogin.MatchString(response.Data.Viewer.Login) {
		return empty, projectGitHubInvalid()
	}
	if req.AccountID != "" && req.AccountID != response.Data.Viewer.ID {
		return empty, projectfs.Problem(409, "github_account_changed", "The guest GitHub account changed. Review the connection again.")
	}
	repository := response.Data.Review
	if req.RepositoryID != "" {
		repository = response.Data.Selected
	}
	if repository == nil {
		return empty, projectGitHubHTTPError(404)
	}
	if repository.Type != "Repository" || !projectGitHubRepositoryValid(&repository.GitHubRepository) {
		return empty, projectGitHubInvalid()
	}
	if req.RepositoryID != "" && repository.ID != req.RepositoryID {
		return empty, projectfs.Problem(409, "github_repository_changed", "The GitHub repository identity changed. Review the connection again.")
	}
	if req.Repository != "" && !strings.EqualFold(req.Repository, repository.NameWithOwner) {
		return empty, projectGitHubInvalid()
	}
	result := protocol.ProjectGitHubObservation{
		Git: git, Account: *response.Data.Viewer, Repository: repository.GitHubRepository,
		PullRequests: []protocol.GitHubPullRequest{}, PullRequestsComplete: true,
		ObservedAt: time.Now().UTC().Format(time.RFC3339Nano),
	}
	if req.RepositoryID == "" {
		result.PullRequestsComplete = false
		return result, nil
	}
	if git.HeadSHA != "" {
		if repository.LocalCommit == nil {
			result.LocalChecks = &protocol.GitHubCheckSet{Repository: result.Repository, SHA: git.HeadSHA, State: "unavailable", Checks: []protocol.GitHubCheck{}}
			result.PullRequestsComplete = false
		} else {
			var err error
			result.LocalChecks, err = projectGitHubChecks(repository.LocalCommit, result.Repository, git.HeadSHA)
			if err != nil {
				return empty, err
			}
		}
	}
	seen := make(map[string]protocol.GitHubPullRequest)
	connections := []struct {
		value  *projectGitHubPRConnection
		branch bool
	}{}
	if git.Branch != "" && !git.Detached {
		connections = append(connections, struct {
			value  *projectGitHubPRConnection
			branch bool
		}{repository.BranchPullRequests, true})
	}
	if git.HeadSHA != "" && repository.LocalCommit != nil {
		connections = append(connections, struct {
			value  *projectGitHubPRConnection
			branch bool
		}{repository.LocalCommit.AssociatedPullRequests, false})
	}
	for _, connection := range connections {
		complete, err := projectGitHubConnection(connection.value, projectGitHubPRLimit)
		if err != nil {
			return empty, err
		}
		result.PullRequestsComplete = result.PullRequestsComplete && complete
		for _, raw := range connection.value.Nodes {
			if raw == nil {
				result.PullRequestsComplete = false
				continue
			}
			pr, err := projectGitHubPullRequest(raw)
			if err != nil {
				return empty, err
			}
			if connection.branch && pr.BaseRepository.ID != result.Repository.ID {
				return empty, projectGitHubInvalid()
			}
			if pr.BaseRepository.ID == result.Repository.ID && pr.BaseRepository.NameWithOwner != result.Repository.NameWithOwner || pr.HeadRepository.ID == result.Repository.ID && pr.HeadRepository.NameWithOwner != result.Repository.NameWithOwner {
				return empty, projectGitHubInvalid()
			}
			if connection.branch && (pr.State != "open" || pr.HeadRepository.ID != result.Repository.ID || pr.HeadBranch != git.Branch) {
				continue
			}
			if !connection.branch && pr.BaseRepository.ID != result.Repository.ID && pr.HeadRepository.ID != result.Repository.ID {
				continue
			}
			if previous, exists := seen[pr.ID]; exists {
				if !reflect.DeepEqual(previous, pr) {
					return empty, projectGitHubInvalid()
				}
				continue
			}
			seen[pr.ID] = pr
			result.PullRequests = append(result.PullRequests, pr)
		}
	}
	return result, nil
}

func projectGitHubConnection(connection *projectGitHubPRConnection, limit int) (bool, error) {
	if connection == nil || connection.TotalCount == nil || connection.PageInfo == nil || connection.PageInfo.HasNextPage == nil || connection.Nodes == nil || *connection.TotalCount < len(connection.Nodes) || len(connection.Nodes) > limit {
		return false, projectGitHubInvalid()
	}
	return !*connection.PageInfo.HasNextPage && *connection.TotalCount == len(connection.Nodes), nil
}

func projectGitHubPullRequest(raw *projectGitHubPR) (protocol.GitHubPullRequest, error) {
	var empty protocol.GitHubPullRequest
	if !projectGitHubID.MatchString(raw.ID) || raw.Number < 1 || raw.Title == "" || !projectGitHubText(raw.Title, 1024) || raw.HeadBranch == "" || !projectGitHubText(raw.HeadBranch, 1024) || !projectGitHubSHA.MatchString(raw.HeadSHA) || !projectGitHubRepositoryValid(raw.Repository) || raw.HeadRepository != nil && !projectGitHubRepositoryValid(raw.HeadRepository) {
		return empty, projectGitHubInvalid()
	}
	if raw.State != "OPEN" && raw.State != "CLOSED" && raw.State != "MERGED" || raw.URL != raw.Repository.URL+"/pull/"+strconv.Itoa(raw.Number) {
		return empty, projectGitHubInvalid()
	}
	pr := protocol.GitHubPullRequest{ID: raw.ID, Number: raw.Number, Title: raw.Title, URL: raw.URL, State: strings.ToLower(raw.State), BaseRepository: *raw.Repository, HeadBranch: raw.HeadBranch, HeadSHA: raw.HeadSHA}
	if raw.HeadRepository != nil {
		pr.HeadRepository = *raw.HeadRepository
	}
	if raw.HeadRef != nil && raw.HeadRef.Target != nil && raw.HeadRepository != nil {
		var err error
		pr.HeadChecks, err = projectGitHubChecks(raw.HeadRef.Target, pr.HeadRepository, pr.HeadSHA)
		if err != nil {
			return empty, err
		}
	}
	if raw.MergeCommit != nil {
		var err error
		pr.MergeChecks, err = projectGitHubChecks(raw.MergeCommit, pr.BaseRepository, raw.MergeCommit.OID)
		if err != nil {
			return empty, err
		}
	}
	return pr, nil
}

func projectGitHubChecks(commit *projectGitHubCommit, repository protocol.GitHubRepository, sha string) (*protocol.GitHubCheckSet, error) {
	if commit.Type != "Commit" || !projectGitHubSHA.MatchString(sha) || commit.OID != sha || !projectGitHubRepositoryValid(commit.Repository) || commit.Repository.ID != repository.ID || commit.Repository.NameWithOwner != repository.NameWithOwner || len(commit.Rollup) == 0 {
		return nil, projectGitHubInvalid()
	}
	result := &protocol.GitHubCheckSet{Repository: repository, SHA: sha, State: "none", Complete: true, Checks: []protocol.GitHubCheck{}}
	if bytes.Equal(bytes.TrimSpace(commit.Rollup), []byte("null")) {
		return result, nil
	}
	var rollup struct {
		State    string `json:"state"`
		Contexts *struct {
			TotalCount *int                    `json:"totalCount"`
			PageInfo   *projectGitHubPage      `json:"pageInfo"`
			Nodes      []*projectGitHubContext `json:"nodes"`
		} `json:"contexts"`
	}
	if json.Unmarshal(commit.Rollup, &rollup) != nil || rollup.Contexts == nil || rollup.Contexts.TotalCount == nil || rollup.Contexts.PageInfo == nil || rollup.Contexts.PageInfo.HasNextPage == nil || rollup.Contexts.Nodes == nil || len(rollup.Contexts.Nodes) > projectGitHubContextLimit || *rollup.Contexts.TotalCount < len(rollup.Contexts.Nodes) || !projectGitHubEnum.MatchString(rollup.State) {
		return nil, projectGitHubInvalid()
	}
	result.Complete = !*rollup.Contexts.PageInfo.HasNextPage && *rollup.Contexts.TotalCount == len(rollup.Contexts.Nodes)
	result.State = strings.ToLower(rollup.State)
	if !projectGitHubStatusState(rollup.State) {
		result.Complete = false
	}
	seen := make(map[string]bool)
	failed, pending := false, false
	for _, raw := range rollup.Contexts.Nodes {
		if raw == nil || !projectGitHubID.MatchString(raw.ID) || seen[raw.ID] {
			result.Complete = false
			continue
		}
		seen[raw.ID] = true
		check := protocol.GitHubCheck{}
		switch raw.Type {
		case "CheckRun":
			if !projectGitHubRepositoryValid(raw.Repository) || raw.Repository.ID != repository.ID || raw.CheckSuite == nil || raw.CheckSuite.Commit == nil || raw.CheckSuite.Commit.OID != sha || raw.Name == "" || !projectGitHubText(raw.Name, 512) || !projectGitHubEnum.MatchString(raw.Status) || raw.Conclusion != "" && !projectGitHubEnum.MatchString(raw.Conclusion) {
				return nil, projectGitHubInvalid()
			}
			check = protocol.GitHubCheck{Name: raw.Name, Source: "check-run", Status: strings.ToLower(raw.Status), Conclusion: strings.ToLower(raw.Conclusion), URL: projectGitHubSafeCheckURL(raw.URL, repository, sha)}
			switch raw.Status {
			case "QUEUED", "IN_PROGRESS", "WAITING", "REQUESTED", "PENDING":
				pending = true
			case "COMPLETED":
				switch raw.Conclusion {
				case "SUCCESS", "SKIPPED", "NEUTRAL":
				case "FAILURE", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STALE", "STARTUP_FAILURE":
					failed = true
				default:
					result.Complete = false
				}
			default:
				result.Complete = false
			}
		case "StatusContext":
			if raw.Commit == nil || !projectGitHubRepositoryValid(raw.Commit.Repository) || raw.Commit.Repository.ID != repository.ID || raw.Commit.OID != sha || raw.Context == "" || !projectGitHubText(raw.Context, 512) || !projectGitHubEnum.MatchString(raw.State) {
				return nil, projectGitHubInvalid()
			}
			check = protocol.GitHubCheck{Name: raw.Context, Source: "commit-status", Status: "completed", Conclusion: strings.ToLower(raw.State), URL: projectGitHubSafeCheckURL(raw.TargetURL, repository, sha)}
			switch raw.State {
			case "SUCCESS":
			case "ERROR", "FAILURE":
				failed = true
			case "PENDING", "EXPECTED":
				check.Status, check.Conclusion = strings.ToLower(raw.State), ""
				pending = true
			default:
				result.Complete = false
			}
		default:
			result.Complete = false
			continue
		}
		result.Checks = append(result.Checks, check)
	}
	switch {
	case !result.Complete:
		result.State = "unknown"
	case len(result.Checks) == 0:
		result.State = "none"
	case failed:
		result.State = "failure"
	case pending && result.State == "success":
		result.State = "pending"
	}
	return result, nil
}

func projectGitHubStatusState(state string) bool {
	return state == "SUCCESS" || state == "FAILURE" || state == "ERROR" || state == "EXPECTED" || state == "PENDING"
}

func projectGitHubRepositoryValid(repository *protocol.GitHubRepository) bool {
	return repository != nil && projectGitHubID.MatchString(repository.ID) && projectGitHubSlug.MatchString(repository.NameWithOwner) && repository.URL == "https://github.com/"+repository.NameWithOwner
}

func projectGitHubSafeCheckURL(raw string, repository protocol.GitHubRepository, sha string) string {
	if raw == "" || len(raw) > 2048 {
		return ""
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Host != "github.com" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.RawPath != "" || u.Opaque != "" {
		return ""
	}
	path, ok := strings.CutPrefix(u.Path, "/"+repository.NameWithOwner)
	if !ok || !projectGitHubCheckPath.MatchString(path) && path != "/commit/"+sha+"/checks" {
		return ""
	}
	return raw
}
