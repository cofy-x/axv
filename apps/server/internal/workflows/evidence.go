package workflows

import (
	"context"
	"crypto/sha256"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/platform/filelock"
	"github.com/cofy-x/axv/apps/server/internal/platform/limitedbuffer"
	"github.com/cofy-x/axv/apps/server/internal/projectfiles"
	"github.com/cofy-x/axv/apps/server/internal/storage"
)

func containsPath(parent, child string) bool {
	rel, err := filepath.Rel(parent, child)
	return err == nil && filepath.IsLocal(rel)
}
func (s *Service) project(ctx context.Context, id string) (storage.ProjectRef, error) {
	p, err := s.projects.Project(ctx, id)
	if err != nil || p.Kind != "host" || p.RootIdentity == "" {
		return p, Problem("Choose a registered host project. VM workflow execution is unavailable.")
	}
	if containsPath(p.RootPath, s.dir) || containsPath(filepath.Dir(s.dir), p.RootPath) {
		return p, Problem("Keep projects separate from AXV service data.")
	}
	root, err := projectfiles.OpenRoot(p)
	if err != nil {
		return p, Problem("The registered root changed or is unavailable. Inspect it in Project Files.")
	}
	root.Close()
	return p, nil
}

func (s *Service) interactive(ctx context.Context, p storage.ProjectRef) bool {
	sessions, err := s.projects.CodexSessions(ctx)
	if err != nil {
		return true
	}
	for _, v := range sessions {
		if slices.Contains([]string{"starting", "running", "stopping"}, v.Status) && (containsPath(v.ProjectPath, p.RootPath) || containsPath(p.RootPath, v.ProjectPath)) {
			return true
		}
	}
	return false
}

