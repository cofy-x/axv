package tasks

import (
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/cofy-x/axv/apps/server/internal/guest/internal/projectfs"
)

// The task's process lifetime belongs to the guest supervisor, not a request.
// Loss of this supervisor makes an attempt interrupted; recovery never relaunches it.
func (t *Manager) run(record *Record, runtime *guestTaskRuntime) {
	defer t.wg.Done()
	defer close(runtime.done)
	var group Group
	var log *os.File
	var cmd *exec.Cmd
	var finished chan error
	processExited := false
	var runErr error
	defer func() {
		t.finalizeRun(record, runtime, group, log, cmd, processExited, runErr)
	}()
	root, rootInfo, _, err := t.host.OpenProjectFiles(record.ProjectFileScope, false)
	if err != nil {
		runErr = err
		return
	}
	defer root.Close()
	name, ok, err := t.resolveRunDirectoryName(record, root, rootInfo)
	if err != nil || !ok {
		runErr = err
		return
	}
	dir, dirInfo, err := projectfs.Directory(root, name)
	if err != nil {
		runErr = err
		return
	}
	defer dir.Close()
	cwd, err := dir.Open(".")
	if err != nil {
		runErr = err
		return
	}
	defer cwd.Close()
	group, err = t.groups.Create(GroupName(record.AttemptID), record.Spec.Limits)
	if err != nil {
		runErr = err
		return
	}
	log, err = t.openAndSyncLog(record)
	if err != nil {
		runErr = err
		return
	}
	cmd = t.buildRunCommand(record, cwd, log)
	if err = group.Configure(cmd); err != nil {
		runErr = err
		return
	}
	if err = t.verifyLaunchDirectory(record, root, rootInfo, name, dirInfo); err != nil {
		runErr = err
		return
	}
	started, stopWatchdog, err := t.startRunProcess(record, runtime, group, cmd)
	if stopWatchdog != nil {
		defer stopWatchdog()
	}
	if err != nil {
		runErr = err
		if cmd.Process != nil {
			processExited, runErr = waitFailedReceiptExit(group, started, runErr)
		}
		return
	}
	finished = started
	processExited, runErr = t.monitorRunProcess(record, runtime, group, finished)
}

