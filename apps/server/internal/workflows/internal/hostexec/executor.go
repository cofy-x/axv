// Package hostexec supervises structured Codex invocations and owner-approved host checks.
package hostexec

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"

	"github.com/cofy-x/axv/apps/server/internal/platform/filelock"
)

// ErrInterrupted marks a lost or ambiguous execution receipt. An owner must
// inspect project state before any replacement can be authorized.
var ErrInterrupted = errors.New("Workflow execution interrupted")

// Invocation.ID is reserved durably before launch. Resume is a provider UUID
// selected from an earlier successful attempt, never a user-provided alias.
type Invocation struct {
	ID, Root, Prompt, Resume string
	Model, ReasoningEffort   string
	Schema                   []byte
	Write, Blind, Retain     bool
	Materials, Command       []string
	Started                  func(thread string) error
	Progress                 *Progress
}

type Receipt struct {
	Thread      string
	Output      []byte
	Tokens      int64
	CheckDigest string
	Diagnostic  string
}

const maxDiagnosticBytes = 4 << 10

var (
	ansiEscapePattern   = regexp.MustCompile(`\x1b\[[0-9;]*[a-zA-Z]`)
	isoTimestampPattern = regexp.MustCompile(`\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\b`)
	durationPattern     = regexp.MustCompile(`\b\d+(?:\.\d+)?(?:ms|us|ns|s|m|h)\b`)
	hexAddressPattern   = regexp.MustCompile(`\b0x[0-9a-fA-F]{4,}\b`)
	whitespacePattern   = regexp.MustCompile(`\s+`)
)

// tailBuffer retains only the last limit bytes written to it so large check
// logs never consume unbounded memory.
type tailBuffer struct {
	mu    sync.Mutex
	limit int
	data  []byte
}

func (b *tailBuffer) Write(p []byte) (int, error) {
	n := len(p)
	if n == 0 || b.limit <= 0 {
		return n, nil
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if n >= b.limit {
		b.data = append(b.data[:0], p[n-b.limit:]...)
		return n, nil
	}
	if excess := len(b.data) + n - b.limit; excess > 0 {
		b.data = append(b.data[:0], b.data[excess:]...)
	}
	b.data = append(b.data, p...)
	return n, nil
}

func (b *tailBuffer) Bytes() []byte {
	b.mu.Lock()
	defer b.mu.Unlock()
	return append([]byte(nil), b.data...)
}

// NormalizeCheckOutput strips volatile tokens (ANSI colors, timestamps,
// durations, hex pointers, extra whitespace) so repeated failures produce a
// stable digest for no-progress detection.
func NormalizeCheckOutput(raw []byte) string {
	s := ansiEscapePattern.ReplaceAllString(string(raw), "")
	s = isoTimestampPattern.ReplaceAllString(s, "<time>")
	s = durationPattern.ReplaceAllString(s, "<dur>")
	s = hexAddressPattern.ReplaceAllString(s, "<hex>")
	s = whitespacePattern.ReplaceAllString(s, " ")
	return strings.TrimSpace(s)
}

// ErrCheckFailed indicates an actual check returned a negative verdict.
var ErrCheckFailed = errors.New("Trusted command failed")

type Executor struct {
	dir, proxy    string
	validMaterial func(string) bool
}

func New(dir, proxy string, validMaterial func(string) bool) *Executor {
	return &Executor{dir: dir, proxy: proxy, validMaterial: validMaterial}
}

func (e *Executor) lease(id string) (*os.File, bool, error) {
	if id == "" || e.dir == "" || os.MkdirAll(e.dir, 0700) != nil {
		return nil, false, errors.New("Workflow process directory unavailable")
	}
	// Hash the durable attempt ID instead of treating it as a path. Never
	// replace or unlink a lock while an orphaned worker might still own it.
	path := filepath.Join(e.dir, fmt.Sprintf("%x.lock", sha256.Sum256([]byte(id))))
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, false, errors.New("Workflow process lock unavailable")
	}
	owned, err := filelock.TryLockFile(f)
	if err != nil || !owned {
		f.Close()
		return nil, !owned, err
	}
	return f, false, nil
}

