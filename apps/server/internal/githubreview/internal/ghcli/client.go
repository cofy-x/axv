// Package ghcli wraps GitHub CLI requests for discovery, PR metadata, checks, and test preflight.
package ghcli

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/githubreview/internal/reviewmodel"
	"github.com/cofy-x/axv/apps/server/internal/platform/limitedbuffer"
)

const (
	githubHost                = "github.com"
	githubAPIHost             = "api.github.com"
	githubPageSize            = 100
	githubMaxPages            = 10
	maxAuthorTitleBytes       = 1 << 10
	maxAuthorDescriptionBytes = 8 << 10
)

var (
	githubStatusPattern = regexp.MustCompile(`\bHTTP ([45][0-9]{2})\b`)

	ErrGitHubLoginRequired = errors.New("Connect a GitHub CLI account to continue.")
	ErrGitHubAccountChange = errors.New("The active GitHub account changed. Reconnect before reviewing.")
	ErrGitHubRateLimited   = errors.New("GitHub rate limited the request. Try again after the rate limit resets.")
	ErrGitHubForbidden     = errors.New("GitHub did not grant permission for this operation.")
	ErrGitHubNotFound      = errors.New("GitHub returned HTTP 404.")
)

// Client uses the deployment user's official GitHub CLI credentials.
type Client struct {
	Directory  string
	Executable string
}

// ResolveExecutable locates the configured gh executable on PATH.
func (g Client) ResolveExecutable() (string, error) {
	name := g.Executable
	if name == "" {
		name = "gh"
	}
	path, err := exec.LookPath(name)
	if err != nil {
		return "", errors.New("GitHub CLI (gh) is unavailable on the AXV machine.")
	}
	return path, nil
}

// DeviceLoginCommand builds the interactive device-flow login command using gh.
func (g Client) DeviceLoginCommand(ctx context.Context) (*exec.Cmd, error) {
	return g.command(ctx, "", "auth", "login", "--hostname", githubHost, "--web", "--skip-ssh-key", "--clipboard=false")
}

func (g Client) command(ctx context.Context, token string, args ...string) (*exec.Cmd, error) {
	path, err := g.ResolveExecutable()
	if err != nil {
		return nil, err
	}
	cmd := exec.CommandContext(ctx, path, args...)
	cmd.Dir = g.Directory
	cmd.Env = reviewmodel.CLIEnvironment("gh", "")
	if token != "" {
		cmd.Env = append(cmd.Env, "GH_TOKEN="+token)
	}
	cmd.WaitDelay = 2 * time.Second
	return cmd, nil
}

func (g Client) output(ctx context.Context, token string, input io.Reader, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	cmd, err := g.command(ctx, token, args...)
	if err != nil {
		return nil, err
	}
	stdout := limitedbuffer.Buffer{Limit: 512 << 10}
	stderr := limitedbuffer.Buffer{Limit: 8 << 10}
	cmd.Stdin, cmd.Stdout, cmd.Stderr = input, &stdout, &stderr
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, githubCLIError(string(stderr.Data))
	}
	if stdout.Truncated {
		return nil, errors.New("The GitHub response exceeded the supported size.")
	}
	return stdout.Data, nil
}

func githubCLIError(stderr string) error {
	lower := strings.ToLower(stderr)
	if strings.Contains(lower, "rate limit") || strings.Contains(lower, "http 429") {
		return ErrGitHubRateLimited
	}
	if strings.Contains(lower, "gh auth login") || strings.Contains(lower, "no oauth token found") || strings.Contains(lower, "http 401") {
		return ErrGitHubLoginRequired
	}
	if matches := githubStatusPattern.FindStringSubmatch(stderr); len(matches) == 2 {
		if matches[1] == "403" {
			return ErrGitHubForbidden
		}
		if matches[1] == "404" {
			return ErrGitHubNotFound
		}
		return fmt.Errorf("GitHub returned HTTP %s.", matches[1])
	}
	return errors.New("The GitHub CLI request failed. Check the connection to GitHub.")
}

func (g Client) api(ctx context.Context, token string, result any, input io.Reader, args ...string) error {
	args = append([]string{"api", "--hostname", githubHost}, args...)
	data, err := g.output(ctx, token, input, args...)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(data, result); err != nil {
		return errors.New("GitHub returned an unexpected response.")
	}
	return nil
}

func (g Client) storedToken(ctx context.Context) (string, error) {
	data, err := g.output(ctx, "", nil, "auth", "token", "--hostname", githubHost)
	if err != nil {
		return "", err
	}
	token := strings.TrimSpace(string(data))
	if token == "" || len(token) > 4096 || strings.ContainsAny(token, "\r\n\t ") {
		return "", ErrGitHubLoginRequired
	}
	return token, nil
}

