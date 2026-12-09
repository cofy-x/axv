package guest

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/cofy-x/axv/apps/server/internal/guest/internal/githubread"
	"github.com/cofy-x/axv/apps/server/internal/guest/protocol"
)

func runTestGit(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
	cmd.Env = []string{
		"PATH=" + os.Getenv("PATH"),
		"GIT_CONFIG_NOSYSTEM=1",
		"GIT_CONFIG_GLOBAL=/dev/null",
		"GIT_AUTHOR_NAME=AXV Test",
		"GIT_AUTHOR_EMAIL=axv@example.invalid",
		"GIT_COMMITTER_NAME=AXV Test",
		"GIT_COMMITTER_EMAIL=axv@example.invalid",
	}
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v failed: %v\n%s", args, err, out)
	}
	return strings.TrimSpace(string(out))
}

func realGitRepoFixture(t *testing.T) (*service, protocol.ProjectFileScope, string) {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git binary unavailable")
	}
	s := testProjectFileService(t)
	s.capabilities = append(s.capabilities, "project-github")
	repoDir := filepath.Join(s.config.ProjectRoot, "repo")
	if err := os.MkdirAll(repoDir, 0700); err != nil {
		t.Fatal(err)
	}
	runTestGit(t, repoDir, "init", "--initial-branch=main")
	if err := os.WriteFile(filepath.Join(repoDir, "tracked.txt"), []byte("line 1\nline 2\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repoDir, "staged.txt"), []byte("initial\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repoDir, "old name.txt"), []byte("rename me\n"), 0600); err != nil {
		t.Fatal(err)
	}
	runTestGit(t, repoDir, "add", "tracked.txt", "staged.txt", "old name.txt")
	runTestGit(t, repoDir, "commit", "-m", "initial commit")
	runTestGit(t, repoDir, "branch", "topic/secondary")
	scope := projectFileScope(t, s, "repo")
	return s, scope, repoDir
}

func TestProjectGitWorkspaceReadsChangesBranchesAndWorktreesSafely(t *testing.T) {
	s, scope, repoDir := realGitRepoFixture(t)
	wtDir := filepath.Join(s.config.ProjectRoot, "repo-wt")
	runTestGit(t, repoDir, "worktree", "add", wtDir, "topic/secondary")

	if err := os.WriteFile(filepath.Join(repoDir, "tracked.txt"), []byte("line 1\nline 2 modified\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repoDir, "staged.txt"), []byte("initial\nstaged line\n"), 0600); err != nil {
		t.Fatal(err)
	}
	runTestGit(t, repoDir, "add", "staged.txt")
	runTestGit(t, repoDir, "mv", "old name.txt", "new name.txt")
	if err := os.WriteFile(filepath.Join(repoDir, "untracked.txt"), []byte("brand new\nsecond line\n"), 0600); err != nil {
		t.Fatal(err)
	}

	// Configure untrusted fsmonitor after fixture setup so only the guest endpoint is tested.
	marker := filepath.Join(s.config.ProjectRoot, "executed-marker")
	runTestGit(t, repoDir, "config", "core.fsmonitor", "touch "+marker)
	runTestGit(t, repoDir, "config", "core.fsmonitorHookVersion", "1")
	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Fatalf("unexpected pre-existing marker before workspace call: %v", err)
	}

	res := projectGitHubRequest(t, s, "workspace", protocol.ProjectGitHubRequest{ProjectFileScope: scope})
	if res.Code != 200 {
		t.Fatalf("workspace status = %d: %s", res.Code, res.Body.String())
	}
	var workspace protocol.ProjectGitWorkspace
	if err := json.Unmarshal(res.Body.Bytes(), &workspace); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Fatal("git workspace inspection executed untrusted fsmonitor command")
	}
	if !workspace.Git.Repository || workspace.Git.Branch != "main" {
		t.Fatalf("unexpected git state: %+v", workspace.Git)
	}
	findChange := func(p string) *protocol.GitWorkspaceChange {
		for i := range workspace.Changes {
			if workspace.Changes[i].Path == p {
				return &workspace.Changes[i]
			}
		}
		return nil
	}
	if c := findChange("tracked.txt"); c == nil || !c.Unstaged || c.Staged {
		t.Fatalf("tracked.txt change = %+v", c)
	}
	if c := findChange("staged.txt"); c == nil || !c.Staged || c.Unstaged {
		t.Fatalf("staged.txt change = %+v", c)
	}
	if c := findChange("new name.txt"); c == nil || !c.Staged || c.OriginalPath != "old name.txt" {
		t.Fatalf("rename change = %+v", c)
	}
	if c := findChange("untracked.txt"); c == nil || !c.Untracked {
		t.Fatalf("untracked.txt change = %+v", c)
	}
	if len(workspace.Branches) != 2 {
		t.Fatalf("branches = %+v", workspace.Branches)
	}
	mainIdx := slices.IndexFunc(workspace.Branches, func(b protocol.GitBranchInfo) bool { return b.Name == "main" })
	if mainIdx < 0 || !workspace.Branches[mainIdx].Current || workspace.Branches[mainIdx].HeadSHA == "" {
		t.Fatalf("main branch missing/not current: %+v", workspace.Branches)
	}
	if len(workspace.Worktrees) != 2 {
		t.Fatalf("worktrees = %+v", workspace.Worktrees)
	}
	wtPaths := []string{workspace.Worktrees[0].Path, workspace.Worktrees[1].Path}
	if !slices.Contains(wtPaths, "repo") || !slices.Contains(wtPaths, "repo-wt") {
		t.Fatalf("unexpected relative worktree paths: %+v", workspace.Worktrees)
	}
}

