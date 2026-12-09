// Package reviewgit fetches and extracts immutable Git commit snapshots for pull request reviews.
package reviewgit

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"os"
	"os/exec"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/cofy-x/axv/apps/server/internal/githubreview/internal/reviewmodel"
	"github.com/cofy-x/axv/apps/server/internal/platform/limitedbuffer"
)

const (
	maxReviewPatch = 192 << 10
	maxSourceFile  = 32 << 10
	maxSourceGroup = 48 << 10
)

var (
	reviewHunk = regexp.MustCompile(`^@@ -([0-9]+)(?:,[0-9]+)? \+([0-9]+)(?:,[0-9]+)? @@`)
)

// Source holds a bounded related source excerpt captured from the verified PR head.
type Source struct {
	Path string `json:"path"`
	Text string `json:"text"`
}

// Snapshot contains the immutable patch, line anchors, and related source for one diff.
type Snapshot struct {
	Patch   string
	Anchors Anchors
	Source  []Source
}

// Anchors tracks valid diff lines per file for the base and head sides of a patch.
type Anchors struct {
	Base map[string]map[int]bool
	Head map[string]map[int]bool
}

// Empty reports whether neither side of the diff contains any anchored lines.
func (a Anchors) Empty() bool { return len(a.Base) == 0 && len(a.Head) == 0 }

// Git runs isolated bare Git commands against an ephemeral object store directory.
type Git struct {
	Dir string
}

// Command configures an isolated git subprocess for local inspection or scoped GitHub fetch.
// Keep the object store private and never check out PR content. GitHub is the
// only remote and only fetch receives its credential.
func (g Git) Command(ctx context.Context, token string, args ...string) *exec.Cmd {
	command := exec.CommandContext(ctx, "git", args...)
	command.Dir = g.Dir
	command.WaitDelay = time.Second
	command.Env = append(reviewmodel.CLIEnvironment("git", ""),
		"HOME="+g.Dir, "USERPROFILE="+g.Dir, "XDG_CONFIG_HOME="+g.Dir,
		"GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL="+os.DevNull,
		"GIT_ALLOW_PROTOCOL=https", "GIT_TERMINAL_PROMPT=0", "GIT_NO_REPLACE_OBJECTS=1", "GIT_ATTR_NOSYSTEM=1",
		"LC_ALL=C", "GIT_CONFIG_COUNT=4",
		"GIT_CONFIG_KEY_0=core.hooksPath", "GIT_CONFIG_VALUE_0="+os.DevNull,
		"GIT_CONFIG_KEY_1=credential.helper", "GIT_CONFIG_VALUE_1=",
		"GIT_CONFIG_KEY_2=http.followRedirects", "GIT_CONFIG_VALUE_2=false",
		"GIT_CONFIG_KEY_3=core.attributesFile", "GIT_CONFIG_VALUE_3="+os.DevNull,
	)
	if token != "" {
		encoded := base64.StdEncoding.EncodeToString([]byte("x-access-token:" + token))
		command.Env = append(command.Env, "GIT_CONFIG_COUNT=5",
			"GIT_CONFIG_KEY_4=http.https://github.com/.extraHeader",
			"GIT_CONFIG_VALUE_4=Authorization: Basic "+encoded)
	}
	return command
}

