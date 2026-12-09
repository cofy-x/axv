package githubread

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/cofy-x/axv/apps/server/internal/guest/internal/projectfs"
	"github.com/cofy-x/axv/apps/server/internal/guest/protocol"
	"github.com/cofy-x/axv/apps/server/internal/platform/limitedbuffer"
)

const (
	projectGitWorkspaceTimeout = 15 * time.Second
	projectGitOutputLimit      = 2 << 20
	projectGitDiffByteLimit    = 256 << 10
	projectGitMaxChanges       = 500
	projectGitMaxBranches      = 200
	projectGitMaxWorktrees     = 64
)

func (p Provider) ReadWorkspace(ctx context.Context, req protocol.ProjectGitHubRequest, git protocol.GitHubGitState) (protocol.ProjectGitWorkspace, error) {
	now := time.Now().UTC().Format(time.RFC3339Nano)
	result := protocol.ProjectGitWorkspace{
		Git:        git,
		Changes:    []protocol.GitWorkspaceChange{},
		Branches:   []protocol.GitBranchInfo{},
		Worktrees:  []protocol.GitWorktreeInfo{},
		ObservedAt: now,
	}
	if !git.Repository {
		return result, nil
	}
	projectDir, emptyHome, cleanup, err := p.prepareProjectGitRun(req.ProjectFileScope)
	if err != nil {
		return protocol.ProjectGitWorkspace{}, err
	}
	defer cleanup()

	ctx, cancel := context.WithTimeout(ctx, projectGitWorkspaceTimeout)
	defer cancel()
	if p.Ctx != nil {
		stop := context.AfterFunc(p.Ctx, cancel)
		defer stop()
	}

	statusOut, _, err := p.runProjectGit(ctx, projectDir, emptyHome, "status", "--porcelain=v2", "-z", "--untracked-files=all")
	if err != nil {
		return protocol.ProjectGitWorkspace{}, err
	}
	changes, changesTruncated, err := parseGitStatusPorcelainV2Z(statusOut.Data)
	if err != nil {
		return protocol.ProjectGitWorkspace{}, err
	}

	branchOut, _, err := p.runProjectGit(ctx, projectDir, emptyHome, "for-each-ref", "--format=%(HEAD)%00%(refname:short)%00%(objectname)%00%(upstream:short)%00%(upstream:track)", "refs/heads")
	if err != nil {
		return protocol.ProjectGitWorkspace{}, err
	}
	branches, branchesTruncated := parseGitBranches(branchOut.Data)

	wtOut, _, err := p.runProjectGit(ctx, projectDir, emptyHome, "worktree", "list", "--porcelain", "-z")
	if err != nil {
		return protocol.ProjectGitWorkspace{}, err
	}
	worktrees, worktreesTruncated := parseGitWorktrees(wtOut.Data, p.ProjectRoot, projectDir)

	result.Changes = changes
	result.ChangesTruncated = changesTruncated
	result.Branches = branches
	result.BranchesTruncated = branchesTruncated
	result.Worktrees = worktrees
	result.WorktreesTruncated = worktreesTruncated
	return result, nil
}