func (g Client) tokenAccount(ctx context.Context, token string) (string, error) {
	var user struct {
		Login string `json:"login"`
	}
	if err := g.api(ctx, token, &user, nil, "user", "--jq", "{login}"); err != nil {
		return "", err
	}
	if !reviewmodel.AccountName.MatchString(user.Login) {
		return "", errors.New("GitHub did not return a valid account.")
	}
	return user.Login, nil
}

// Account validates the active GitHub CLI login and returns its username.
func (g Client) Account(ctx context.Context) (string, error) {
	token, err := g.storedToken(ctx)
	if err != nil {
		return "", err
	}
	return g.tokenAccount(ctx, token)
}

// Token returns the active stored credential only after validating that exact
// credential against the captured account. It never enters browser state.
func (g Client) Token(ctx context.Context, account string) (string, error) {
	if !reviewmodel.AccountName.MatchString(account) {
		return "", ErrGitHubLoginRequired
	}
	token, err := g.storedToken(ctx)
	if err != nil {
		return "", err
	}
	current, err := g.tokenAccount(ctx, token)
	if err != nil {
		return "", err
	}
	if !strings.EqualFold(current, account) {
		return "", ErrGitHubAccountChange
	}
	return token, nil
}

type githubPull struct {
	Description *string  `json:"description"`
	Repository  string   `json:"repository"`
	Number      int      `json:"number"`
	Title       string   `json:"title"`
	BaseSHA     string   `json:"baseSha"`
	HeadSHA     string   `json:"headSha"`
	State       string   `json:"state"`
	Draft       bool     `json:"draft"`
	Reviewers   []string `json:"reviewers"`
}

// Discovery reads compact PR identities. Fetch author text with the single-PR
// preflight so queued work uses metadata from the same head verification.
const githubPullFields = `{repository:.base.repo.full_name,number,title,baseSha:.base.sha,headSha:.head.sha,state,draft,reviewers:[.requested_reviewers[]?.login]}`

// jq slices by Unicode code point. Read one extra to preserve the truncation
// signal, then enforce the UTF-8 byte budget before storing or sending text.
var githubReviewPullFields = githubPullFields + ` + {description:((.body // "")[:` + strconv.Itoa(maxAuthorDescriptionBytes+1) + `])}`

func (pr githubPull) target(repository, account, source string) (reviewmodel.Target, error) {
	title, titleTruncated := reviewmodel.PrefixUTF8(pr.Title, maxAuthorTitleBytes)
	target := reviewmodel.Target{Repository: pr.Repository, Number: pr.Number, Title: title, Source: source,
		BaseSHA: pr.BaseSHA, HeadSHA: pr.HeadSHA, Draft: pr.Draft, Closed: pr.State == "closed"}
	if !target.Valid() || !strings.EqualFold(pr.Repository, repository) || (pr.State != "open" && pr.State != "closed") {
		return reviewmodel.Target{}, errors.New("GitHub returned a different or invalid pull request target.")
	}
	if pr.Description != nil {
		text, truncated := reviewmodel.PrefixUTF8(*pr.Description, maxAuthorDescriptionBytes)
		target.AuthorContext = &reviewmodel.AuthorContext{Title: title, Description: text, TitleTruncated: titleTruncated, DescriptionTruncated: truncated}
	}
	for _, reviewer := range pr.Reviewers {
		if strings.EqualFold(reviewer, account) {
			target.Requested = true
			break
		}
	}
	return target, nil
}

func githubPullEndpoint(target reviewmodel.Target) string {
	return fmt.Sprintf("repos/%s/pulls/%d", target.Repository, target.Number)
}

func (g Client) current(ctx context.Context, token, account string, target reviewmodel.Target, fields string) (reviewmodel.Target, error) {
	if !reviewmodel.ValidRepository(target.Repository) || target.Number <= 0 {
		return reviewmodel.Target{}, errors.New("Invalid GitHub pull request target.")
	}
	var raw githubPull
	if err := g.api(ctx, token, &raw, nil, githubPullEndpoint(target), "--jq", fields); err != nil {
		return reviewmodel.Target{}, err
	}
	if raw.Number != target.Number {
		return reviewmodel.Target{}, errors.New("GitHub returned a different pull request number.")
	}
	return raw.target(target.Repository, account, target.Source)
}

// Current refreshes single-PR metadata including bounded author title and description.
func (g Client) Current(ctx context.Context, target reviewmodel.Target, account string) (reviewmodel.Target, error) {
	token, err := g.Token(ctx, account)
	if err != nil {
		return reviewmodel.Target{}, err
	}
	return g.current(ctx, token, account, target, githubReviewPullFields)
}

type githubSearchResult struct {
	Items []struct {
		RepositoryURL string `json:"repository_url"`
		Number        int    `json:"number"`
	} `json:"items"`
	Incomplete bool `json:"incomplete_results"`
	Total      int  `json:"total_count"`
}