// Fetch initializes a bare repository and fetches the exact base and head commits, returning their merge base.
func (g Git) Fetch(ctx context.Context, target reviewmodel.Target, token string) (string, error) {
	if !target.Valid() {
		return "", errors.New("GitHub returned an invalid review target")
	}
	if err := g.Command(ctx, "", "init", "--bare", "--template=", "--object-format=sha1").Run(); err != nil {
		return "", reviewmodel.ReviewProcessError(ctx, "Could not initialize the PR source cache. Check that Git is installed.")
	}
	remote := "https://github.com/" + target.Repository + ".git"
	for _, depth := range []string{"64", "256", "1024"} {
		fetch := g.Command(ctx, token, "fetch", "--no-tags", "--no-recurse-submodules", "--no-auto-gc", "--no-write-fetch-head", "--depth="+depth, "--",
			remote, target.BaseSHA, target.HeadSHA)
		if err := fetch.Run(); err != nil {
			return "", reviewmodel.ReviewProcessError(ctx, "Could not fetch the exact PR commits. Check GitHub access and whether the PR has changed.")
		}
		base, err := g.Output(ctx, 64, "merge-base", target.BaseSHA, target.HeadSHA)
		if err == nil && reviewmodel.CommitSHA.MatchString(strings.TrimSpace(string(base))) {
			return strings.TrimSpace(string(base)), nil
		}
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
	}
	return "", errors.New("Could not find a common ancestor within 1,024 commits of the PR revisions")
}

// Output runs a read-only git command and returns stdout up to limit bytes.
func (g Git) Output(ctx context.Context, limit int, args ...string) ([]byte, error) {
	command := g.Command(ctx, "", args...)
	output := limitedbuffer.Buffer{Limit: limit}
	command.Stdout = &output
	err := command.Run()
	if output.Truncated {
		return nil, reviewmodel.ErrReviewOutputLimit
	}
	if err != nil {
		return nil, err
	}
	return output.Data, nil
}

// Snapshot reads the bounded three-dot diff, hunk anchors, and related head source excerpts.
func (g Git) Snapshot(ctx context.Context, base, head string) (Snapshot, error) {
	patch, err := g.Output(ctx, maxReviewPatch, "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--submodule=short", "--find-renames", base, head, "--")
	if errors.Is(err, reviewmodel.ErrReviewOutputLimit) {
		return Snapshot{}, errors.New("The PR diff exceeds the 192 KiB review limit")
	}
	if err != nil {
		return Snapshot{}, reviewmodel.ReviewProcessError(ctx, "Could not read the exact PR diff")
	}
	anchors, changed := diffAnchors(patch)
	if anchors.Empty() {
		return Snapshot{Patch: string(patch), Anchors: anchors}, nil
	}
	source, err := g.reviewSources(ctx, head, changed)
	if err != nil {
		return Snapshot{}, err
	}
	return Snapshot{Patch: string(patch), Anchors: anchors, Source: source}, nil
}

// ScenarioOffersForDiff filters approved verification scenarios to paths present in the diff anchors.
func ScenarioOffersForDiff(offers []reviewmodel.ReviewScenarioOffer, anchors Anchors) []reviewmodel.ReviewScenarioOffer {
	var relevant []reviewmodel.ReviewScenarioOffer
	for _, offer := range offers {
		paths := anchors.Head
		if offer.Side == "base" {
			paths = anchors.Base
		}
		if len(paths[offer.Path]) != 0 {
			relevant = append(relevant, offer)
		}
	}
	return relevant
}

// Use exact locations from the patch, mapping context to the head side and
// deleted lines to the base side. An old path can differ after a rename.
func diffAnchors(patch []byte) (Anchors, []string) {
	anchors := Anchors{Base: map[string]map[int]bool{}, Head: map[string]map[int]bool{}}
	var paths []string
	seen := map[string]bool{}
	var oldPath, newPath string
	var oldLine, newLine int
	inHunk := false
	for entry := range strings.SplitSeq(string(patch), "\n") {
		switch {
		case strings.HasPrefix(entry, "diff --git "):
			oldPath, newPath, inHunk = "", "", false
		case !inHunk && strings.HasPrefix(entry, "--- "):
			oldPath = reviewPatchPath(strings.TrimPrefix(entry, "--- "), "a/")
		case !inHunk && strings.HasPrefix(entry, "+++ "):
			newPath = reviewPatchPath(strings.TrimPrefix(entry, "+++ "), "b/")
		case strings.HasPrefix(entry, "@@ "):
			match := reviewHunk.FindStringSubmatch(entry)
			inHunk = len(match) == 3
			if inHunk {
				oldLine, _ = strconv.Atoi(match[1])
				newLine, _ = strconv.Atoi(match[2])
				filename := newPath
				if filename == "" {
					filename = oldPath
				}
				if filename != "" && !seen[filename] {
					seen[filename] = true
					paths = append(paths, filename)
				}
			}
		case inHunk && entry != "":
			switch entry[0] {
			case '+':
				addReviewAnchor(anchors.Head, newPath, newLine)
				newLine++
			case '-':
				addReviewAnchor(anchors.Base, oldPath, oldLine)
				oldLine++
			case ' ':
				addReviewAnchor(anchors.Head, newPath, newLine)
				oldLine++
				newLine++
			}
		}
	}
	return anchors, paths
}