func (p Provider) ReadDiff(ctx context.Context, root *os.Root, req protocol.ProjectGitHubRequest, git protocol.GitHubGitState) (protocol.ProjectGitDiff, error) {
	if !git.Repository {
		return protocol.ProjectGitDiff{}, projectfs.Problem(409, "git_diff_unavailable", "This project root is not a Git repository.")
	}
	cleanPath, err := projectfs.Relative(req.Path, false)
	if err != nil {
		return protocol.ProjectGitDiff{}, err
	}
	scope := req.DiffScope
	if scope == "" {
		scope = "unstaged"
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	if scope == "untracked" {
		return readUntrackedProjectDiff(root, cleanPath, git.HeadSHA, now)
	}
	projectDir, emptyHome, cleanup, err := p.prepareProjectGitRun(req.ProjectFileScope)
	if err != nil {
		return protocol.ProjectGitDiff{}, err
	}
	defer cleanup()

	ctx, cancel := context.WithTimeout(ctx, projectGitWorkspaceTimeout)
	defer cancel()
	if p.Ctx != nil {
		stop := context.AfterFunc(p.Ctx, cancel)
		defer stop()
	}

	args := []string{"diff", "--no-ext-diff", "--no-textconv", "--no-color", "--unified=3"}
	if scope == "staged" {
		args = append(args, "--cached")
	}
	args = append(args, "--", filepath.FromSlash(cleanPath))

	out, truncated, err := p.runProjectGitBounded(ctx, projectDir, emptyHome, projectGitDiffByteLimit, args...)
	if err != nil {
		return protocol.ProjectGitDiff{}, err
	}
	text, isBinary := sanitizeGitDiffOutput(out, truncated)
	return protocol.ProjectGitDiff{
		Path:       cleanPath,
		Scope:      scope,
		HeadSHA:    git.HeadSHA,
		Diff:       text,
		Binary:     isBinary,
		Truncated:  truncated && !isBinary,
		ByteLength: len(text),
		ObservedAt: now,
	}, nil
}

func (p Provider) prepareProjectGitRun(scope protocol.ProjectFileScope) (projectDir, emptyHome string, cleanup func(), err error) {
	relRoot, err := projectfs.Relative(scope.Root, true)
	if err != nil {
		return "", "", nil, err
	}
	select {
	case p.Executions <- struct{}{}:
	default:
		return "", "", nil, projectfs.Problem(503, "github_busy", "Guest read capacity is full. Retry when another read finishes.")
	}
	emptyHome, err = os.MkdirTemp("", "axv-git-home-")
	if err != nil {
		<-p.Executions
		return "", "", nil, projectfs.Problem(503, "git_workspace_unavailable", "Unable to allocate an isolated Git inspection directory.")
	}
	projectDir = filepath.Clean(filepath.Join(p.ProjectRoot, filepath.FromSlash(relRoot)))
	cleanup = func() {
		_ = os.RemoveAll(emptyHome)
		<-p.Executions
	}
	return projectDir, emptyHome, cleanup, nil
}

func (p Provider) runProjectGit(ctx context.Context, projectDir, emptyHome string, gitArgs ...string) (limitedbuffer.Buffer, bool, error) {
	out, truncated, err := p.runProjectGitBounded(ctx, projectDir, emptyHome, projectGitOutputLimit, gitArgs...)
	if err != nil {
		return limitedbuffer.Buffer{}, false, err
	}
	if truncated {
		return limitedbuffer.Buffer{}, true, projectfs.Problem(502, "git_workspace_unavailable", "Git workspace output exceeded the read limit.")
	}
	return limitedbuffer.Buffer{Data: out, Truncated: false}, false, nil
}

func (p Provider) runProjectGitBounded(ctx context.Context, projectDir, emptyHome string, maxBytes int, gitArgs ...string) ([]byte, bool, error) {
	gitBin, err := exec.LookPath("git")
	if err != nil {
		return nil, false, projectfs.Problem(503, "git_cli_missing", "Git is not installed in this guest.")
	}
	args := []string{
		"-C", projectDir,
		"--no-replace-objects",
		"-c", "core.fsmonitor=false",
		"-c", "core.hooksPath=/dev/null",
		"-c", "core.pager=cat",
		"-c", "core.autocrlf=false",
		"-c", "core.quotePath=false",
		"-c", "core.sshCommand=false",
		"-c", "credential.helper=",
		"-c", "diff.external=",
		"-c", "diff.mnemonicPrefix=false",
		"-c", "protocol.ext.allow=never",
		"-c", "safe.directory=" + projectDir,
	}
	args = append(args, gitArgs...)

	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()

	cmd := exec.CommandContext(runCtx, gitBin, args...)
	cmd.Dir = emptyHome
	if p.ConfigureExecution != nil {
		p.ConfigureExecution(cmd)
	}
	cmd.WaitDelay = time.Second
	cmd.Env = []string{
		"HOME=" + emptyHome,
		"PATH=/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin",
		"LANG=C.UTF-8",
		"LC_ALL=C.UTF-8",
		"TZ=UTC",
		"TERM=dumb",
		"NO_COLOR=1",
		"GIT_CONFIG_NOSYSTEM=1",
		"GIT_CONFIG_GLOBAL=/dev/null",
		"GIT_TERMINAL_PROMPT=0",
		"GIT_OPTIONAL_LOCKS=0",
		"GIT_ALLOW_PROTOCOL=",
	}

	out := &limitedbuffer.Buffer{Limit: maxBytes}
	cmd.Stdout = out
	cmd.Stderr = &projectGitHubOutput{buffer: limitedbuffer.Buffer{Limit: 16 << 10}, cancel: cancel}
	runErr := cmd.Run()
	if ctx.Err() != nil {
		return nil, false, projectfs.Problem(504, "github_timeout", "The bounded Git read timed out.")
	}
	if errors.Is(runErr, os.ErrNotExist) {
		return nil, false, projectfs.Problem(503, "git_cli_missing", "Git is not installed in this guest.")
	}
	if runErr != nil {
		// If stdout already filled the diff cap, keep the bounded prefix instead of
		// failing on a truncated child stream.
		if !out.Truncated {
			return nil, false, projectfs.Problem(502, "git_workspace_unavailable", "Git could not inspect this repository cleanly.")
		}
	}
	return out.Data, out.Truncated, nil
}

func readUntrackedProjectDiff(root *os.Root, cleanPath, headSHA, now string) (protocol.ProjectGitDiff, error) {
	file, _, err := projectfs.Regular(root, cleanPath)
	if err != nil {
		return protocol.ProjectGitDiff{}, err
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, projectGitDiffByteLimit+1))
	if err != nil {
		return protocol.ProjectGitDiff{}, err
	}
	truncated := len(data) > projectGitDiffByteLimit
	if truncated {
		data = trimValidUTF8Prefix(data[:projectGitDiffByteLimit])
	}
	if bytes.IndexByte(data, 0) >= 0 || !projectfs.Text(data) {
		return protocol.ProjectGitDiff{
			Path:       cleanPath,
			Scope:      "untracked",
			HeadSHA:    headSHA,
			Diff:       "",
			Binary:     true,
			Truncated:  false,
			ByteLength: 0,
			ObservedAt: now,
		}, nil
	}
	text := string(data)
	lines := strings.Split(strings.TrimSuffix(text, "\n"), "\n")
	if text == "" {
		lines = nil
	}
	var b strings.Builder
	b.WriteString("--- /dev/null\n")
	fmt.Fprintf(&b, "+++ b/%s\n", cleanPath)
	if len(lines) > 0 {
		fmt.Fprintf(&b, "@@ -0,0 +1,%d @@\n", len(lines))
		for _, line := range lines {
			b.WriteByte('+')
			b.WriteString(strings.TrimSuffix(line, "\r"))
			b.WriteByte('\n')
		}
	}
	diffText := b.String()
	return protocol.ProjectGitDiff{
		Path:       cleanPath,
		Scope:      "untracked",
		HeadSHA:    headSHA,
		Diff:       diffText,
		Binary:     false,
		Truncated:  truncated,
		ByteLength: len(diffText),
		ObservedAt: now,
	}, nil
}

