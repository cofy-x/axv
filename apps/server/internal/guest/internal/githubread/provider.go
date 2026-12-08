package githubread

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"go.yaml.in/yaml/v3"

	"github.com/cofy-x/axv/apps/server/internal/guest/internal/projectfs"
	"github.com/cofy-x/axv/apps/server/internal/guest/protocol"
	"github.com/cofy-x/axv/apps/server/internal/platform/limitedbuffer"
)

const (
	projectGitHubTimeout      = 20 * time.Second
	projectGitHubOutputLimit  = 2 << 20
	projectGitHubProfileLimit = 64 << 10
)

// The query is application-owned. All caller-derived values are JSON variables;
// neither the browser nor the repository supplies GraphQL text or CLI arguments.
// See https://docs.github.com/en/graphql/reference/commits and /checks, /pulls,
// and /repos for the selected fields and their pagination contracts.
const projectGitHubQuery = `query AXVProjectGitHub($owner: String!, $name: String!, $repositoryID: ID!, $byID: Boolean!, $sha: String!, $branch: String!, $hasCommit: Boolean!, $hasBranch: Boolean!) {
  viewer { id login }
  review: repository(owner: $owner, name: $name) @skip(if: $byID) { ...AXVRepository }
  selected: node(id: $repositoryID) @include(if: $byID) { __typename ... on Repository { ...AXVRepository } }
}
fragment AXVRepository on Repository {
  __typename id nameWithOwner url
  localCommit: object(expression: $sha) @include(if: $hasCommit) {
    __typename
    ... on Commit {
      ...AXVCommit
      associatedPullRequests(first: 10) {
        totalCount pageInfo { hasNextPage }
        nodes { ...AXVPullRequest }
      }
    }
  }
  branchPullRequests: pullRequests(first: 10, states: [OPEN], headRefName: $branch) @include(if: $hasBranch) {
    totalCount pageInfo { hasNextPage }
    nodes { ...AXVPullRequest }
  }
}
fragment AXVRepositoryIdentity on Repository { id nameWithOwner url }
fragment AXVCommit on Commit {
  __typename oid repository { ...AXVRepositoryIdentity }
  statusCheckRollup {
    state
    contexts(first: 50) {
      totalCount pageInfo { hasNextPage }
      nodes {
        __typename
        ... on CheckRun {
          id name status conclusion url: permalink
          repository { ...AXVRepositoryIdentity }
          checkSuite { commit { oid } }
        }
        ... on StatusContext {
          id context state targetUrl
          commit { oid repository { ...AXVRepositoryIdentity } }
        }
      }
    }
  }
}
fragment AXVPullRequest on PullRequest {
  id number title url state headRefName headRefOid
  repository { ...AXVRepositoryIdentity }
  headRepository { ...AXVRepositoryIdentity }
  headRef { target { __typename ... on Commit { ...AXVCommit } } }
  potentialMergeCommit { ...AXVCommit }
}`

var (
	projectGitHubSlug   = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}/[A-Za-z0-9_.-]{1,100}$`)
	projectGitHubID     = regexp.MustCompile(`^[A-Za-z0-9_+/=-]{1,256}$`)
	projectGitHubSHA    = regexp.MustCompile(`^[0-9a-f]{40}$`)
	projectGitHubSHA256 = regexp.MustCompile(`^[0-9a-f]{64}$`)
	projectGitHubLogin  = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9-]{0,99}$`)
)

type Provider struct {
	ProjectRoot        string
	Ctx                context.Context
	Executions         chan struct{}
	ConfigureExecution func(*exec.Cmd)
}

