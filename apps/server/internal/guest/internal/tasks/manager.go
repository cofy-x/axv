package tasks

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/cofy-x/axv/apps/server/internal/guest/internal/projectfs"
	"github.com/cofy-x/axv/apps/server/internal/guest/protocol"
	"github.com/cofy-x/axv/apps/server/internal/platform/atomicfile"
	"github.com/cofy-x/axv/apps/server/internal/platform/filelock"
	"github.com/cofy-x/axv/apps/server/internal/platform/jsonunicode"
)

const MaxRecords = 256
const maxGuestTaskJournal = 8 << 20
const maxGuestTaskLogs = 256 << 20
const guestTaskFinalHeadroom = 32 << 10

var guestTaskID = regexp.MustCompile(`^[A-Za-z0-9_-]{8,128}$`)

type Host interface {
	Context() context.Context
	MachineID() string
	BootID() string
	InstanceID() string
	HasCapability(string) bool
	OpenProjectFiles(protocol.ProjectFileScope, bool) (*os.Root, fs.FileInfo, string, error)
	VerifyProjectFiles(protocol.ProjectFileScope, fs.FileInfo) error
}

type Group interface {
	Configure(*exec.Cmd) error
	Kill() error
	Events() (string, bool, error)
	Remove() error
	Close() error
}

type Groups interface {
	Create(string, protocol.TaskLimits) (Group, error)
	Existing(string) (Group, error)
}

type Record struct {
	protocol.TaskExecution
	LogReady     bool   `json:"logReady"`
	LaunchIntent bool   `json:"launchIntent"`
	StopReason   string `json:"stopReason,omitempty"`
}

type Journal struct {
	Version   int                `json:"version"`
	MachineID string             `json:"machineId"`
	Attempts  map[string]*Record `json:"attempts"`
}

type guestTaskRuntime struct {
	wake     chan struct{}
	done     chan struct{}
	timedOut atomic.Bool
}

type Manager struct {
	host      Host
	mu        sync.Mutex
	root      string
	journal   Journal
	groups    Groups
	lock      *os.File
	active    map[string]*guestTaskRuntime
	closed    bool
	fault     error
	closeOnce sync.Once
	wg        sync.WaitGroup
	// Tests inject publication failures without weakening the production path.
	publish func(string, []byte, os.FileMode) error
}

func Final(status string) bool {
	return status == "succeeded" || status == "failed" || status == "cancelled" || status == "interrupted"
}

func GroupName(attempt string) string { return "attempt-" + projectfs.Digest([]byte(attempt)) }

func validateGuestTaskIdentity(id protocol.TaskIdentity) error {
	if !guestTaskID.MatchString(id.TaskID) || !guestTaskID.MatchString(id.AttemptID) || id.BootID == "" || id.InstanceID == "" || id.RootIdentity == "" {
		return projectfs.Problem(400, "invalid_request", "A complete original task, attempt and guest identity is required.")
	}
	for _, value := range []string{id.BootID, id.InstanceID, id.RootIdentity} {
		if len(value) > 128 || !utf8.ValidString(value) || strings.IndexFunc(value, unicode.IsControl) >= 0 {
			return projectfs.Problem(400, "invalid_request", "Task environment identities must be bounded UTF-8 without control characters.")
		}
	}
	_, err := projectfs.Relative(id.Root, true)
	return err
}

func ValidateSpec(spec protocol.TaskSpec) error {
	if _, err := projectfs.Relative(spec.Directory, true); err != nil {
		return err
	}
	if spec.Initialization != nil {
		if len(spec.Argv) != 0 || spec.Directory != "" || spec.Initialization.Validate() != nil {
			return projectfs.Problem(400, "invalid_request", "Typed initialization cannot contain an ordinary command or starting directory.")
		}
	} else if len(spec.Argv) == 0 || len(spec.Argv) > 128 || spec.Argv[0] == "" {
		return projectfs.Problem(400, "invalid_request", "Supply 1–128 task arguments and a nonempty executable.")
	}
	size := 0
	for _, arg := range spec.Argv {
		size += len(arg)
		if !utf8.ValidString(arg) || strings.ContainsRune(arg, 0) {
			return projectfs.Problem(400, "invalid_request", "Task arguments require valid UTF-8 without NUL.")
		}
	}
	l := spec.Limits
	if size > 32<<10 || l.TimeoutSeconds < 1 || l.TimeoutSeconds > 86400 || l.CPUs < 1 || l.CPUs > 128 || l.MemoryMiB < 64 || l.MemoryMiB > 1<<20 || l.MaxProcesses < 2 || l.MaxProcesses > 256 || l.MaxLogBytes < 1024 || l.MaxLogBytes > 8<<20 {
		return projectfs.Problem(400, "invalid_request", "Task arguments or explicit resource limits are outside their supported range.")
	}
	return nil
}