func sanitizeGitDiffOutput(data []byte, truncated bool) (string, bool) {
	if len(data) == 0 {
		return "", false
	}
	if truncated {
		data = trimValidUTF8Prefix(data)
		if idx := bytes.LastIndexByte(data, '\n'); idx > 0 {
			data = data[:idx+1]
		}
	}
	if bytes.IndexByte(data, 0) >= 0 || !projectfs.Text(data) {
		return "", true
	}
	text := string(data)
	for _, line := range strings.Split(text, "\n") {
		if strings.HasPrefix(line, "Binary files ") && strings.HasSuffix(line, " differ") {
			return "", true
		}
		if line == "GIT binary patch" {
			return "", true
		}
	}
	return text, false
}

func trimValidUTF8Prefix(data []byte) []byte {
	for len(data) > 0 && !utf8.Valid(data) {
		// Step back across up to 3 trailing incomplete continuation bytes.
		data = data[:len(data)-1]
	}
	return data
}

func parseGitStatusPorcelainV2Z(data []byte) ([]protocol.GitWorkspaceChange, bool, error) {
	tokens := strings.Split(string(data), "\x00")
	changes := []protocol.GitWorkspaceChange{}
	for i := 0; i < len(tokens); i++ {
		rec := tokens[i]
		if rec == "" {
			continue
		}
		if len(changes) >= projectGitMaxChanges {
			return changes, true, nil
		}
		switch {
		case strings.HasPrefix(rec, "1 "):
			parts := strings.SplitN(rec, " ", 9)
			if len(parts) < 9 || len(parts[1]) != 2 || !safeGitText(parts[8]) {
				return nil, false, projectfs.Problem(502, "git_workspace_unavailable", "Git status output could not be decoded safely.")
			}
			xy := parts[1]
			changes = append(changes, protocol.GitWorkspaceChange{
				Path:           parts[8],
				IndexStatus:    string(xy[0]),
				WorktreeStatus: string(xy[1]),
				Staged:         xy[0] != '.',
				Unstaged:       xy[1] != '.',
			})
		case strings.HasPrefix(rec, "2 "):
			parts := strings.SplitN(rec, " ", 10)
			if len(parts) < 10 || len(parts[1]) != 2 || i+1 >= len(tokens) {
				return nil, false, projectfs.Problem(502, "git_workspace_unavailable", "Git rename status output could not be decoded safely.")
			}
			origPath := tokens[i+1]
			i++
			if !safeGitText(parts[9]) || !safeGitText(origPath) {
				return nil, false, projectfs.Problem(502, "git_workspace_unavailable", "Git rename paths failed validation.")
			}
			xy := parts[1]
			changes = append(changes, protocol.GitWorkspaceChange{
				Path:           parts[9],
				OriginalPath:   origPath,
				IndexStatus:    string(xy[0]),
				WorktreeStatus: string(xy[1]),
				Staged:         xy[0] != '.',
				Unstaged:       xy[1] != '.',
			})
		case strings.HasPrefix(rec, "u "):
			parts := strings.SplitN(rec, " ", 11)
			if len(parts) < 11 || len(parts[1]) != 2 || !safeGitText(parts[10]) {
				return nil, false, projectfs.Problem(502, "git_workspace_unavailable", "Git conflict status output could not be decoded safely.")
			}
			xy := parts[1]
			changes = append(changes, protocol.GitWorkspaceChange{
				Path:           parts[10],
				IndexStatus:    string(xy[0]),
				WorktreeStatus: string(xy[1]),
				Staged:         xy[0] != '.',
				Unstaged:       xy[1] != '.',
				Conflicted:     true,
			})
		case strings.HasPrefix(rec, "? "):
			p := strings.TrimPrefix(rec, "? ")
			if !safeGitText(p) {
				return nil, false, projectfs.Problem(502, "git_workspace_unavailable", "Git untracked path failed validation.")
			}
			changes = append(changes, protocol.GitWorkspaceChange{
				Path:           p,
				IndexStatus:    "?",
				WorktreeStatus: "?",
				Untracked:      true,
			})
		}
	}
	return changes, false, nil
}

