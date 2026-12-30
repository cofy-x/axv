package localgit

import (
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

type repository struct {
	*testing.T
	dir, revision string
}

func (r repository) git(args ...string) string {
	r.Helper()
	cmd := exec.CommandContext(r.Context(), "git", args...)
	cmd.Dir = r.dir
	cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "HOME=" + os.Getenv("HOME"),
		"GIT_CONFIG_NOSYSTEM=1", "GIT_OPTIONAL_LOCKS=0"}
	out, err := cmd.CombinedOutput()
	if err != nil {
		r.Fatalf("git %v: %v: %s", args, err, out)
	}
	return strings.TrimSuffix(string(out), "\n")
}

func (r repository) write(name, data string) {
	r.Helper()
	path := filepath.Join(r.dir, name)
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		r.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(data), 0600); err != nil {
		r.Fatal(err)
	}
}

func (r repository) index() []byte {
	r.Helper()
	data, err := os.ReadFile(filepath.Join(r.dir, ".git/index"))
	if err != nil {
		r.Fatal(err)
	}
	return data
}

func (r repository) assertUnchanged(index []byte) {
	r.Helper()
	if r.git("rev-parse", "HEAD") != r.revision || !bytes.Equal(index, r.index()) {
		r.Fatal("branch or real index changed")
	}
	if _, err := os.Stat(filepath.Join(r.dir, ".git/index.lock")); !os.IsNotExist(err) {
		r.Fatal("private index remains")
	}
}

func newRepo(t *testing.T) repository {
	t.Helper()
	t.Setenv("HOME", t.TempDir())
	t.Setenv("XDG_CONFIG_HOME", os.Getenv("HOME"))
	r := repository{T: t, dir: t.TempDir()}
	r.git("init", "--quiet", "--template=")
	r.git("config", "user.name", "AXV Test")
	r.git("config", "user.email", "axv@example.invalid")
	r.write("tracked", "first\n")
	r.write("obsolete", "remove me\n")
	r.write(".gitignore", "ignored/\n")
	r.git("add", ".")
	r.git("commit", "--quiet", "-m", "Initialize")
	r.revision = r.git("rev-parse", "HEAD")
	return r
}

func verified() error { return nil }

func TestPreflightRepairOnlyInspectsEligibleChanges(t *testing.T) {
	r := newRepo(t)
	index := r.index()
	if err := PreflightRepair(t.Context(), r.dir); err != nil {
		t.Fatal(err)
	}
	r.write("tracked", "partially completed\n")
	r.write("scene/new file", "untracked\n")
	r.write("ignored/.env", "ignored")
	if err := os.Remove(filepath.Join(r.dir, "obsolete")); err != nil {
		t.Fatal(err)
	}
	status := r.git("status", "--porcelain", "-uall")
	objects := r.git("count-objects", "-v")
	if err := PreflightRepair(t.Context(), r.dir); err != nil {
		t.Fatal(err)
	}
	if r.git("status", "--porcelain", "-uall") != status || r.git("count-objects", "-v") != objects {
		t.Fatal("repair inspection changed the working tree or wrote Git objects")
	}
	r.assertUnchanged(index)
	if err := Preflight(t.Context(), r.dir); err == nil {
		t.Fatal("ordinary start accepted unstaged changes")
	}
}