func (e *Executor) Busy(id string) (bool, error) {
	f, busy, err := e.lease(id)
	if f != nil {
		defer f.Close()
		// The former owner has exited. Drop transient output and staged
		// blind materials left by abrupt desktop loss, under the same lock.
		if os.RemoveAll(f.Name()+".work") != nil {
			return false, errors.New("Cannot remove interrupted workflow scratch files")
		}
	}
	return busy, err
}

func (e *Executor) Execute(ctx context.Context, in Invocation) (Receipt, error) {
	if !filepath.IsAbs(in.Root) {
		return Receipt{}, errors.New("An absolute project root is required")
	}
	lease, busy, err := e.lease(in.ID)
	if err != nil || busy {
		return Receipt{}, errors.New("Cannot acquire the workflow attempt lock")
	}
	defer lease.Close()
	if len(in.Command) != 0 {
		return runCheck(ctx, in, lease)
	}
	return e.runCodex(ctx, in, lease)
}

// Trusted checks run with native host authority. Only owner-authorized argv
// reaches this path. Never interpolate prompt or agent text into a command.
func runCheck(ctx context.Context, in Invocation, lease *os.File) (Receipt, error) {
	if in.Blind || in.Resume != "" {
		return Receipt{}, errors.New("Invalid trusted command context")
	}
	cmd := exec.CommandContext(ctx, in.Command[0], in.Command[1:]...)
	cmd.Dir = in.Root
	cmd.Env = environment("PATH", "HOME", "USER", "LANG", "LC_ALL", "TMPDIR")
	digest := sha256.New()
	tail := &tailBuffer{limit: maxDiagnosticBytes}
	writers := []io.Writer{digest, tail}
	if in.Progress != nil {
		writers = append(writers, checkOutput{in.Progress})
	}
	cmd.Stdout = io.MultiWriter(writers...)
	// Keep stdout and stderr on one pipe, in the same order used for the receipt.
	cmd.Stderr = cmd.Stdout
	if cmd.Err != nil {
		return Receipt{}, errors.New("Trusted command unavailable on the AXV host")
	}
	if in.Started != nil && in.Started("command") != nil {
		return Receipt{}, errors.New("Could not record command start")
	}
	err := runOwned(ctx, cmd, lease)
	result := Receipt{Thread: "command", Output: fmt.Appendf(nil, "%x", digest.Sum(nil))}
	if err != nil {
		if ctx.Err() != nil {
			return result, ctx.Err()
		}
		if errors.Is(err, exec.ErrWaitDelay) || processInterrupted(cmd) {
			return result, fmt.Errorf("%w: trusted command lost its process or output stream", ErrInterrupted)
		}
		if cmd.ProcessState == nil || cmd.ProcessState.ExitCode() == 126 || cmd.ProcessState.ExitCode() == 127 {
			return result, errors.New("Trusted command unavailable on the AXV host")
		}
		code := cmd.ProcessState.ExitCode()
		rawTail := tail.Bytes()
		result.Diagnostic = string(rawTail)
		result.CheckDigest = fmt.Sprintf("exit:%d:%x", code, sha256.Sum256([]byte(NormalizeCheckOutput(rawTail))))
		return result, fmt.Errorf("%w (exit %d, output SHA-256 %s)", ErrCheckFailed, code, result.Output)
	}
	return result, nil
}

// A signal delivered directly to the child is reported by the POSIX group
// leader as 128+signal. Treat ambiguous high exit codes conservatively.
func processInterrupted(cmd *exec.Cmd) bool {
	return cmd.ProcessState != nil && (cmd.ProcessState.ExitCode() < 0 || cmd.ProcessState.ExitCode() > 128)
}

func environment(keys ...string) []string {
	env := []string{"NO_COLOR=1", "TERM=dumb"}
	for _, key := range keys {
		if value := os.Getenv(key); value != "" {
			if key == "PATH" {
				var dirs []string
				for _, dir := range filepath.SplitList(value) {
					if filepath.IsAbs(dir) {
						dirs = append(dirs, dir)
					}
				}
				value = strings.Join(dirs, string(os.PathListSeparator))
			}
			env = append(env, key+"="+value)
		}
	}
	return env
}
