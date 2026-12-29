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
	"strings"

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
	Thread string
	Output []byte
	Tokens int64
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
	cmd.Stdout = digest
	if in.Progress != nil {
		cmd.Stdout = io.MultiWriter(digest, checkOutput{in.Progress})
	}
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
		return result, fmt.Errorf("%w (exit %d, output SHA-256 %s)", ErrCheckFailed, cmd.ProcessState.ExitCode(), result.Output)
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