func parseGitBranches(data []byte) ([]protocol.GitBranchInfo, bool) {
	branches := []protocol.GitBranchInfo{}
	for _, line := range strings.Split(string(data), "\n") {
		if line == "" {
			continue
		}
		if len(branches) >= projectGitMaxBranches {
			return branches, true
		}
		fields := strings.SplitN(line, "\x00", 5)
		if len(fields) < 5 || !safeGitText(fields[1]) {
			continue
		}
		ahead, behind, gone := ParseUpstreamTrack(fields[4])
		branches = append(branches, protocol.GitBranchInfo{
			Current:  fields[0] == "*",
			Name:     fields[1],
			HeadSHA:  strings.TrimSpace(fields[2]),
			Upstream: strings.TrimSpace(fields[3]),
			Ahead:    ahead,
			Behind:   behind,
			Gone:     gone,
		})
	}
	return branches, false
}

func ParseUpstreamTrack(track string) (ahead, behind int, gone bool) {
	inner := strings.TrimSpace(track)
	if !strings.HasPrefix(inner, "[") || !strings.HasSuffix(inner, "]") {
		return 0, 0, false
	}
	inner = strings.TrimSuffix(strings.TrimPrefix(inner, "["), "]")
	for _, part := range strings.Split(inner, ",") {
		part = strings.TrimSpace(part)
		switch {
		case part == "gone":
			gone = true
		case strings.HasPrefix(part, "ahead "):
			if n, err := strconv.Atoi(strings.TrimPrefix(part, "ahead ")); err == nil && n >= 0 {
				ahead = n
			}
		case strings.HasPrefix(part, "behind "):
			if n, err := strconv.Atoi(strings.TrimPrefix(part, "behind ")); err == nil && n >= 0 {
				behind = n
			}
		}
	}
	return ahead, behind, gone
}