func (p Provider) Read(ctx context.Context, req protocol.ProjectGitHubRequest, git protocol.GitHubGitState) (protocol.ProjectGitHubObservation, error) {
	var empty protocol.ProjectGitHubObservation
	home, err := os.UserHomeDir()
	if err != nil || !filepath.IsAbs(home) {
		return empty, projectfs.Problem(503, "github_profile_invalid", "The guest account home is unavailable.")
	}
	cli, err := os.Stat(filepath.Join(home, ".local/bin/gh"))
	if err != nil || !cli.Mode().IsRegular() || cli.Mode().Perm()&0111 == 0 {
		return empty, projectfs.Problem(503, "github_cli_missing", "Install a reviewed GitHub CLI at ~/.local/bin/gh in this guest account.")
	}
	token, err := projectGitHubProfile(home)
	if err != nil {
		return empty, err
	}
	ctx, cancel := context.WithTimeout(ctx, projectGitHubTimeout)
	defer cancel()
	if p.Ctx != nil {
		stop := context.AfterFunc(p.Ctx, cancel)
		defer stop()
	}
	select {
	case p.Executions <- struct{}{}:
		defer func() { <-p.Executions }()
	default:
		return empty, projectfs.Problem(503, "github_busy", "Guest read capacity is full. Retry when another read finishes.")
	}
	configDir, err := projectGitHubConfig(home)
	if err != nil {
		return empty, err
	}
	defer os.RemoveAll(configDir)
	cmd, err := projectGitHubCommand(ctx, home, configDir, req, git, token)
	if err != nil {
		return empty, err
	}
	if p.ConfigureExecution != nil {
		p.ConfigureExecution(cmd)
	}
	cmd.WaitDelay = time.Second
	out := &projectGitHubOutput{buffer: limitedbuffer.Buffer{Limit: projectGitHubOutputLimit}, cancel: cancel}
	diagnostic := &projectGitHubOutput{buffer: limitedbuffer.Buffer{Limit: 16 << 10}, cancel: cancel}
	cmd.Stdout, cmd.Stderr = out, diagnostic
	runErr := cmd.Run()
	if err := os.RemoveAll(configDir); err != nil {
		return empty, projectGitHubProfileInvalid()
	}
	if out.buffer.Truncated || diagnostic.buffer.Truncated {
		return empty, projectfs.Problem(502, "github_response_invalid", "GitHub output exceeded the read limit. No partial result was accepted.")
	}
	if ctx.Err() != nil {
		return empty, projectfs.Problem(504, "github_timeout", "The GitHub read was interrupted or exceeded its deadline.")
	}
	if errors.Is(runErr, os.ErrNotExist) {
		return empty, projectfs.Problem(503, "github_cli_missing", "Install a reviewed GitHub CLI at ~/.local/bin/gh in this guest account.")
	}
	body, status, err := projectGitHubHTTP(out.buffer.Data)
	if err != nil {
		if runErr != nil {
			return empty, projectGitHubRunError(diagnostic.buffer.Data)
		}
		return empty, projectGitHubInvalid()
	}
	if status != http.StatusOK {
		return empty, projectGitHubHTTPError(status)
	}
	observation, parseErr := parseProjectGitHub(body, req, git)
	if parseErr != nil {
		return empty, parseErr
	}
	if runErr != nil {
		return empty, projectGitHubRunError(diagnostic.buffer.Data)
	}
	return observation, nil
}

type projectGitHubOutput struct {
	buffer limitedbuffer.Buffer
	cancel context.CancelFunc
}

func (w *projectGitHubOutput) Write(data []byte) (int, error) {
	n, err := w.buffer.Write(data)
	if w.buffer.Truncated {
		w.cancel()
	}
	return n, err
}

func projectGitHubProfileInvalid() error {
	return projectfs.Problem(503, "github_profile_invalid", "The dedicated guest GitHub profile must contain bounded, valid private authentication files without symbolic links.")
}