func repositoryFromSearchURL(raw string) string {
	prefix := "https://" + githubAPIHost + "/repos/"
	repository, ok := strings.CutPrefix(raw, prefix)
	if !ok || !reviewmodel.ValidRepository(repository) {
		return ""
	}
	return repository
}

func (g Client) requested(ctx context.Context, token, account string) ([]reviewmodel.Target, error) {
	var targets []reviewmodel.Target
	var failures []error
	for page := 1; page <= githubMaxPages; page++ {
		var result githubSearchResult
		err := g.api(ctx, token, &result, nil, "search/issues", "--method", "GET",
			"--raw-field", "q=is:pr is:open user-review-requested:@me draft:false",
			"--raw-field", "sort=updated", "--raw-field", "order=desc",
			"--raw-field", "per_page="+strconv.Itoa(githubPageSize), "--raw-field", "page="+strconv.Itoa(page),
			"--jq", `{incomplete_results,total_count,items:[.items[]|{repository_url,number}]}`)
		if err != nil {
			return targets, errors.Join(append(failures, err)...)
		}
		if result.Incomplete {
			failures = append(failures, errors.New("GitHub reported incomplete review-request search results."))
		}
		for _, item := range result.Items {
			repository := repositoryFromSearchURL(item.RepositoryURL)
			if repository == "" || item.Number <= 0 {
				failures = append(failures, errors.New("GitHub returned an invalid review request target."))
				continue
			}
			target, err := g.current(ctx, token, account, reviewmodel.Target{Repository: repository, Number: item.Number, Source: reviewmodel.SourceRequested}, githubPullFields)
			if err != nil {
				failures = append(failures, fmt.Errorf("%s#%d: %w", repository, item.Number, err))
				if ctx.Err() != nil || errors.Is(err, ErrGitHubRateLimited) {
					return targets, errors.Join(failures...)
				}
				continue
			}
			if !target.Closed && !target.Draft && target.Requested {
				targets = append(targets, target)
			}
		}
		if len(result.Items) < githubPageSize || page*githubPageSize >= result.Total {
			return targets, errors.Join(failures...)
		}
	}
	return targets, errors.Join(append(failures, errors.New("GitHub review-request search reached its 1,000-result limit."))...)
}

func (g Client) repositoryPulls(ctx context.Context, token, account, repository string) ([]reviewmodel.Target, error) {
	if !reviewmodel.ValidRepository(repository) {
		return nil, errors.New("Invalid GitHub repository. Enter owner/repository.")
	}
	var targets []reviewmodel.Target
	var failures []error
	for page := 1; page <= githubMaxPages; page++ {
		var pulls []githubPull
		endpoint := fmt.Sprintf("repos/%s/pulls?state=open&sort=updated&direction=desc&per_page=%d&page=%d", repository, githubPageSize, page)
		if err := g.api(ctx, token, &pulls, nil, endpoint, "--jq", "[.[]|"+githubPullFields+"]"); err != nil {
			return targets, errors.Join(append(failures, err)...)
		}
		for _, pr := range pulls {
			target, err := pr.target(repository, account, reviewmodel.SourceRepository)
			if err != nil {
				failures = append(failures, err)
			} else if !target.Closed {
				targets = append(targets, target)
			}
		}
		if len(pulls) < githubPageSize {
			return targets, errors.Join(failures...)
		}
	}
	return targets, errors.Join(append(failures, errors.New("The repository exceeded the supported pull request scan size."))...)
}

// Discover lists open pull requests across watched repositories and optional review requests.
func (g Client) Discover(ctx context.Context, repositories []string, account string, includeRequests bool) ([]reviewmodel.Target, error) {
	token, err := g.Token(ctx, account)
	if err != nil {
		return nil, err
	}
	var targets []reviewmodel.Target
	var failures []error
	if includeRequests {
		var directErr error
		targets, directErr = g.requested(ctx, token, account)
		if directErr != nil {
			failures = append(failures, fmt.Errorf("Review requests: %w", directErr))
			if ctx.Err() != nil || errors.Is(directErr, ErrGitHubRateLimited) {
				return targets, errors.Join(failures...)
			}
		}
	}
	seen := make(map[string]bool)
	for _, target := range targets {
		seen[reviewmodel.TargetKey(target)] = true
	}
	for _, repository := range repositories {
		pulls, err := g.repositoryPulls(ctx, token, account, repository)
		for _, target := range pulls {
			key := reviewmodel.TargetKey(target)
			if !seen[key] {
				seen[key] = true
				targets = append(targets, target)
			}
		}
		if err != nil {
			failures = append(failures, fmt.Errorf("%s: %w", repository, err))
			if ctx.Err() != nil || errors.Is(err, ErrGitHubRateLimited) {
				break
			}
		}
	}
	return targets, errors.Join(failures...)
}