func hashFile(root *os.Root, name string, maxBytes int64) (Artifact, error) {
	before, err := root.Lstat(name)
	if err != nil || !before.Mode().IsRegular() || !filelock.SingleLink(before) {
		return Artifact{}, Problem("Expected a regular file with no links.")
	}
	f, err := filelock.OpenRootNoFollow(root, name, os.O_RDONLY, 0)
	if err != nil {
		return Artifact{}, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !os.SameFile(before, info) || !info.Mode().IsRegular() || info.Size() > maxBytes {
		return Artifact{}, Problem("File is unavailable or too large.")
	}
	h := sha256.New()
	size, err := io.Copy(h, io.LimitReader(f, info.Size()+1))
	if err != nil || size != info.Size() {
		return Artifact{}, Problem("File changed during inspection.")
	}
	return Artifact{name, fmt.Sprintf("%x", h.Sum(nil)), size}, nil
}

func evidence(p storage.ProjectRef, paths []string) ([]Artifact, error) {
	root, err := projectfiles.OpenRoot(p)
	if err != nil {
		return nil, Problem("Check the registered project directory.")
	}
	defer root.Close()
	var artifacts []Artifact
	seen := map[string]bool{}
	for _, path := range paths {
		if !validMaterial(path) {
			return nil, Problem("Invalid or sensitive artifact path.")
		}
		if seen[path] {
			continue
		}
		seen[path] = true
		a, err := hashFile(root, path, 512<<20)
		if err != nil {
			return nil, Problem("Missing, oversized or unreadable evidence: " + path)
		}
		artifacts = append(artifacts, a)
	}
	return artifacts, nil
}

func verifyArtifacts(p storage.ProjectRef, it *Iteration) error {
	latest := map[string]Artifact{}
	for _, a := range it.Attempts {
		if a.Status == "passed" {
			for _, v := range a.Artifacts {
				latest[v.Path] = v
			}
		}
	}
	names := make([]string, 0, len(latest))
	for k := range latest {
		names = append(names, k)
	}
	found, err := evidence(p, names)
	if err != nil {
		return err
	}
	for _, v := range found {
		if v != latest[v.Path] {
			return Problem("Evidence changed without a new report: " + v.Path)
		}
	}
	return nil
}

// Check untracked files too. Do not traverse symlinks, dependency caches or
// Git object databases. Explicit artifact paths are verified separately.
func baseline(ctx context.Context, p storage.ProjectRef) (Baseline, error) {
	root, err := projectfiles.OpenRoot(p)
	if err != nil {
		return Baseline{}, Problem("Project root changed or is missing.")
	}
	defer root.Close()
	var b Baseline
	h := sha256.New()
	if _, err = root.Lstat(".git"); err == nil {
		check, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		git := func(args ...string) (string, error) {
			cmd := exec.CommandContext(check, "git", append([]string{"-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"}, args...)...)
			cmd.Dir = p.RootPath
			cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=/dev/null", "GIT_OPTIONAL_LOCKS=0", "GIT_TERMINAL_PROMPT=0", "GIT_ALLOW_PROTOCOL=", "GIT_NO_LAZY_FETCH=1"}
			data := limitedbuffer.Buffer{Limit: 16 << 20}
			cmd.Stdout = &data
			err := cmd.Run()
			if data.Truncated {
				return "", Problem("Git metadata exceeds 16 MiB.")
			}
			return strings.TrimSpace(string(data.Data)), err
		}
		b.Revision, err = git("rev-parse", "--verify", "HEAD")
		if err != nil {
			if _, err = git("symbolic-ref", "HEAD"); err != nil {
				return b, Problem("Unable to verify the Git revision. Check Git and the working directory.")
			}
			b.Revision = "unborn"
		}
		b.Branch, _ = git("symbolic-ref", "-q", "HEAD")
		if _, err := root.Lstat(".git/index"); err == nil {
			// Hash the staged entries, not volatile stat data refreshed by git status.
			index, err := git("ls-files", "-v", "--stage", "-z")
			if err != nil {
				return b, Problem("Unable to check the Git index.")
			}
			b.Index = fmt.Sprintf("%x", sha256.Sum256([]byte(index)))
		}
	} else if !os.IsNotExist(err) {
		return b, Problem("Unable to inspect Git metadata.")
	}
	count := 0
	remaining := int64(2 << 30)
	err = fs.WalkDir(root.FS(), ".", func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if err = ctx.Err(); err != nil {
			return err
		}
		if d.Name() == ".git" || d.IsDir() && slices.Contains([]string{"node_modules", "__pycache__", ".venv", ".cache"}, d.Name()) {
			if d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		count++
		if count > 100000 {
			return Problem("Project exceeds the 100,000 entry baseline limit.")
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		fmt.Fprintf(h, "%q %s ", path, info.Mode())
		if info.Mode().IsRegular() {
			a, err := hashFile(root, path, remaining)
			if err != nil {
				return err
			}
			remaining -= a.Size
			fmt.Fprintln(h, a.SHA256)
		} else if info.Mode()&fs.ModeSymlink != 0 {
			to, err := root.Readlink(path)
			if err != nil {
				return err
			}
			fmt.Fprintf(h, "%q\n", to)
		}
		return nil
	})
	if err != nil {
		return b, Problem("Cannot establish a stable, readable project baseline within 100,000 entries and 2 GiB.")
	}
	b.Digest = fmt.Sprintf("%x", h.Sum(nil))
	return b, nil
}

type ArtifactStatus struct {
	Path   string `json:"path"`
	Status string `json:"status"`
}

func (s *Service) Artifacts(ctx context.Context, id string, iteration int) ([]ArtifactStatus, error) {
	r, err := s.Run(id)
	if err != nil {
		return nil, err
	}
	if iteration < 1 || iteration > r.Iteration {
		return nil, stale
	}
	p, err := s.project(ctx, r.ProjectID)
	if err != nil {
		return nil, err
	}
	it := &r.Iterations[iteration-1]
	seen := map[string]bool{}
	var out []ArtifactStatus
	for _, a := range slices.Backward(it.Attempts) {
		for _, v := range a.Artifacts {
			if seen[v.Path] {
				continue
			}
			seen[v.Path] = true
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			current, err := evidence(p, []string{v.Path})
			state := "verified"
			if err != nil {
				state = "missing"
			} else if current[0] != v {
				state = "changed"
			}
			out = append(out, ArtifactStatus{v.Path, state})
		}
	}
	return out, nil
}