// Read one file-backed active credential through pinned directory handles.
// GH_CONFIG_DIR alone does not isolate gh's OS keyring: its keyring entries are
// shared by hostname/account across profiles. The captured token is supplied
// only through the child's environment, so gh cannot fall back to that store or
// select a replacement credential if the profile changes before launch.
func projectGitHubProfile(home string) (string, error) {
	missing := func() error {
		return projectfs.Problem(401, "github_auth_required", "Sign in using the dedicated AXV GitHub profile with --insecure-storage before connecting this repository.")
	}
	root, err := os.OpenRoot(home)
	if err != nil {
		return "", projectGitHubProfileInvalid()
	}
	defer root.Close()
	type directory struct {
		parent *os.Root
		name   string
		info   os.FileInfo
	}
	var directories []directory
	for _, name := range []string{".config", "axv", "github"} {
		next, info, err := projectfs.Directory(root, name)
		if errors.Is(err, os.ErrNotExist) {
			return "", missing()
		}
		if err != nil {
			return "", projectGitHubProfileInvalid()
		}
		defer next.Close()
		if name == "github" && (info.Mode().Perm() != 0700 || !projectGitHubProfileOwner(info)) || info.Mode()&(os.ModeSetuid|os.ModeSetgid|os.ModeSticky) != 0 {
			return "", projectGitHubProfileInvalid()
		}
		directories = append(directories, directory{root, name, info})
		root = next
	}
	file, info, err := projectfs.Regular(root, "hosts.yml")
	if errors.Is(err, os.ErrNotExist) {
		return "", missing()
	}
	if err != nil {
		return "", projectGitHubProfileInvalid()
	}
	defer file.Close()
	if info.Mode().Perm() != 0600 || !projectGitHubProfileOwner(info) || info.Mode()&(os.ModeSetuid|os.ModeSetgid|os.ModeSticky) != 0 || info.Size() > projectGitHubProfileLimit {
		return "", projectGitHubProfileInvalid()
	}
	data, err := io.ReadAll(io.LimitReader(file, projectGitHubProfileLimit+1))
	if err != nil || len(data) > projectGitHubProfileLimit || !projectfs.Text(data) {
		return "", projectGitHubProfileInvalid()
	}
	after, err := file.Stat()
	if err != nil || !os.SameFile(info, after) || !projectGitHubProfileOwner(after) || info.Mode() != after.Mode() || info.Size() != after.Size() || !info.ModTime().Equal(after.ModTime()) {
		return "", projectGitHubProfileInvalid()
	}
	entry, err := root.Lstat("hosts.yml")
	if err != nil || !entry.Mode().IsRegular() || !projectGitHubProfileOwner(entry) || !os.SameFile(info, entry) || entry.Mode() != info.Mode() {
		return "", projectGitHubProfileInvalid()
	}
	for _, directory := range directories {
		entry, err := directory.parent.Lstat(directory.name)
		if err != nil || !entry.IsDir() || directory.name == "github" && !projectGitHubProfileOwner(entry) || !os.SameFile(directory.info, entry) || directory.info.Mode() != entry.Mode() {
			return "", projectGitHubProfileInvalid()
		}
	}
	var hosts map[string]struct {
		User  string `yaml:"user"`
		Token string `yaml:"oauth_token"`
		Users map[string]struct {
			Token string `yaml:"oauth_token"`
		} `yaml:"users"`
	}
	d := yaml.NewDecoder(bytes.NewReader(data))
	if d.Decode(&hosts) != nil || d.Decode(new(any)) != io.EOF {
		return "", projectGitHubProfileInvalid()
	}
	active, ok := hosts["github.com"]
	if !ok || active.User == "" || active.Token == "" {
		return "", missing()
	}
	if !projectGitHubLogin.MatchString(active.User) || !projectGitHubCredentialValid(active.Token) {
		return "", projectGitHubProfileInvalid()
	}
	if user, ok := active.Users[active.User]; ok && user.Token != "" && user.Token != active.Token {
		return "", projectGitHubProfileInvalid()
	}
	return active.Token, nil
}

func projectGitHubCredentialValid(token string) bool {
	return token != "" && projectGitHubText(token, 4096) && strings.IndexFunc(token, unicode.IsSpace) < 0
}

func projectGitHubText(text string, limit int) bool {
	return len(text) <= limit && utf8.ValidString(text) && strings.IndexFunc(text, unicode.IsControl) < 0
}

// gh must not reread the authentication profile: mutable transport options such
// as api_host/http_unix_socket could redirect the captured token. Use only an
// invocation-owned empty configuration directory under this account's home.
func projectGitHubConfig(home string) (string, error) {
	info, err := os.Lstat(home)
	if err != nil || !info.IsDir() || info.Mode().Perm()&0022 != 0 || !projectGitHubProfileOwner(info) {
		return "", projectGitHubProfileInvalid()
	}
	configDir, err := os.MkdirTemp(home, ".axv-github-read-")
	if err != nil {
		return "", projectGitHubProfileInvalid()
	}
	after, err := os.Lstat(home)
	if err != nil || !after.IsDir() || !os.SameFile(info, after) || after.Mode() != info.Mode() || !projectGitHubProfileOwner(after) {
		_ = os.RemoveAll(configDir)
		return "", projectGitHubProfileInvalid()
	}
	return configDir, nil
}