func TestCommitUsesPrivateIndexAndOnlyLocalGit(t *testing.T) {
	r := newRepo(t)
	index := r.index()
	r.write("ignored/.env", "not part of the commit")
	for _, hook := range []string{"pre-commit", "post-commit", "reference-transaction", "fsmonitor", "sign"} {
		name := ".git/hooks/" + hook
		r.write(name, "#!/bin/sh\ntouch unexpected\nexit 1\n")
		if err := os.Chmod(filepath.Join(r.dir, name), 0700); err != nil {
			t.Fatal(err)
		}
	}
	r.git("config", "core.fsmonitor", ".git/hooks/fsmonitor")
	r.git("config", "commit.gpgSign", "true")
	r.git("config", "gpg.program", ".git/hooks/sign")
	t.Setenv("GIT_DIR", filepath.Join(t.TempDir(), "elsewhere"))
	t.Setenv("GIT_INDEX_FILE", filepath.Join(t.TempDir(), "elsewhere"))
	if err := Preflight(t.Context(), r.dir); err != nil {
		t.Fatal(err)
	}
	r.write("tracked", "second\n")
	r.write("dir/new file", "created\n")
	r.write(":literal", "literal pathspec\n")
	if err := os.Remove(filepath.Join(r.dir, "obsolete")); err != nil {
		t.Fatal(err)
	}
	checked := false
	next, err := Commit(t.Context(), r.dir, r.revision, "Record one cycle", func() error {
		checked = true
		if !bytes.Equal(index, r.index()) || r.git("rev-parse", "HEAD") != r.revision {
			t.Fatal("baseline changed before verification")
		}
		if _, err := Commit(t.Context(), r.dir, r.revision, "Concurrent", verified); err == nil {
			t.Fatal("concurrent checkout mutation allowed")
		}
		return nil
	})
	if err != nil || !checked || next == r.revision || next != r.git("rev-parse", "HEAD") {
		t.Fatalf("commit = %q, verified = %v, err = %v", next, checked, err)
	}
	r.git("config", "--unset", "core.fsmonitor")
	if got := r.git("status", "--porcelain"); got != "" {
		t.Fatalf("unexpected remaining files or hook execution: %s", got)
	}
	if files := r.git("ls-tree", "--name-only", "-r", "HEAD"); files != ".gitignore\n:literal\ndir/new file\ntracked" ||
		r.git("show", "HEAD:tracked") != "second" || r.git("rev-parse", "HEAD^") != r.revision ||
		r.git("log", "-1", "--format=%s") != "Record one cycle" {
		t.Fatalf("unexpected commit or parent: %s", files)
	}
	r.revision = next
	index = r.index()
	if same, err := Commit(t.Context(), r.dir, next, "No changes", verified); err != nil || same != next {
		t.Fatalf("no-op commit = %q, %v", same, err)
	}
	if _, err := Commit(t.Context(), r.dir, next, "No changes", func() error { return errors.New("blocked") }); err == nil {
		t.Fatal("skipped the no-op baseline check")
	}
	r.assertUnchanged(index)
}

func TestRefuseUnsafeCheckoutOrUnexpectedStaging(t *testing.T) {
	for name, setup := range map[string]func(repository){
		"staged only": func(r repository) {
			r.write("new", "staged")
			r.git("add", "new")
		},
		"staged": func(r repository) {
			r.write("tracked", "owner change")
			r.git("add", "tracked")
			r.write("tracked", "more changes")
		},
		"intent to add": func(r repository) {
			r.write("new", "owner change")
			r.git("add", "-N", "new")
		},
		"detached":             func(r repository) { r.git("checkout", "--detach", "--quiet") },
		"merge":                func(r repository) { r.write(".git/MERGE_HEAD", r.revision+"\n") },
		"missing identity":     func(r repository) { r.git("config", "--unset", "user.email") },
		"skip worktree":        func(r repository) { r.git("update-index", "--skip-worktree", "tracked") },
		"assume unchanged":     func(r repository) { r.git("update-index", "--assume-unchanged", "tracked") },
		"untracked credential": func(r repository) { r.write(".env.local", "fake") },
		"modified credential":  func(r repository) { r.write("tracked", "password = placeholderValue") },
		"dependency cache":     func(r repository) { r.write("node_modules/dep", "cache") },
		"oversized file": func(r repository) {
			if err := os.Truncate(filepath.Join(r.dir, "tracked"), 16<<20+1); err != nil {
				r.Fatal(err)
			}
		},
		"symlink": func(r repository) {
			if err := os.Symlink("tracked", filepath.Join(r.dir, "new")); err != nil {
				r.Fatal(err)
			}
		},
		"hard link": func(r repository) {
			if err := os.Link(filepath.Join(r.dir, "tracked"), filepath.Join(r.dir, "new")); err != nil {
				r.Fatal(err)
			}
		},
	} {
		t.Run(name, func(t *testing.T) {
			r := newRepo(t)
			setup(r)
			index := r.index()
			if err := Preflight(t.Context(), r.dir); err == nil {
				t.Fatal("unexpectedly authorized a run")
			}
			if err := PreflightRepair(t.Context(), r.dir); err == nil {
				t.Fatal("unexpectedly permitted repair")
			}
			if _, err := Commit(t.Context(), r.dir, r.revision, "Check", verified); err == nil {
				t.Fatal("unexpectedly recorded a commit")
			}
			r.assertUnchanged(index)
		})
	}
}

func TestPreflightRequiresOriginalRepository(t *testing.T) {
	r := newRepo(t)
	r.write("sub/project", "new")
	path := filepath.Join(r.dir, "sub")
	for _, dir := range []string{r.dir, path} {
		if err := Preflight(t.Context(), dir); err == nil {
			t.Fatal("accepted dirty repository or nested project")
		}
	}
	if err := os.Symlink(filepath.Join(r.dir, ".git"), filepath.Join(path, ".git")); err != nil {
		t.Fatal(err)
	}
	if err := Preflight(t.Context(), path); err == nil {
		t.Fatal("followed linked .git directory")
	}
	r.git("config", "core.worktree", t.TempDir())
	if err := Preflight(t.Context(), r.dir); err == nil {
		t.Fatal("followed a redirected checkout")
	}
	r.dir = t.TempDir()
	r.git("init", "--quiet", "--template=")
	if err := Preflight(t.Context(), r.dir); err == nil {
		t.Fatal("accepted unborn HEAD")
	}
}

