// Package localgit records verified host workflow changes on a local branch.
package localgit

import (
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/platform/filelock"
	"github.com/cofy-x/axv/apps/server/internal/platform/limitedbuffer"
)

type checkout struct {
	root, branch, index string
	options             []string
}

// Do not inherit repository overrides or expose Git output in the run record.
// Keep the owner's identity and ignore rules. Never run hooks, invoke a signer,
// refresh the real index as a side effect, or fetch missing objects.
func (g checkout) git(ctx context.Context, input string, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, "git", append(g.options, args...)...)
	cmd.Dir = g.root
	cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "HOME=" + os.Getenv("HOME"),
		"XDG_CONFIG_HOME=" + os.Getenv("XDG_CONFIG_HOME"), "GIT_CONFIG_NOSYSTEM=1",
		"GIT_OPTIONAL_LOCKS=0", "GIT_TERMINAL_PROMPT=0", "GIT_NO_REPLACE_OBJECTS=1",
		"GIT_ALLOW_PROTOCOL=", "GIT_NO_LAZY_FETCH=1"}
	if g.index != "" {
		cmd.Env = append(cmd.Env, "GIT_INDEX_FILE="+g.index)
	}
	out := limitedbuffer.Buffer{Limit: 16 << 20}
	cmd.Stdin = strings.NewReader(input)
	cmd.Stdout = &out
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		return "", errors.New("Git " + args[0] + " failed. Inspect the local repository and its permissions.")
	}
	if out.Truncated {
		return "", errors.New("Git inspection exceeded 16 MiB. Use a smaller checkout.")
	}
	return strings.TrimSuffix(string(out.Data), "\n"), nil
}

func inspectMetadata(root string) error {
	dir := filepath.Join(root, ".git")
	info, err := os.Lstat(dir)
	if !filepath.IsAbs(root) || err != nil || !info.IsDir() {
		return errors.New("Choose a standalone Git checkout at the registered project root.")
	}
	for _, name := range []string{"HEAD", "config", "index", "objects", "refs", "logs"} {
		info, err := os.Lstat(filepath.Join(dir, name))
		if name == "logs" && os.IsNotExist(err) {
			continue
		}
		directory := name == "objects" || name == "refs" || name == "logs"
		if err != nil || directory && !info.IsDir() || !directory && !info.Mode().IsRegular() {
			return errors.New("Check the local Git metadata. Linked or incomplete repositories are unsupported.")
		}
	}
	for _, name := range []string{"commondir", "index.lock", "index.lock.lock", "HEAD.lock", "MERGE_HEAD", "CHERRY_PICK_HEAD",
		"REVERT_HEAD", "rebase-merge", "rebase-apply", "sequencer", "BISECT_LOG", "objects/info/alternates"} {
		if _, err := os.Lstat(filepath.Join(dir, name)); !os.IsNotExist(err) {
			return errors.New("Finish pending Git operations and use a standalone checkout. Inspect .git/" + name + ".")
		}
	}
	return nil
}