func (t *Manager) finalizeRun(record *Record, runtime *guestTaskRuntime, group Group, log *os.File, cmd *exec.Cmd, processExited bool, runErr error) {
	var cleanupErr error
	if group != nil {
		if err := stopTaskGroup(group); err != nil {
			cleanupErr = fmt.Errorf("clean original task cgroup: %w", err)
			runErr = errors.Join(runErr, cleanupErr)
		}
		group.Close()
	}
	if record.Spec.Initialization != nil && runErr == nil {
		runErr = t.verifyInitializedRoot(record)
	}
	if log != nil {
		runErr = errors.Join(runErr, log.Sync(), log.Close())
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	status, reason := "succeeded", ""
	if runErr != nil {
		status, reason = "failed", runErr.Error()
		var exit *exec.ExitError
		if record.Spec.Initialization != nil && record.Spec.Initialization.Repository != "" && errors.As(runErr, &exit) {
			reason = "Clone failed. Check the repository URL and guest authentication. The created directory was preserved for inspection."
		}
	}
	if record.StopReason != "" {
		status, reason = "failed", record.StopReason
		if reason == "cancelled" {
			status = "cancelled"
		} else if reason == "executor_stopped" {
			status = "interrupted"
		}
	}
	if record.StopReason == "" && runtime.timedOut.Load() {
		status, reason = "failed", "timeout"
	}
	if cleanupErr != nil {
		status, reason = "interrupted", "Task termination could not be confirmed: "+cleanupErr.Error()
		t.fault = cleanupErr
	}
	if processExited && cmd != nil && cmd.ProcessState != nil {
		code := cmd.ProcessState.ExitCode()
		record.ExitCode = &code
	}
	now := time.Now().UTC()
	record.Status, record.Reason, record.FinishedAt = status, boundedTaskReason(reason), &now
	_ = t.persistLocked()
	delete(t.active, record.AttemptID)
}

func (t *Manager) resolveRunDirectoryName(record *Record, root *os.Root, rootInfo os.FileInfo) (string, bool, error) {
	name, _ := projectfs.Relative(record.Spec.Directory, true)
	intent := record.Spec.Initialization
	if intent == nil {
		return name, true, nil
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if record.StopReason != "" || t.closed || t.fault != nil {
		return "", false, nil
	}
	created, err := t.createInitializationRoot(record, root, rootInfo)
	if err == nil {
		record.CreatedRoot = created
		err = t.persistLocked()
	}
	if err != nil {
		return "", false, err
	}
	return intent.Directory, true, nil
}

func (t *Manager) openAndSyncLog(record *Record) (*os.File, error) {
	log, err := t.openLog(record, true)
	if err == nil {
		err = log.Sync()
	}
	if err == nil {
		err = syncTaskDirectory(t.root)
	}
	if err != nil {
		if log != nil {
			_ = log.Close()
		}
		return nil, err
	}
	return log, nil
}

func (t *Manager) buildRunCommand(record *Record, cwd *os.File, log *os.File) *exec.Cmd {
	var cmd *exec.Cmd
	if intent := record.Spec.Initialization; intent != nil {
		cmd = InitializationCommand(intent)
		// Git diagnostics can contain credentials returned by a remote server.
		// The durable typed outcome and a bounded safe reason replace raw output.
		cmd.Stdout, cmd.Stderr = io.Discard, io.Discard
	} else {
		argv := record.Spec.Argv
		// Authenticated task submission intentionally chooses the guest command.
		// Execute its literal argv in the verified project directory.
		cmd = exec.Command(argv[0], argv[1:]...)
		writer := &guestTaskLogWriter{tasks: t, record: record, file: log}
		cmd.Stdout, cmd.Stderr = writer, writer
	}
	cmd.Dir = taskCommandDirectory(cwd)
	cmd.WaitDelay = 2 * time.Second
	return cmd
}

func (t *Manager) verifyLaunchDirectory(record *Record, root *os.Root, rootInfo os.FileInfo, name string, dirInfo os.FileInfo) error {
	if err := t.host.VerifyProjectFiles(record.ProjectFileScope, rootInfo); err != nil {
		return err
	}
	selected, current, err := projectfs.Directory(root, name)
	if selected != nil {
		selected.Close()
	}
	if err == nil && !os.SameFile(dirInfo, current) {
		return projectfs.Problem(409, "project_changed", "The task starting directory changed before launch.")
	}
	return err
}

func (t *Manager) startRunProcess(record *Record, runtime *guestTaskRuntime, group Group, cmd *exec.Cmd) (chan error, func(), error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if record.StopReason != "" || t.closed || t.fault != nil {
		if t.closed && record.StopReason == "" {
			record.StopReason = "executor_stopped"
		}
		if t.fault != nil {
			return nil, nil, t.fault
		}
		return nil, nil, errors.New(record.StopReason)
	}
	record.LogReady, record.LaunchIntent = true, true
	err := t.persistLocked()
	if err == nil {
		err = cmd.Start()
	}
	if err != nil {
		return nil, nil, err
	}
	now := time.Now().UTC()
	record.Status, record.StartedAt = "running", &now
	finished := make(chan error, 1)
	go func() { finished <- cmd.Wait() }()
	// This watchdog never waits for the journal mutex. A slow or failed
	// receipt fsync must not let the command exceed its execution deadline.
	watchdogDone := make(chan struct{})
	watchdog := time.AfterFunc(time.Duration(record.Spec.Limits.TimeoutSeconds)*time.Second, func() {
		defer close(watchdogDone)
		runtime.timedOut.Store(true)
		_ = group.Kill()
		select {
		case runtime.wake <- struct{}{}:
		default:
		}
	})
	stopWatchdog := func() {
		if !watchdog.Stop() {
			<-watchdogDone
		}
	}
	err = t.persistLocked()
	return finished, stopWatchdog, err
}

func waitFailedReceiptExit(group Group, finished <-chan error, runErr error) (bool, error) {
	_ = group.Kill()
	select {
	case waitErr := <-finished:
		return true, errors.Join(runErr, waitErr)
	case <-time.After(3 * time.Second):
		return false, errors.Join(runErr, errors.New("task exit could not be confirmed after a failed receipt write"))
	}
}

func (t *Manager) monitorRunProcess(record *Record, runtime *guestTaskRuntime, group Group, finished <-chan error) (bool, error) {
	tick := time.NewTicker(100 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case runErr := <-finished:
			resourceReason, _, eventErr := group.Events()
			if resourceReason != "" || eventErr != nil {
				t.mu.Lock()
				if resourceReason == "" {
					resourceReason = "resource_control_unavailable"
				}
				_ = t.requestStopLocked(record, resourceReason)
				t.mu.Unlock()
			}
			return true, runErr
		case <-t.host.Context().Done():
			t.mu.Lock()
			_ = t.requestStopLocked(record, "executor_stopped")
			t.mu.Unlock()
		case <-tick.C:
			reason, _, err := group.Events()
			if err != nil {
				reason = "resource_control_unavailable"
			}
			if reason != "" {
				t.mu.Lock()
				_ = t.requestStopLocked(record, reason)
				t.mu.Unlock()
			}
		case <-runtime.wake:
		}
		t.mu.Lock()
		stop := record.StopReason != "" || runtime.timedOut.Load() || t.fault != nil || t.closed
		t.mu.Unlock()
		if stop {
			if err := group.Kill(); err != nil {
				return false, err
			}
			select {
			case waitErr := <-finished:
				return true, waitErr
			case <-time.After(3 * time.Second):
				return false, errors.New("the original task did not exit after cgroup cancellation")
			}
		}
	}
}

type guestTaskLogWriter struct {
	tasks  *Manager
	record *Record
	file   *os.File
}

func (w *guestTaskLogWriter) Write(data []byte) (int, error) {
	t := w.tasks
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.fault != nil {
		return 0, t.fault
	}
	if Final(w.record.Status) {
		return 0, errors.New("the task's durable log is already finalized")
	}
	remaining := w.record.Spec.Limits.MaxLogBytes - w.record.LogBytes
	written, err := w.file.Write(data[:min(int64(len(data)), remaining)])
	err = errors.Join(err, w.file.Sync())
	w.record.LogBytes += int64(written)
	if written != len(data) && err == nil {
		w.record.LogLimited = true
		err = io.ErrShortWrite
	}
	if err != nil {
		reason := "log_write_failed: " + err.Error()
		if w.record.LogLimited {
			reason = "log_limit"
		}
		_ = t.requestStopLocked(w.record, reason)
	}
	if persistErr := t.persistLocked(); err == nil {
		err = persistErr
	}
	return written, err
}

func stopTaskGroup(group Group) error {
	if err := group.Kill(); err != nil {
		return err
	}
	deadline := time.Now().Add(3 * time.Second)
	for {
		_, populated, err := group.Events()
		if err != nil {
			return err
		}
		if !populated {
			return group.Remove()
		}
		if time.Now().After(deadline) {
			return errors.New("the original task cgroup did not become empty after cancellation")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func boundedTaskReason(reason string) string {
	reason = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return ' '
		}
		return r
	}, reason)
	if len(reason) <= 4096 {
		return reason
	}
	reason = reason[:4096]
	for !utf8.ValidString(reason) {
		reason = reason[:len(reason)-1]
	}
	return reason
}