func projectGitHubCommand(ctx context.Context, home, configDir string, req protocol.ProjectGitHubRequest, git protocol.GitHubGitState, token string) (*exec.Cmd, error) {
	if !projectGitHubCredentialValid(token) {
		return nil, projectGitHubProfileInvalid()
	}
	byID := req.RepositoryID != ""
	owner, name := "", ""
	if byID {
		if req.Repository != "" || !projectGitHubID.MatchString(req.RepositoryID) || !projectGitHubID.MatchString(req.AccountID) {
			return nil, projectfs.Problem(400, "invalid_request", "Supply the reviewed repository and account identities.")
		}
	} else {
		if !projectGitHubSlug.MatchString(req.Repository) || req.AccountID != "" {
			return nil, projectfs.Problem(400, "invalid_request", "Supply one GitHub repository as owner/name for review.")
		}
		owner, name, _ = strings.Cut(req.Repository, "/")
	}
	if byID && projectGitHubSHA256.MatchString(git.HeadSHA) {
		return nil, projectfs.Problem(409, "github_git_unsupported", "GitHub checks require a SHA-1 Git repository. Local Git metadata remains available.")
	}
	if byID && git.HeadSHA != "" && !projectGitHubSHA.MatchString(git.HeadSHA) || !projectGitHubText(git.Branch, 1024) {
		return nil, projectfs.Problem(409, "git_metadata_invalid", "The captured Git identity cannot be used for a GitHub read.")
	}
	variables := map[string]any{
		"owner": owner, "name": name, "repositoryID": req.RepositoryID, "byID": byID,
		"sha": git.HeadSHA, "branch": git.Branch, "hasCommit": byID && git.HeadSHA != "",
		"hasBranch": byID && git.Branch != "" && !git.Detached,
	}
	payload, err := json.Marshal(map[string]any{"query": projectGitHubQuery, "variables": variables})
	if err != nil {
		return nil, projectGitHubInvalid()
	}
	cmd := exec.CommandContext(ctx, filepath.Join(home, ".local/bin/gh"),
		"api", "--hostname", "github.com", "--method", "POST", "--header", "Accept: application/vnd.github+json",
		"--include", "--input", "-", "graphql")
	cmd.Stdin = bytes.NewReader(payload)
	cmd.Dir = home
	cmd.Env = []string{
		"HOME=" + home, "PATH=/usr/bin:/bin", "LANG=C.UTF-8", "LC_ALL=C.UTF-8", "TZ=UTC", "TERM=dumb",
		"GH_CONFIG_DIR=" + configDir, "GH_PROMPT_DISABLED=1", "GH_NO_UPDATE_NOTIFIER=1",
		"GH_NO_EXTENSION_UPDATE_NOTIFIER=1", "GH_PAGER=cat", "PAGER=cat", "NO_COLOR=1",
		"GH_TOKEN=" + token,
	}
	return cmd, nil
}

func projectGitHubHTTP(data []byte) ([]byte, int, error) {
	response, err := http.ReadResponse(bufio.NewReader(bytes.NewReader(data)), nil)
	if err != nil {
		return nil, 0, err
	}
	defer response.Body.Close()
	body, err := io.ReadAll(response.Body)
	if response.StatusCode == http.StatusForbidden && (response.Header.Get("X-RateLimit-Remaining") == "0" || response.Header.Get("Retry-After") != "") {
		return body, http.StatusTooManyRequests, err
	}
	return body, response.StatusCode, err
}

func projectGitHubHTTPError(status int) error {
	switch status {
	case 401:
		return projectfs.Problem(401, "github_auth_required", "The selected guest GitHub profile requires authentication.")
	case 403:
		return projectfs.Problem(403, "github_forbidden", "The selected GitHub account cannot access this read, or GitHub has limited requests.")
	case 404:
		return projectfs.Problem(404, "github_repository_unavailable", "The reviewed repository is unavailable or inaccessible to this GitHub account.")
	case 429:
		return projectfs.Problem(429, "github_rate_limited", "GitHub has limited requests. Wait before refreshing.")
	default:
		return projectfs.Problem(502, "github_unavailable", "GitHub did not complete the read. Retry later.")
	}
}

func projectGitHubRunError(diagnostic []byte) error {
	text := strings.ToLower(string(diagnostic))
	switch {
	case strings.Contains(text, "gh auth login"), strings.Contains(text, "authentication token"), strings.Contains(text, "http 401"):
		return projectGitHubHTTPError(401)
	case strings.Contains(text, "rate limit"), strings.Contains(text, "http 429"):
		return projectGitHubHTTPError(429)
	case strings.Contains(text, "http 403"):
		return projectGitHubHTTPError(403)
	default:
		return projectfs.Problem(502, "github_unavailable", "The guest GitHub read failed. Check the selected profile and network connection.")
	}
}

func projectGitHubInvalid() error {
	return projectfs.Problem(502, "github_response_invalid", "GitHub returned an incomplete or invalid response. No result was accepted.")
}