func SubmitIdentity(in protocol.TaskSubmit) protocol.TaskIdentity {
	return protocol.TaskIdentity{ProjectFileScope: in.ProjectFileScope, TaskID: in.TaskID, AttemptID: in.AttemptID}
}

func CopyExecution(record *Record) protocol.TaskExecution {
	result := record.TaskExecution
	result.Spec.Argv = append([]string{}, result.Spec.Argv...)
	if result.Spec.Initialization != nil {
		intent := *result.Spec.Initialization
		result.Spec.Initialization = &intent
	}
	if result.CreatedRoot != nil {
		root := *result.CreatedRoot
		result.CreatedRoot = &root
	}
	return result
}

func (t *Manager) persistLocked() error {
	data, err := json.Marshal(t.journal)
	if err == nil && len(data)+1 > maxGuestTaskJournal {
		err = errors.New("guest task journal exceeds its eight-MiB metadata budget")
	}
	if err == nil {
		err = t.publish(filepath.Join(t.root, "state.json"), append(data, '\n'), 0600)
	}
	if err != nil {
		t.fault = fmt.Errorf("persist guest task state: %w", err)
	}
	return err
}

func Open(host Host, root string, groups Groups, markerUID uint32) (*Manager, error) {
	if err := CheckState(root, host.MachineID(), markerUID); err != nil {
		return nil, err
	}
	lock, err := filelock.TryLock(filepath.Join(root, ".lock"))
	if err != nil {
		return nil, err
	}
	t := &Manager{host: host, root: root, groups: groups, lock: lock, active: map[string]*guestTaskRuntime{}, publish: atomicfile.Write}
	data, err := readTaskState(filepath.Join(root, "state.json"), maxGuestTaskJournal)
	if err == nil && (!jsonunicode.Valid(data) || len(data) == 0) {
		err = errors.New("guest task journal is not valid Unicode JSON")
	}
	if err == nil {
		err = decodeTaskState(data, &t.journal)
	}
	if err == nil && (t.journal.Version != 1 || t.journal.MachineID != host.MachineID() || t.journal.Attempts == nil || len(t.journal.Attempts) > MaxRecords) {
		err = errors.New("guest task journal has an unknown format, owner or capacity")
	}
	if err == nil {
		err = t.recover()
	}
	if err != nil {
		lock.Close()
		return nil, err
	}
	return t, nil
}

func (t *Manager) recover() error {
	changed := false
	reservedLogs := int64(0)
	entries, err := os.ReadDir(t.root)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if entry.Name() == "state.json" || entry.Name() == ".lock" || strings.HasPrefix(entry.Name(), ".axv-write-") {
			continue
		}
		id := strings.TrimSuffix(entry.Name(), ".log")
		if id == entry.Name() || t.journal.Attempts[id] == nil {
			return errors.New("guest task state contains unrecorded files; refusing to adopt or delete them")
		}
	}
	for id, record := range t.journal.Attempts {
		if record == nil || id != record.AttemptID || validateGuestTaskIdentity(record.TaskIdentity) != nil || ValidateSpec(record.Spec) != nil || record.CreatedAt.IsZero() || record.LogBytes < 0 || record.LogBytes > record.Spec.Limits.MaxLogBytes || record.Reason != boundedTaskReason(record.Reason) || (!Final(record.Status) && record.Status != "accepted" && record.Status != "running") || (record.Status == "running" && (!record.LogReady || !record.LaunchIntent)) || (Final(record.Status) && record.FinishedAt == nil) {
			return errors.New("guest task journal contains an invalid attempt; refusing to reset it")
		}
		if err := validateInitializationResult(record); err != nil {
			return err
		}
		reservedLogs += record.Spec.Limits.MaxLogBytes
		if reservedLogs > maxGuestTaskLogs {
			return errors.New("guest task journal exceeds its retained log quota")
		}
		log, err := t.openLog(record, false)
		if err == nil {
			info, statErr := log.Stat()
			log.Close()
			if statErr != nil || info.Size() < record.LogBytes || info.Size() > record.Spec.Limits.MaxLogBytes || (!record.LogReady && info.Size() != 0) {
				return errors.New("guest task log does not match its durable receipt")
			}
			if record.LogBytes != info.Size() {
				record.LogBytes, changed = info.Size(), true
			}
		} else if !errors.Is(err, os.ErrNotExist) || record.LogReady || record.LaunchIntent || record.LogBytes != 0 {
			return fmt.Errorf("guest task log is unavailable: %w", err)
		}
		group, err := t.groups.Existing(GroupName(id))
		if err == nil {
			if record.BootID != t.host.BootID() {
				group.Close()
				return errors.New("an old-boot task unexpectedly has a current cgroup; refusing to adopt it")
			}
			if err = stopTaskGroup(group); err != nil {
				group.Close()
				return fmt.Errorf("recover original task cgroup: %w", err)
			}
			group.Close()
		} else if !errors.Is(err, os.ErrNotExist) {
			return err
		}
		if !Final(record.Status) {
			now := time.Now().UTC()
			record.Status, record.Reason, record.FinishedAt = "interrupted", "The guest executor stopped; this attempt was not relaunched.", &now
			changed = true
		}
	}
	if changed {
		return t.persistLocked()
	}
	return nil
}