func TestVerificationAndRevisionGuard(t *testing.T) {
	r := newRepo(t)
	r.write("tracked", "verified project")
	index := r.index()
	if _, err := Commit(t.Context(), r.dir, "HEAD", "Check", verified); err == nil {
		t.Fatal("accepted symbolic revision")
	}
	blocked := errors.New("changed baseline")
	if _, err := Commit(t.Context(), r.dir, r.revision, "Check", func() error { return blocked }); !errors.Is(err, blocked) {
		t.Fatalf("missing baseline error: %v", err)
	}
	r.assertUnchanged(index)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	if _, err := Commit(ctx, r.dir, r.revision, "Check", func() error { cancel(); return nil }); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancel = %v", err)
	}
	r.assertUnchanged(index)
	r.git("branch", "unrelated")
	if _, err := Commit(t.Context(), r.dir, r.revision, "Check", func() error {
		r.git("symbolic-ref", "HEAD", "refs/heads/unrelated")
		return nil
	}); err == nil {
		t.Fatal("committed to another branch at the same revision")
	}
	r.assertUnchanged(index)
	moved := r.git("commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "External change")
	if _, err := Commit(t.Context(), r.dir, r.revision, "Check", func() error {
		r.git("update-ref", "HEAD", moved, r.revision)
		return nil
	}); err == nil {
		t.Fatal("overwrote concurrent revision")
	}
	r.revision = moved
	r.assertUnchanged(index)
}

func TestOwnerIdentityAndPermissions(t *testing.T) {
	r := newRepo(t)
	r.git("config", "--unset", "user.name")
	r.git("config", "--unset", "user.email")
	r.git("config", "--global", "user.name", "Test Owner")
	r.git("config", "--global", "user.email", "owner@example.invalid")
	if err := Preflight(t.Context(), r.dir); err != nil {
		t.Fatal(err)
	}
	r.write("new", "review this")
	index := r.index()
	for _, message := range []string{"", "one\ntwo", "secret=placeholderValue"} {
		if _, err := Commit(t.Context(), r.dir, r.revision, message, verified); err == nil {
			t.Fatal("accepted invalid commit message")
		}
	}
	if _, err := Commit(t.Context(), r.dir, r.revision, "Check", nil); err == nil {
		t.Fatal("committed without verification")
	}
	r.assertUnchanged(index)
	r.write(".git/index.lock", "owner")
	if _, err := Commit(t.Context(), r.dir, r.revision, "Check", verified); err == nil {
		t.Fatal("committed over an existing lock")
	}
	data, err := os.ReadFile(filepath.Join(r.dir, ".git/index.lock"))
	if err != nil || string(data) != "owner" {
		t.Fatal("removed or overwrote another process's lock")
	}
}

func TestNeverInvokeConfiguredCleanFilter(t *testing.T) {
	r := newRepo(t)
	r.git("config", "filter.external.clean", "touch unexpected && cat")
	r.write(".gitattributes", "tracked filter=external\n")
	r.write("tracked", "changed")
	index := r.index()
	if _, err := Commit(t.Context(), r.dir, r.revision, "Check", verified); err == nil {
		t.Fatal("accepted custom filter")
	}
	if _, err := os.Stat(filepath.Join(r.dir, "unexpected")); !os.IsNotExist(err) {
		t.Fatal("Git executed an external filter")
	}
	r.assertUnchanged(index)
}

func TestCredentialHelpersReduceFalsePositives(t *testing.T) {
	for _, benign := range []string{
		"password: string",
		"secret: boolean",
		"password = undefined",
		"api_key: ********",
		"secret: xxxxxxxx",
	} {
		if HasCredentialText(benign) {
			t.Errorf("unexpected false positive for %q", benign)
		}
	}
	for _, suspicious := range []string{
		"password = placeholderValue",
		"secret=placeholderValue",
		"bearer abcdefghijkl1234",
	} {
		if !HasCredentialText(suspicious) {
			t.Errorf("expected credential match for %q", suspicious)
		}
	}
	if got := RedactCredentials("token secret=placeholderValue ok"); strings.Contains(got, "placeholderValue") || !strings.Contains(got, "[redacted]") {
		t.Fatalf("unexpected redaction: %q", got)
	}
}