func inspect(ctx context.Context, root, revision string) (checkout, error) {
	g := checkout{root: root, options: []string{"--literal-pathspecs",
		"-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false",
		"-c", "core.untrackedCache=false", "-c", "core.splitIndex=false",
		"-c", "status.submoduleSummary=false", "-c", "commit.gpgSign=false",
		"-c", "user.useConfigOnly=true"}}
	if err := inspectMetadata(root); err != nil {
		return g, err
	}
	top, err := g.git(ctx, "", "rev-parse", "--show-toplevel")
	canonical, pathErr := filepath.EvalSymlinks(root)
	if err != nil || pathErr != nil || top != canonical {
		return g, errors.New("Check Git availability and select the checkout root as the project.")
	}
	settings, err := g.git(ctx, "", "config", "--list", "--name-only", "-z")
	if err != nil {
		return g, err
	}
	for key := range strings.SplitSeq(settings, "\x00") {
		if key == "extensions.partialclone" || strings.HasSuffix(key, ".promisor") || key == "core.worktree" {
			return g, errors.New("Use a complete local checkout without a worktree override.")
		}
		// A repository can request arbitrary external programs via .gitattributes.
		// Disable each configured filter and fail if a file would require it.
		if strings.HasPrefix(key, "filter.") && (strings.HasSuffix(key, ".clean") || strings.HasSuffix(key, ".process")) {
			if !safeLine(key) || strings.Contains(key, "=") {
				return g, errors.New("Remove the unsupported Git filter configuration before committing.")
			}
			driver := key[:strings.LastIndexByte(key, '.')]
			g.options = append(g.options, "-c", key+"=", "-c", driver+".required=true")
		}
	}
	g.branch, err = g.git(ctx, "", "symbolic-ref", "-q", "HEAD")
	if err != nil || !strings.HasPrefix(g.branch, "refs/heads/") {
		return g, errors.New("Check out a local branch before using workflow commits.")
	}
	head, err := g.git(ctx, "", "rev-parse", "--verify", "HEAD^{commit}")
	if err != nil || revision != "" && head != revision {
		return g, errors.New("A local commit requires the original branch revision. Inspect HEAD and restart from a clean commit.")
	}
	for _, key := range []string{"GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"} {
		id, err := g.git(ctx, "", "var", key)
		if err != nil || !safeLine(id) || strings.Contains(id, "<>") {
			return g, errors.New("Configure Git user.name and user.email for local workflow commits.")
		}
	}
	entries, err := g.git(ctx, "", "ls-files", "-v", "--stage", "-z")
	if err != nil {
		return g, err
	}
	for entry := range strings.SplitSeq(entries, "\x00") {
		if entry != "" && (!strings.HasPrefix(entry, "H ") || strings.HasPrefix(entry, "H 160000 ")) {
			return g, errors.New("Use a full index without conflicts, hidden files or submodules.")
		}
	}
	return g, nil
}

func (g checkout) status(ctx context.Context) (string, error) {
	return g.git(ctx, "", "status", "--porcelain=v1", "--no-renames", "--untracked-files=all", "-z")
}

// Preflight requires a clean starting point, including untracked files.
func Preflight(ctx context.Context, root string) error {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	g, err := inspect(ctx, root, "")
	if err != nil {
		return err
	}
	status, err := g.status(ctx)
	if err != nil {
		return err
	}
	if status != "" {
		return errors.New("Start local workflow commits from a clean checkout. Inspect staged, modified and untracked files.")
	}
	return nil
}

// PreflightRepair checks an existing working tree without staging it. The
// caller must independently match it to the recorded failed run's baseline.
func PreflightRepair(ctx context.Context, root string) error {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	g, err := inspect(ctx, root, "")
	if err != nil {
		return err
	}
	_, _, err = g.changes(ctx)
	return err
}