func TestProjectGitDiffScopesBinaryTruncationAndConfinement(t *testing.T) {
	s, scope, repoDir := realGitRepoFixture(t)
	if err := os.WriteFile(filepath.Join(repoDir, "tracked.txt"), []byte("line 1\nline 2 unstaged\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repoDir, "staged.txt"), []byte("initial\nstaged addition\n"), 0600); err != nil {
		t.Fatal(err)
	}
	runTestGit(t, repoDir, "add", "staged.txt")
	if err := os.WriteFile(filepath.Join(repoDir, "untracked.txt"), []byte("hello\nworld\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repoDir, "binary.bin"), []byte{0x00, 0x01, 0x02, 0xff}, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repoDir, "large.txt"), []byte(strings.Repeat("x", (300<<10))+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	outside := filepath.Join(s.config.ProjectRoot, "secret-outside.txt")
	if err := os.WriteFile(outside, []byte("secret\n"), 0600); err != nil {
		t.Fatal(err)
	}
	_ = os.Symlink(outside, filepath.Join(repoDir, "escape-link.txt"))

	// Untrusted external diff drivers and fsmonitor hooks must never execute during diff reads.
	diffMarker := filepath.Join(s.config.ProjectRoot, "diff-external-marker")
	fsMarker := filepath.Join(s.config.ProjectRoot, "diff-fsmonitor-marker")
	runTestGit(t, repoDir, "config", "diff.external", "touch "+diffMarker)
	runTestGit(t, repoDir, "config", "core.fsmonitor", "touch "+fsMarker)
	runTestGit(t, repoDir, "config", "core.fsmonitorHookVersion", "1")

	// Unstaged diff
	res := projectGitHubRequest(t, s, "diff", protocol.ProjectGitHubRequest{ProjectFileScope: scope, Path: "tracked.txt", DiffScope: "unstaged"})
	if res.Code != 200 {
		t.Fatalf("unstaged diff failed: %d %s", res.Code, res.Body.String())
	}
	var unstaged protocol.ProjectGitDiff
	if err := json.Unmarshal(res.Body.Bytes(), &unstaged); err != nil || !strings.Contains(unstaged.Diff, "+line 2 unstaged") {
		t.Fatalf("unstaged diff = %+v %v", unstaged, err)
	}

	// Staged diff
	res = projectGitHubRequest(t, s, "diff", protocol.ProjectGitHubRequest{ProjectFileScope: scope, Path: "staged.txt", DiffScope: "staged"})
	if res.Code != 200 {
		t.Fatalf("staged diff failed: %d %s", res.Code, res.Body.String())
	}
	var staged protocol.ProjectGitDiff
	if err := json.Unmarshal(res.Body.Bytes(), &staged); err != nil || !strings.Contains(staged.Diff, "+staged addition") {
		t.Fatalf("staged diff = %+v %v", staged, err)
	}
	if _, err := os.Stat(diffMarker); !os.IsNotExist(err) {
		t.Fatal("git diff executed untrusted diff.external driver")
	}
	if _, err := os.Stat(fsMarker); !os.IsNotExist(err) {
		t.Fatal("git diff executed untrusted core.fsmonitor hook")
	}

	// Untracked diff
	res = projectGitHubRequest(t, s, "diff", protocol.ProjectGitHubRequest{ProjectFileScope: scope, Path: "untracked.txt", DiffScope: "untracked"})
	if res.Code != 200 {
		t.Fatalf("untracked diff failed: %d %s", res.Code, res.Body.String())
	}
	var untracked protocol.ProjectGitDiff
	if err := json.Unmarshal(res.Body.Bytes(), &untracked); err != nil || !strings.Contains(untracked.Diff, "+++ b/untracked.txt") || !strings.Contains(untracked.Diff, "+hello") {
		t.Fatalf("untracked diff = %+v %v", untracked, err)
	}

	// Binary untracked file
	res = projectGitHubRequest(t, s, "diff", protocol.ProjectGitHubRequest{ProjectFileScope: scope, Path: "binary.bin", DiffScope: "untracked"})
	var binary protocol.ProjectGitDiff
	if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &binary) != nil || !binary.Binary || binary.Diff != "" {
		t.Fatalf("binary untracked diff = %d %+v", res.Code, binary)
	}

	// Large untracked truncation
	res = projectGitHubRequest(t, s, "diff", protocol.ProjectGitHubRequest{ProjectFileScope: scope, Path: "large.txt", DiffScope: "untracked"})
	var large protocol.ProjectGitDiff
	if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &large) != nil || !large.Truncated {
		t.Fatalf("large untracked diff = %d truncated=%v", res.Code, large.Truncated)
	}

	// Symlink escape on untracked diff must be rejected
	assertProblem(t, projectGitHubRequest(t, s, "diff", protocol.ProjectGitHubRequest{ProjectFileScope: scope, Path: "escape-link.txt", DiffScope: "untracked"}), 400, "not_file")
	// Path traversal rejected
	assertProblem(t, projectGitHubRequest(t, s, "diff", protocol.ProjectGitHubRequest{ProjectFileScope: scope, Path: "../secret-outside.txt", DiffScope: "untracked"}), 400, "invalid_path")
}

func TestProjectGitWorkspaceNonRepositoryReturnsEmptyWorkspaceAndRejectsDiff(t *testing.T) {
	s := testProjectFileService(t)
	s.capabilities = append(s.capabilities, "project-github")
	plain := filepath.Join(s.config.ProjectRoot, "plain")
	if err := os.MkdirAll(plain, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(plain, "note.txt"), []byte("hello"), 0600); err != nil {
		t.Fatal(err)
	}
	scope := projectFileScope(t, s, "plain")

	res := projectGitHubRequest(t, s, "workspace", protocol.ProjectGitHubRequest{ProjectFileScope: scope})
	var workspace protocol.ProjectGitWorkspace
	if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &workspace) != nil || workspace.Git.Repository || len(workspace.Changes) != 0 {
		t.Fatalf("non-repo workspace = %d %+v", res.Code, workspace)
	}
	assertProblem(t, projectGitHubRequest(t, s, "diff", protocol.ProjectGitHubRequest{ProjectFileScope: scope, Path: "note.txt", DiffScope: "unstaged"}), 409, "git_diff_unavailable")
}

func TestParseUpstreamTrack(t *testing.T) {
	for _, tc := range []struct {
		raw           string
		ahead, behind int
		gone          bool
	}{
		{"[ahead 3]", 3, 0, false},
		{"[behind 5]", 0, 5, false},
		{"[ahead 2, behind 4]", 2, 4, false},
		{"[gone]", 0, 0, true},
		{"", 0, 0, false},
	} {
		a, b, g := githubread.ParseUpstreamTrack(tc.raw)
		if a != tc.ahead || b != tc.behind || g != tc.gone {
			t.Errorf("githubread.ParseUpstreamTrack(%q) = (%d,%d,%v), want (%d,%d,%v)", tc.raw, a, b, g, tc.ahead, tc.behind, tc.gone)
		}
	}
}