func (t *Manager) openLog(record *Record, create bool) (*os.File, error) {
	return openTaskLog(t.root, record.AttemptID+".log", create)
}

func (t *Manager) Inspect(id protocol.TaskIdentity) (protocol.TaskExecution, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	record, err := t.inspectLocked(id)
	if err != nil {
		return protocol.TaskExecution{}, err
	}
	return CopyExecution(record), nil
}

func (t *Manager) inspectLocked(id protocol.TaskIdentity) (*Record, error) {
	if err := validateGuestTaskIdentity(id); err != nil {
		return nil, err
	}
	if t.fault != nil {
		return nil, projectfs.Problem(503, "task_state_unavailable", t.fault.Error())
	}
	record := t.journal.Attempts[id.AttemptID]
	if record == nil {
		return nil, projectfs.Problem(404, "task_not_found", "The original guest task attempt was not found.")
	}
	if record.TaskIdentity != id {
		return nil, projectfs.Problem(409, "binding_changed", "The task request does not match its original execution identity.")
	}
	return record, nil
}

func (t *Manager) Submit(in protocol.TaskSubmit) (protocol.TaskExecution, error) {
	id := SubmitIdentity(in)
	if err := validateGuestTaskIdentity(id); err != nil {
		return protocol.TaskExecution{}, err
	}
	if err := ValidateSpec(in.Spec); err != nil {
		return protocol.TaskExecution{}, err
	}
	if in.Spec.Initialization != nil && !t.host.HasCapability("project-initialization") {
		return protocol.TaskExecution{}, projectfs.Problem(501, "unsupported", "The guest image does not declare typed project initialization.")
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.fault != nil || t.closed {
		return protocol.TaskExecution{}, projectfs.Problem(503, "task_state_unavailable", "The task executor is stopping or its durable state is unavailable.")
	}
	if record := t.journal.Attempts[in.AttemptID]; record != nil {
		original, _ := json.Marshal(record.Spec)
		requested, _ := json.Marshal(in.Spec)
		if record.TaskIdentity != id || string(original) != string(requested) {
			return protocol.TaskExecution{}, projectfs.Problem(409, "idempotency_conflict", "The attempt ID was already accepted with different task inputs.")
		}
		return CopyExecution(record), nil
	}
	if len(t.journal.Attempts) >= MaxRecords || len(t.active) >= 8 {
		return protocol.TaskExecution{}, projectfs.Problem(503, "task_limit", "The guest allows eight active tasks and 256 retained attempt records.")
	}
	root, _, _, err := t.host.OpenProjectFiles(in.ProjectFileScope, false)
	if err != nil {
		return protocol.TaskExecution{}, err
	}
	defer root.Close()
	dir := in.Spec.Directory
	if dir == "" {
		dir = "."
	}
	selected, _, err := projectfs.Directory(root, dir)
	if err != nil {
		return protocol.TaskExecution{}, err
	}
	defer selected.Close()
	reserved, pending := int64(0), in.Spec.Limits.MaxLogBytes
	for id, existing := range t.journal.Attempts {
		reserved += existing.Spec.Limits.MaxLogBytes
		if _, active := t.active[id]; active {
			pending += existing.Spec.Limits.MaxLogBytes - existing.LogBytes
		}
	}
	if reserved+in.Spec.Limits.MaxLogBytes > maxGuestTaskLogs {
		return protocol.TaskExecution{}, projectfs.Problem(503, "task_limit", "The guest's 256-MiB retained task-log reservation is full.")
	}
	if err := taskFreeSpace(t.root, selected, pending); err != nil {
		return protocol.TaskExecution{}, err
	}
	record := &Record{TaskExecution: protocol.TaskExecution{TaskIdentity: id, Spec: in.Spec, Status: "accepted", CreatedAt: time.Now().UTC()}}
	record.Spec.Argv = append([]string{}, in.Spec.Argv...)
	if in.Spec.Initialization != nil {
		intent := *in.Spec.Initialization
		record.Spec.Initialization = &intent
	}
	t.journal.Attempts[in.AttemptID] = record
	encoded, err := json.Marshal(t.journal)
	// A valid 4096-byte reason can expand to 24 KiB when JSON escapes '<', '>'
	// and '&'. Reserve that final growth before durably accepting execution.
	if err != nil || len(encoded)+1+guestTaskFinalHeadroom*len(t.journal.Attempts) > maxGuestTaskJournal {
		delete(t.journal.Attempts, in.AttemptID)
		return protocol.TaskExecution{}, projectfs.Problem(503, "task_limit", "The guest task journal metadata budget is full.")
	}
	if err := t.persistLocked(); err != nil {
		return protocol.TaskExecution{}, err
	}
	runtime := &guestTaskRuntime{wake: make(chan struct{}, 1), done: make(chan struct{})}
	t.active[in.AttemptID] = runtime
	t.wg.Add(1)
	go t.run(record, runtime)
	return CopyExecution(record), nil
}

func (t *Manager) requestStopLocked(record *Record, reason string) error {
	if Final(record.Status) {
		return nil
	}
	if record.StopReason == "" {
		record.StopReason = reason
		if err := t.persistLocked(); err != nil {
			return err
		}
	}
	if runtime := t.active[record.AttemptID]; runtime != nil {
		select {
		case runtime.wake <- struct{}{}:
		default:
		}
	}
	return nil
}

func (t *Manager) Cancel(id protocol.TaskIdentity) (protocol.TaskExecution, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	record, err := t.inspectLocked(id)
	if err != nil {
		return protocol.TaskExecution{}, err
	}
	if id.BootID != t.host.BootID() || id.InstanceID != t.host.InstanceID() {
		return protocol.TaskExecution{}, projectfs.Problem(409, "binding_changed", "The original task executor is no longer current; cancellation was not redirected.")
	}
	if err := t.requestStopLocked(record, "cancelled"); err != nil {
		return protocol.TaskExecution{}, err
	}
	return CopyExecution(record), nil
}

func (t *Manager) Logs(in protocol.TaskLogRequest) (protocol.TaskLog, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	record, err := t.inspectLocked(in.TaskIdentity)
	if err != nil {
		return protocol.TaskLog{}, err
	}
	if in.Limit == 0 {
		in.Limit = 64 << 10
	}
	if in.Offset < 0 || in.Offset > record.LogBytes || in.Limit < 1 || in.Limit > 64<<10 {
		return protocol.TaskLog{}, projectfs.Problem(400, "invalid_request", "Use a retained log offset and a limit of 1–65536 bytes.")
	}
	result := protocol.TaskLog{Offset: in.Offset, NextOffset: in.Offset, LogBytes: record.LogBytes, LogLimited: record.LogLimited, Data: []byte{}}
	if record.LogBytes == in.Offset {
		return result, nil
	}
	file, err := t.openLog(record, false)
	if err != nil {
		return result, err
	}
	defer file.Close()
	result.Data = make([]byte, min(int64(in.Limit), record.LogBytes-in.Offset))
	n, err := file.ReadAt(result.Data, in.Offset)
	if err != nil || n != len(result.Data) {
		return result, fmt.Errorf("read original task log: %w", err)
	}
	result.NextOffset += int64(n)
	return result, nil
}

func (t *Manager) Close() {
	t.closeOnce.Do(func() {
		t.mu.Lock()
		t.closed = true
		for id := range t.active {
			_ = t.requestStopLocked(t.journal.Attempts[id], "executor_stopped")
		}
		t.mu.Unlock()
		t.wg.Wait()
		if groups, ok := t.groups.(io.Closer); ok {
			groups.Close()
		}
		t.lock.Close()
	})
}

func (t *Manager) Root() string { return t.root }

func (t *Manager) Groups() Groups { return t.groups }

func (t *Manager) HealthError() error {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.fault != nil {
		return t.fault
	}
	if t.closed {
		return errors.New("the task executor is stopping")
	}
	return nil
}

func (t *Manager) SetPublishForTest(fn func(string, []byte, os.FileMode) error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.publish = fn
}

func (t *Manager) SeedAttemptForTest(id string, record *Record) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.journal.Attempts[id] = record
}

func (t *Manager) SetFaultForTest(err error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.fault = err
}

func (t *Manager) FaultForTest() error {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.fault
}