func checkFile(root *os.Root, path string) error {
	before, err := root.Lstat(path)
	if err != nil || !before.Mode().IsRegular() || !filelock.SingleLink(before) {
		return errors.New("Local commits require regular files with no links.")
	}
	file, err := filelock.OpenRootNoFollow(root, path, os.O_RDONLY, 0)
	if err != nil {
		return errors.New("Check that every changed file is readable and has no links.")
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !os.SameFile(before, info) || info.Size() > 16<<20 {
		return errors.New("Local commits require regular files up to 16 MiB with no links.")
	}
	data, err := io.ReadAll(io.LimitReader(file, info.Size()+1))
	if err != nil || int64(len(data)) != info.Size() || CredentialPattern.Match(data) {
		return errors.New("Could not screen changed files. Inspect them for credentials or concurrent edits.")
	}
	return nil
}

// changes screens the real index and working tree for both repair admission
// and the final commit. Only the latter will write the private index.
func (g checkout) changes(ctx context.Context) (string, map[string]string, error) {
	status, err := g.status(ctx)
	if err != nil || status == "" {
		return "", nil, err
	}
	root, err := os.OpenRoot(g.root)
	if err != nil {
		return "", nil, errors.New("Cannot open the project for local commit.")
	}
	defer root.Close()
	var paths strings.Builder
	expected := map[string]string{}
	for entry := range strings.SplitSeq(strings.TrimSuffix(status, "\x00"), "\x00") {
		if err := ctx.Err(); err != nil {
			return "", nil, err
		}
		if len(entry) < 4 {
			return "", nil, errors.New("Invalid Git status record.")
		}
		name := entry[3:]
		switch entry[:3] {
		case " M ":
			expected[name] = "M  "
		case " D ":
			expected[name] = "D  "
		case "?? ":
			expected[name] = "A  "
		default:
			return "", nil, errors.New("Inspect staged files, conflicts or file type changes before committing.")
		}
		if !ValidMaterial(name) {
			return "", nil, errors.New("Remove sensitive or unsupported paths from the workflow changes.")
		}
		for part := range strings.SplitSeq(strings.ToLower(name), "/") {
			switch part {
			case "node_modules", "__pycache__", ".venv", ".cache", ".pytest_cache", ".mypy_cache", ".ruff_cache",
				".ds_store", "thumbs.db", "credentials.json", ".pypirc", ".git-credentials", "id_dsa", "id_ecdsa":
				return "", nil, errors.New("Inspect dependency caches and credential files. Exclude them from workflow changes.")
			}
		}
		if entry[:3] != " D " {
			if err := checkFile(root, name); err != nil {
				return "", nil, err
			}
		}
		paths.WriteString(name)
		paths.WriteByte(0)
	}
	return paths.String(), expected, nil
}

func (g *checkout) stage(ctx context.Context, revision, lock string) (bool, error) {
	paths, expected, err := g.changes(ctx)
	if err != nil || paths == "" {
		return false, err
	}
	g.index = lock
	if _, err := g.git(ctx, "", "read-tree", revision); err != nil {
		return false, err
	}
	if _, err := g.git(ctx, paths, "add", "--all", "--pathspec-from-file=-", "--pathspec-file-nul"); err != nil {
		return false, err
	}
	staged, err := g.status(ctx)
	if err != nil {
		return false, err
	}
	changed := errors.New("Files changed during staging. Inspect the project before retrying.")
	for entry := range strings.SplitSeq(strings.TrimSuffix(staged, "\x00"), "\x00") {
		if len(entry) < 4 || expected[entry[3:]] != entry[:3] {
			return false, changed
		}
		delete(expected, entry[3:])
	}
	if len(expected) != 0 {
		return false, changed
	}
	return true, nil
}

// Commit stages only inspected paths in a private index. The workflow must
// compare the live baseline, including the real index, before the ref update.
func Commit(ctx context.Context, root, revision, message string, verify func() error) (string, error) {
	if revision == "" || !safeLine(message) || verify == nil {
		return "", errors.New("A local commit needs a verified revision and a safe one-line message.")
	}
	g, err := inspect(ctx, root, revision)
	if err != nil {
		return "", err
	}
	index := filepath.Join(root, ".git", "index")
	lock := index + ".lock"
	file, err := os.OpenFile(lock, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return "", errors.New("Cannot lock the Git index. Wait for other Git operations to finish.")
	}
	file.Close()
	defer func() {
		if lock != "" {
			// A cancelled Git command can leave the private index's own
			// temporary lock behind. Remove it while we still hold index.lock.
			_ = os.Remove(lock + ".lock")
			_ = os.Remove(lock)
		}
	}()
	changed, err := g.stage(ctx, revision, lock)
	if err != nil {
		return "", err
	}
	if !changed {
		if err := verify(); err != nil {
			return "", err
		}
		return revision, nil
	}
	tree, err := g.git(ctx, "", "write-tree")
	if err != nil {
		return "", err
	}
	next, err := g.git(ctx, message+"\n", "commit-tree", tree, "-p", revision)
	if err != nil {
		return "", err
	}
	if err := verify(); err != nil {
		return "", err
	}
	branch, err := g.git(ctx, "", "symbolic-ref", "-q", "HEAD")
	if err != nil || branch != g.branch {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		return "", errors.New("The checked-out branch changed during the local commit.")
	}
	// Complete the short ref/index transaction even if cancellation arrives
	// after verification. Git compares the old revision under its ref lock.
	finish, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	if _, err := g.git(finish, "", "update-ref", "--no-deref", "-m", "AXV workflow", g.branch, next, revision); err != nil {
		return "", err
	}
	if os.Rename(lock, index) != nil {
		return next, errors.New("Git recorded the commit but could not replace the index. Inspect HEAD and staged files before recovery.")
	}
	lock = ""
	return next, nil
}