func addReviewAnchor(side map[string]map[int]bool, filename string, line int) {
	if filename == "" || line <= 0 {
		return
	}
	if side[filename] == nil {
		side[filename] = map[int]bool{}
	}
	side[filename][line] = true
}

func reviewPatchPath(raw, prefix string) string {
	raw = strings.TrimSuffix(raw, "\t")
	if strings.HasPrefix(raw, `"`) {
		unquoted, err := strconv.Unquote(raw)
		if err != nil {
			return ""
		}
		raw = unquoted
	}
	filename, ok := strings.CutPrefix(raw, prefix)
	if !ok || !reviewmodel.ValidReviewPath(filename) {
		return ""
	}
	return filename
}

type reviewBlob struct {
	path string
	sha  string
	size int
}

func reviewTree(tree []byte) []reviewBlob {
	var blobs []reviewBlob
	for entry := range strings.SplitSeq(string(tree), "\x00") {
		meta, filename, ok := strings.Cut(entry, "\t")
		parts := strings.Fields(meta)
		if !ok || len(parts) != 4 || (parts[0] != "100644" && parts[0] != "100755") || parts[1] != "blob" || !reviewmodel.CommitSHA.MatchString(parts[2]) {
			continue
		}
		size, err := strconv.Atoi(parts[3])
		if err == nil && size > 0 && size <= maxSourceFile && reviewmodel.ValidReviewPath(filename) {
			blobs = append(blobs, reviewBlob{path: filename, sha: parts[2], size: size})
		}
	}
	return blobs
}

func (g Git) reviewSources(ctx context.Context, head string, changed []string) ([]Source, error) {
	tree, err := g.Output(ctx, 8<<20, "ls-tree", "-r", "-l", "-z", "--full-tree", head)
	if err != nil {
		return nil, reviewmodel.ReviewProcessError(ctx, "Could not enumerate the exact PR source tree within its size limit")
	}
	blobs := reviewTree(tree)
	byPath := make(map[string]reviewBlob, len(blobs))
	for _, blob := range blobs {
		byPath[blob.path] = blob
	}
	changedPaths := make(map[string]bool, len(changed))
	directories := map[string]bool{}
	for _, filename := range changed {
		changedPaths[filename] = true
		directories[path.Dir(filename)] = true
	}
	var direct, related []reviewBlob
	for _, filename := range changed {
		if blob, ok := byPath[filename]; ok {
			direct = append(direct, blob)
		}
	}
	for _, blob := range blobs {
		if !changedPaths[blob.path] && directories[path.Dir(blob.path)] {
			related = append(related, blob)
		}
	}
	var source []Source
	for _, group := range [][]reviewBlob{direct, related} {
		budget, files := maxSourceGroup, 12
		for _, blob := range group {
			if files == 0 || budget == 0 {
				break
			}
			if blob.size > budget {
				continue
			}
			data, err := g.Output(ctx, maxSourceFile, "cat-file", "blob", blob.sha)
			if err != nil {
				return nil, reviewmodel.ReviewProcessError(ctx, "Could not read related source from the exact PR commit")
			}
			files--
			if bytes.IndexByte(data, 0) >= 0 || !utf8.Valid(data) {
				continue
			}
			budget -= len(data)
			source = append(source, Source{Path: blob.path, Text: string(data)})
		}
	}
	return source, nil
}