func parseGitWorktrees(data []byte, volumeRoot, projectDir string) ([]protocol.GitWorktreeInfo, bool) {
	resolvedVolume, err := filepath.EvalSymlinks(volumeRoot)
	if err != nil {
		resolvedVolume = filepath.Clean(volumeRoot)
	}
	resolvedCurrent, err := filepath.EvalSymlinks(projectDir)
	if err != nil {
		resolvedCurrent = filepath.Clean(projectDir)
	}

	worktrees := []protocol.GitWorktreeInfo{}
	var current *protocol.GitWorktreeInfo
	flush := func() bool {
		if current == nil || current.Path == "" {
			current = nil
			return true
		}
		if len(worktrees) >= projectGitMaxWorktrees {
			current = nil
			return false
		}
		worktrees = append(worktrees, *current)
		current = nil
		return true
	}

	tokens := strings.Split(string(data), "\x00")
	for _, token := range tokens {
		if token == "" {
			if !flush() {
				return worktrees, true
			}
			continue
		}
		switch {
		case strings.HasPrefix(token, "worktree "):
			raw := strings.TrimPrefix(token, "worktree ")
			resolved, err := filepath.EvalSymlinks(raw)
			if err != nil {
				resolved = filepath.Clean(raw)
			}
			rel, relErr := filepath.Rel(resolvedVolume, resolved)
			inside := relErr == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
			display := filepath.Base(resolved)
			if inside {
				display = filepath.ToSlash(rel)
			}
			if !safeGitText(display) {
				display = "worktree"
			}
			current = &protocol.GitWorktreeInfo{
				Path:         display,
				InsideVolume: inside,
				Current:      resolved == resolvedCurrent,
			}
		case current != nil && strings.HasPrefix(token, "HEAD "):
			current.HeadSHA = strings.TrimSpace(strings.TrimPrefix(token, "HEAD "))
		case current != nil && strings.HasPrefix(token, "branch "):
			branch := strings.TrimPrefix(token, "branch ")
			current.Branch = strings.TrimPrefix(branch, "refs/heads/")
		case current != nil && token == "detached":
			current.Detached = true
		case current != nil && token == "bare":
			current.Bare = true
		}
	}
	if !flush() {
		return worktrees, true
	}
	return worktrees, false
}

func safeGitText(value string) bool {
	return utf8.ValidString(value) && len(value) <= 4096 && strings.IndexFunc(value, unicode.IsControl) < 0
}
