//go:build linux

package guest

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/guest/internal/tasks"
	"github.com/cofy-x/axv/apps/server/internal/guest/protocol"
	"github.com/cofy-x/axv/apps/server/internal/platform/atomicfile"
	"golang.org/x/sys/unix"
)

// Fake controls exercise receipt/crash/log lifecycle without claiming kernel
// enforcement. Native guest acceptance separately checks real delegated cgroups.
type fakeTaskGroups struct {
	mu     sync.Mutex
	groups map[string]*fakeTaskGroup
	kills  map[string]int
}

type fakeTaskGroup struct {
	owner  *fakeTaskGroups
	name   string
	cmd    *exec.Cmd
	reason string
}

func (m *fakeTaskGroups) Create(name string, _ protocol.TaskLimits) (tasks.Group, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, exists := m.groups[name]; exists {
		return nil, os.ErrExist
	}
	g := &fakeTaskGroup{owner: m, name: name}
	m.groups[name] = g
	return g, nil
}
func (m *fakeTaskGroups) Existing(name string) (tasks.Group, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	g := m.groups[name]
	if g == nil {
		return nil, os.ErrNotExist
	}
	return g, nil
}
func (g *fakeTaskGroup) Configure(cmd *exec.Cmd) error {
	g.cmd = cmd
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	return nil
}
func (g *fakeTaskGroup) Kill() error {
	g.owner.mu.Lock()
	g.owner.kills[g.name]++
	g.owner.mu.Unlock()
	if g.cmd != nil && g.cmd.Process != nil {
		if err := syscall.Kill(-g.cmd.Process.Pid, syscall.SIGKILL); err != nil && !errors.Is(err, syscall.ESRCH) {
			return err
		}
	}
	return nil
}
func (g *fakeTaskGroup) Events() (string, bool, error) {
	g.owner.mu.Lock()
	defer g.owner.mu.Unlock()
	return g.reason, false, nil
}
func (g *fakeTaskGroup) Remove() error {
	g.owner.mu.Lock()
	defer g.owner.mu.Unlock()
	delete(g.owner.groups, g.name)
	return nil
}
func (g *fakeTaskGroup) Close() error { return nil }

func taskFixture(t *testing.T) (*service, protocol.ProjectFileScope, *fakeTaskGroups) {
	t.Helper()
	s := testService(t, "project-files", "project-tasks")
	parent := t.TempDir()
	if err := os.Chmod(parent, 0755); err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(parent, "tasks")
	if err := os.Mkdir(root, 0700); err != nil {
		t.Fatal(err)
	}
	owner := struct {
		Version   int    `json:"version"`
		MachineID string `json:"machineId"`
	}{1, s.config.MachineID}
	data, _ := json.Marshal(owner)
	if err := atomicfile.Write(filepath.Join(parent, "tasks.owner"), data, 0644); err != nil {
		t.Fatal(err)
	}
	data, _ = json.Marshal(tasks.Journal{Version: 1, MachineID: s.config.MachineID, Attempts: map[string]*tasks.Record{}})
	if err := atomicfile.Write(filepath.Join(root, "state.json"), data, 0600); err != nil {
		t.Fatal(err)
	}
	groups := &fakeTaskGroups{groups: map[string]*fakeTaskGroup{}, kills: map[string]int{}}
	var err error
	s.tasks, err = tasks.Open(s.taskHost(), root, groups, uint32(os.Geteuid()))
	if err != nil {
		t.Fatal(err)
	}
	return s, projectFileScope(t, s, ""), groups
}

func taskSubmission(scope protocol.ProjectFileScope, suffix, script string) protocol.TaskSubmit {
	return protocol.TaskSubmit{ProjectFileScope: scope, TaskID: "task-" + suffix, AttemptID: "attempt-" + suffix, Spec: protocol.TaskSpec{Argv: []string{"/bin/sh", "-c", script}, Limits: protocol.TaskLimits{TimeoutSeconds: 5, CPUs: 1, MemoryMiB: 64, MaxProcesses: 8, MaxLogBytes: 1 << 20}}}
}

func waitTask(t *testing.T, s *service, id protocol.TaskIdentity, predicate func(protocol.TaskExecution) bool) protocol.TaskExecution {
	t.Helper()
	deadline := time.Now().Add(8 * time.Second)
	for {
		result, err := s.tasks.Inspect(id)
		if err != nil {
			t.Fatal(err)
		}
		if predicate(result) {
			return result
		}
		if time.Now().After(deadline) {
			t.Fatalf("task condition timed out: %+v", result)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func taskHTTP(t *testing.T, s *service, action string, input any) *httptest.ResponseRecorder {
	t.Helper()
	data, err := json.Marshal(input)
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest("POST", "/v1/project-tasks/"+action, strings.NewReader(string(data)))
	r.Header.Set("Authorization", "Bearer "+s.config.Token)
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	s.handler().ServeHTTP(w, r)
	return w
}

func TestProjectTasksDurableReceiptAndByteExactLogs(t *testing.T) {
	s, scope, _ := taskFixture(t)
	in := taskSubmission(scope, "durable", `printf x >> launches; printf '\377A\000B'; printf ERR >&2`)
	first, err := s.tasks.Submit(in)
	if err != nil || first.Status != "accepted" {
		t.Fatalf("acceptance = %+v, %v", first, err)
	}
	if _, err := s.tasks.Submit(in); err != nil {
		t.Fatal(err)
	}
	changed := in
	changed.Spec.Argv = []string{"/bin/false"}
	w := taskHTTP(t, s, "submit", changed)
	assertProblem(t, w, 409, "idempotency_conflict")
	final := waitTask(t, s, first.TaskIdentity, func(e protocol.TaskExecution) bool { return tasks.Final(e.Status) })
	if final.Status != "succeeded" || final.ExitCode == nil || *final.ExitCode != 0 {
		t.Fatalf("final receipt = %+v", final)
	}
	log, err := s.tasks.Logs(protocol.TaskLogRequest{TaskIdentity: first.TaskIdentity, Limit: 3})
	if err != nil || string(log.Data) != "\xffA\x00" || log.NextOffset != 3 {
		t.Fatalf("first exact log page = %+v, %v", log, err)
	}
	log, err = s.tasks.Logs(protocol.TaskLogRequest{TaskIdentity: first.TaskIdentity, Offset: log.NextOffset})
	if err != nil || string(log.Data) != "BERR" || log.NextOffset != 7 {
		t.Fatalf("second exact log page = %+v, %v", log, err)
	}
	data, err := os.ReadFile(filepath.Join(s.config.ProjectRoot, "launches"))
	if err != nil || string(data) != "x" {
		t.Fatalf("duplicate receipt repeated execution: %q, %v", data, err)
	}
	root := s.tasks.Root()
	s.tasks.Close()
	replacement := newService(context.Background(), s.config, s.bootID, []string{"project-tasks"}, func() error { return nil }, nil)
	t.Cleanup(replacement.close)
	replacement.tasks, err = tasks.Open(replacement.taskHost(), root, &fakeTaskGroups{groups: map[string]*fakeTaskGroup{}, kills: map[string]int{}}, uint32(os.Geteuid()))
	if err != nil {
		t.Fatal(err)
	}
	if w := taskHTTP(t, replacement, "inspect", first.TaskIdentity); w.Code != 200 {
		t.Fatalf("historical receipt unavailable after executor restart: %d: %s", w.Code, w.Body)
	}
	assertProblem(t, taskHTTP(t, replacement, "cancel", first.TaskIdentity), 409, "binding_changed")
	if _, err := replacement.tasks.Submit(in); err != nil {
		t.Fatalf("durable receipt replay requires no relaunch: %v", err)
	}
}

func TestProjectTasksCancellationAddressesOnlyOriginalAttempt(t *testing.T) {
	s, scope, groups := taskFixture(t)
	first := taskSubmission(scope, "cancel-one", "printf ready; sleep 30")
	second := taskSubmission(scope, "cancel-two", "printf ready; sleep 30")
	for _, in := range []protocol.TaskSubmit{first, second} {
		if _, err := s.tasks.Submit(in); err != nil {
			t.Fatal(err)
		}
		waitTask(t, s, tasks.SubmitIdentity(in), func(e protocol.TaskExecution) bool { return e.Status == "running" && e.LogBytes > 0 })
	}
	stale := tasks.SubmitIdentity(first)
	stale.InstanceID += "-old"
	assertProblem(t, taskHTTP(t, s, "cancel", stale), 409, "binding_changed")
	if _, err := s.tasks.Cancel(tasks.SubmitIdentity(first)); err != nil {
		t.Fatal(err)
	}
	final := waitTask(t, s, tasks.SubmitIdentity(first), func(e protocol.TaskExecution) bool { return tasks.Final(e.Status) })
	if final.Status != "cancelled" {
		t.Fatalf("cancelled receipt = %+v", final)
	}
	waitTask(t, s, tasks.SubmitIdentity(second), func(e protocol.TaskExecution) bool { return e.Status == "running" })
	groups.mu.Lock()
	killedSecond := groups.kills[tasks.GroupName(second.AttemptID)]
	groups.mu.Unlock()
	if killedSecond != 0 {
		t.Fatal("cancelling one task killed another task's group")
	}
	if _, err := s.tasks.Cancel(tasks.SubmitIdentity(second)); err != nil {
		t.Fatal(err)
	}
	waitTask(t, s, tasks.SubmitIdentity(second), func(e protocol.TaskExecution) bool { return tasks.Final(e.Status) })
}

func TestProjectTaskLogTimeoutAndResourceFailures(t *testing.T) {
	for _, test := range []struct{ name, script, expected string }{
		{"log", "head -c 2048 /dev/zero", "log_limit"},
		{"timeout", "sleep 30", "timeout"},
		{"memory", "printf ready; sleep 30", "memory_limit"},
		{"process", "printf ready; sleep 30", "process_limit"},
	} {
		t.Run(test.name, func(t *testing.T) {
			s, scope, groups := taskFixture(t)
			in := taskSubmission(scope, "limits-"+test.name, test.script)
			if test.name == "log" {
				in.Spec.Limits.MaxLogBytes = 1024
			}
			if test.name == "timeout" {
				in.Spec.Limits.TimeoutSeconds = 1
			}
			if _, err := s.tasks.Submit(in); err != nil {
				t.Fatal(err)
			}
			if test.name == "memory" || test.name == "process" {
				waitTask(t, s, tasks.SubmitIdentity(in), func(e protocol.TaskExecution) bool { return e.Status == "running" && e.LogBytes > 0 })
				groups.mu.Lock()
				groups.groups[tasks.GroupName(in.AttemptID)].reason = test.expected
				groups.mu.Unlock()
			}
			final := waitTask(t, s, tasks.SubmitIdentity(in), func(e protocol.TaskExecution) bool { return tasks.Final(e.Status) })
			if final.Status != "failed" || final.Reason != test.expected {
				t.Fatalf("resource failure = %+v", final)
			}
			if test.name == "log" && (!final.LogLimited || final.LogBytes != 1024) {
				t.Fatalf("log was not bounded exactly: %+v", final)
			}
		})
	}
}

func TestProjectTasksRecoverAcceptedAndRunningWithoutRelaunch(t *testing.T) {
	for _, status := range []string{"accepted", "running"} {
		t.Run(status, func(t *testing.T) {
			s, scope, groups := taskFixture(t)
			root := s.tasks.Root()
			s.tasks.Close()
			in := taskSubmission(scope, "recover-"+status, "printf bad >> relaunched")
			record := &tasks.Record{TaskExecution: protocol.TaskExecution{TaskIdentity: tasks.SubmitIdentity(in), Spec: in.Spec, Status: status, CreatedAt: time.Now().UTC()}}
			if status == "running" {
				record.LaunchIntent, record.LogReady = true, true
				if err := os.WriteFile(filepath.Join(root, in.AttemptID+".log"), []byte("retained"), 0600); err != nil {
					t.Fatal(err)
				}
				record.LogBytes = 8
			}
			journal := tasks.Journal{Version: 1, MachineID: s.config.MachineID, Attempts: map[string]*tasks.Record{in.AttemptID: record}}
			data, _ := json.Marshal(journal)
			if err := atomicfile.Write(filepath.Join(root, "state.json"), data, 0600); err != nil {
				t.Fatal(err)
			}
			var err error
			s.tasks, err = tasks.Open(s.taskHost(), root, groups, uint32(os.Geteuid()))
			if err != nil {
				t.Fatal(err)
			}
			actual := waitTask(t, s, record.TaskIdentity, func(e protocol.TaskExecution) bool { return tasks.Final(e.Status) })
			if actual.Status != "interrupted" {
				t.Fatalf("recovery invented an outcome: %+v", actual)
			}
			if _, err := s.tasks.Submit(in); err != nil {
				t.Fatal(err)
			}
			if _, err := os.Stat(filepath.Join(s.config.ProjectRoot, "relaunched")); !os.IsNotExist(err) {
				t.Fatalf("recovery relaunched old work: %v", err)
			}
		})
	}
}

func TestProjectTaskStateErrorsAreVisibleWithoutReset(t *testing.T) {
	for _, change := range []string{"missing", "invalid", "owner", "symlink"} {
		t.Run(change, func(t *testing.T) {
			s, _, groups := taskFixture(t)
			root := s.tasks.Root()
			s.tasks.Close()
			name := filepath.Join(root, "state.json")
			switch change {
			case "missing":
				if err := os.Remove(name); err != nil {
					t.Fatal(err)
				}
			case "invalid":
				if err := os.WriteFile(name, []byte("not JSON"), 0600); err != nil {
					t.Fatal(err)
				}
			case "owner":
				if err := os.WriteFile(filepath.Join(filepath.Dir(root), "tasks.owner"), []byte(`{"version":1,"machineId":"other"}`), 0644); err != nil {
					t.Fatal(err)
				}
			case "symlink":
				if err := os.Remove(name); err != nil {
					t.Fatal(err)
				}
				if err := os.Symlink(filepath.Join(t.TempDir(), "missing"), name); err != nil {
					t.Fatal(err)
				}
			}
			if opened, err := tasks.Open(s.taskHost(), root, groups, uint32(os.Geteuid())); err == nil {
				opened.Close()
				t.Fatal("invalid established state was adopted or reset")
			}
		})
	}
	s, scope, groups := taskFixture(t)
	s.tasks.SetPublishForTest(func(string, []byte, os.FileMode) error { return syscall.ENOSPC })
	assertProblem(t, taskHTTP(t, s, "submit", taskSubmission(scope, "disk-full", "printf bad")), 507, "disk_full")
	groups.mu.Lock()
	defer groups.mu.Unlock()
	if len(groups.groups) != 0 {
		t.Fatal("task launched despite failed durable acceptance")
	}
}

func TestProjectTaskStateRejectsFIFOsWithoutBlocking(t *testing.T) {
	for _, kind := range []string{"journal", "log", "owner"} {
		t.Run(kind, func(t *testing.T) {
			s, _, _ := taskFixture(t)
			s.tasks.Close()
			name := filepath.Join(s.tasks.Root(), "state.json")
			mode := uint32(0600)
			if kind == "log" {
				name = filepath.Join(s.tasks.Root(), "attempt-special.log")
			} else if kind == "owner" {
				name, mode = filepath.Join(filepath.Dir(s.tasks.Root()), "tasks.owner"), 0644
			}
			if err := os.Remove(name); err != nil && !os.IsNotExist(err) {
				t.Fatal(err)
			}
			if err := unix.Mkfifo(name, mode); err != nil {
				t.Fatal(err)
			}
			done := make(chan error, 1)
			go func() {
				if kind == "owner" {
					done <- tasks.CheckState(s.tasks.Root(), s.config.MachineID, uint32(os.Geteuid()))
					return
				}
				file, err := tasks.OpenRegular(name, os.O_RDONLY)
				if file != nil {
					file.Close()
				}
				done <- err
			}()
			select {
			case err := <-done:
				if err == nil {
					t.Fatal("task state accepted a FIFO as a regular file")
				}
			case <-time.After(time.Second):
				// Release a regressed blocking reader before failing the test.
				writer, err := os.OpenFile(name, os.O_WRONLY|unix.O_NONBLOCK, 0)
				if err == nil {
					writer.Close()
				}
				t.Fatal("invalid FIFO state blocked validation instead of returning an error")
			}
		})
	}
}

func TestProjectTaskRequestEnvelopeAndBindingValidation(t *testing.T) {
	s, scope, _ := taskFixture(t)
	in := taskSubmission(scope, "escaped", "")
	in.Spec.Argv = []string{"/bin/echo", strings.Repeat("\x01", (32<<10)-len("/bin/echo"))}
	w := taskHTTP(t, s, "submit", in)
	if w.Code != 200 {
		t.Fatalf("max escaped argv rejected: %d: %s", w.Code, w.Body)
	}
	waitTask(t, s, tasks.SubmitIdentity(in), func(e protocol.TaskExecution) bool { return tasks.Final(e.Status) })
	for index, change := range []func(*protocol.TaskSubmit){
		func(in *protocol.TaskSubmit) { in.BootID += "old" },
		func(in *protocol.TaskSubmit) { in.InstanceID += "old" },
		func(in *protocol.TaskSubmit) { in.RootIdentity += "old" },
		func(in *protocol.TaskSubmit) { in.Spec.Directory = "../outside" },
		func(in *protocol.TaskSubmit) { in.AttemptID = "../outside" },
	} {
		request := taskSubmission(scope, fmt.Sprintf("reject-%d", index), "printf bad")
		change(&request)
		if w := taskHTTP(t, s, "submit", request); w.Code < 400 {
			t.Fatalf("invalid task binding/path accepted: %s", w.Body)
		}
	}
}

func TestProjectTasksBoundRetainedMetadataAndLogReservations(t *testing.T) {
	for _, kind := range []string{"count", "metadata", "logs"} {
		t.Run(kind, func(t *testing.T) {
			s, scope, _ := taskFixture(t)
			count := 32
			if kind == "count" {
				count = tasks.MaxRecords
			}
			if kind == "metadata" {
				count = 40
			}
			for i := 0; i < count; i++ {
				in := taskSubmission(scope, fmt.Sprintf("retained-%04d", i), "true")
				if kind == "logs" {
					in.Spec.Limits.MaxLogBytes = 8 << 20
				}
				if kind == "metadata" {
					in.Spec.Argv = []string{"/bin/echo", strings.Repeat("\x01", (32<<10)-len("/bin/echo"))}
				}
				now := time.Now().UTC()
				s.tasks.SeedAttemptForTest(in.AttemptID, &tasks.Record{TaskExecution: protocol.TaskExecution{TaskIdentity: tasks.SubmitIdentity(in), Spec: in.Spec, Status: "failed", CreatedAt: now, FinishedAt: &now}})
			}
			assertProblem(t, taskHTTP(t, s, "submit", taskSubmission(scope, "beyond-quota", "printf bad")), 503, "task_limit")
			if err := s.tasks.FaultForTest(); err != nil {
				t.Fatalf("capacity rejection poisoned existing task history: %v", err)
			}
		})
	}
}

func TestProjectTaskActiveLimitAndRequestDetachment(t *testing.T) {
	s, scope, _ := taskFixture(t)
	for i := 0; i < 8; i++ {
		in := taskSubmission(scope, fmt.Sprintf("concurrent-%d", i), "printf ready; sleep 30")
		if _, err := s.tasks.Submit(in); err != nil {
			t.Fatal(err)
		}
	}
	assertProblem(t, taskHTTP(t, s, "submit", taskSubmission(scope, "concurrent-nine", "printf bad")), 503, "task_limit")
	s.tasks.Close()
	// A separate guest fixture proves cancelling the submit request after its
	// receipt does not become an instruction to stop the accepted command.
	s, scope, _ = taskFixture(t)
	in := taskSubmission(scope, "request-detach", "sleep 0.1; printf survived")
	data, _ := json.Marshal(in)
	ctx, cancel := context.WithCancel(t.Context())
	r := httptest.NewRequest("POST", "/v1/project-tasks/submit", strings.NewReader(string(data))).WithContext(ctx)
	r.Header.Set("Authorization", "Bearer "+s.config.Token)
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	s.handler().ServeHTTP(w, r)
	cancel()
	if w.Code != 200 {
		t.Fatalf("acceptance: %d: %s", w.Code, w.Body)
	}
	final := waitTask(t, s, tasks.SubmitIdentity(in), func(e protocol.TaskExecution) bool { return tasks.Final(e.Status) })
	if final.Status != "succeeded" || final.LogBytes != 8 {
		t.Fatalf("request cancellation stopped guest task: %+v", final)
	}
}

func TestProjectTaskCapabilityReflectsActualStateSupport(t *testing.T) {
	s := testService(t, "project-tasks")
	s.taskError = errors.New("delegated memory controller unavailable")
	w := guestRequest(s, "GET", "/v1/health", "")
	var health protocol.Health
	if err := json.Unmarshal(w.Body.Bytes(), &health); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(strings.Join(health.Capabilities, ","), "project-tasks") || !strings.Contains(health.Reason, "memory controller") {
		t.Fatalf("unusable task capability advertised: %s", w.Body)
	}
	assertProblem(t, taskHTTP(t, s, "inspect", protocol.TaskIdentity{}), 501, "unsupported")
	s, _, _ = taskFixture(t)
	s.tasks.SetFaultForTest(errors.New("sync failed"))
	w = guestRequest(s, "GET", "/v1/health", "")
	if err := json.Unmarshal(w.Body.Bytes(), &health); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(strings.Join(health.Capabilities, ","), "project-tasks") || !strings.Contains(health.Reason, "sync failed") {
		t.Fatalf("failed durable state still advertised: %s", w.Body)
	}
}

func TestTaskImageProvisioningPreservesEstablishedState(t *testing.T) {
	python, err := exec.LookPath("python3")
	if err != nil {
		t.Skip("image provisioning fixture requires Python 3")
	}
	source, err := os.ReadFile("../../../../images/guest/prepare-tasks.py")
	if err != nil {
		t.Fatal(err)
	}
	for _, change := range []string{"unchanged", "missing", "wrong-machine", "missing-owner", "symlink"} {
		t.Run(change, func(t *testing.T) {
			base := t.TempDir()
			parent := filepath.Join(base, "state")
			root := filepath.Join(parent, "tasks")
			if err := os.Mkdir(parent, 0755); err != nil {
				t.Fatal(err)
			}
			if err := os.Chmod(parent, 0755); err != nil {
				t.Fatal(err)
			}
			if err := os.Mkdir(root, 0700); err != nil {
				t.Fatal(err)
			}
			config := filepath.Join(base, "guest.json")
			if err := os.WriteFile(config, []byte(`{"machineId":"vm-fixture"}`), 0600); err != nil {
				t.Fatal(err)
			}
			// Relocate only owned fixture paths and owner IDs. The same production
			// first-use, durability and refusal logic runs under the test identity.
			code := strings.ReplaceAll(string(source), "Path('/var/lib/axv')", "Path("+strconv.Quote(parent)+")")
			code = strings.ReplaceAll(code, "Path('/etc/axv/guest.json')", "Path("+strconv.Quote(config)+")")
			uid := strconv.Itoa(os.Geteuid())
			code = strings.ReplaceAll(code, "os.geteuid() != 0", "os.geteuid() != "+uid)
			code = strings.ReplaceAll(code, "require(parent, 0,", "require(parent, "+uid+",")
			code = strings.ReplaceAll(code, "require(root, 1000,", "require(root, "+uid+",")
			code = strings.ReplaceAll(code, "require(marker, 0,", "require(marker, "+uid+",")
			code = strings.ReplaceAll(code, "require(root / 'state.json', 1000,", "require(root / 'state.json', "+uid+",")
			code = strings.ReplaceAll(code, "0o600, 1000)", "0o600, "+uid+")")
			code = strings.ReplaceAll(code, "0o644, 0)", "0o644, "+uid+")")
			code = strings.ReplaceAll(code, "owner, owner)", "owner, "+strconv.Itoa(os.Getegid())+")")
			script := filepath.Join(base, "prepare-tasks.py")
			if err := os.WriteFile(script, []byte(code), 0600); err != nil {
				t.Fatal(err)
			}
			if output, err := exec.Command(python, script).CombinedOutput(); err != nil {
				t.Fatalf("first initialization: %v: %s", err, output)
			}
			journal := filepath.Join(root, "state.json")
			original, err := os.ReadFile(journal)
			if err != nil {
				t.Fatal(err)
			}
			switch change {
			case "missing":
				if err := os.Remove(journal); err != nil {
					t.Fatal(err)
				}
			case "wrong-machine":
				if err := os.WriteFile(config, []byte(`{"machineId":"another-machine"}`), 0600); err != nil {
					t.Fatal(err)
				}
			case "missing-owner":
				if err := os.Remove(filepath.Join(parent, "tasks.owner")); err != nil {
					t.Fatal(err)
				}
			case "symlink":
				if err := os.Remove(journal); err != nil {
					t.Fatal(err)
				}
				if err := os.Symlink(filepath.Join(base, "nonexistent"), journal); err != nil {
					t.Fatal(err)
				}
			}
			output, err := exec.Command(python, script).CombinedOutput()
			if change == "unchanged" {
				if err != nil {
					t.Fatalf("repeat initialization: %v: %s", err, output)
				}
				actual, _ := os.ReadFile(journal)
				if string(actual) != string(original) {
					t.Fatal("repeat initialization changed task state")
				}
			} else if err == nil {
				t.Fatalf("provisioning silently accepted/reset %s established state", change)
			}
			if change == "missing" {
				if _, err := os.Stat(journal); !os.IsNotExist(err) {
					t.Fatalf("missing established state was reseeded: %v", err)
				}
			}
		})
	}
}

func TestProjectTaskWatchdogDoesNotWaitForReceiptSync(t *testing.T) {
	s, scope, groups := taskFixture(t)
	in := taskSubmission(scope, "blocked-receipt", "sleep 30")
	in.Spec.Limits.TimeoutSeconds = 1
	entered, release := make(chan struct{}), make(chan struct{})
	var once sync.Once
	s.tasks.SetPublishForTest(func(name string, data []byte, mode os.FileMode) error {
		if strings.Contains(string(data), `"status":"running"`) {
			once.Do(func() { close(entered); <-release })
		}
		return atomicfile.Write(name, data, mode)
	})
	if _, err := s.tasks.Submit(in); err != nil {
		t.Fatal(err)
	}
	select {
	case <-entered:
	case <-time.After(3 * time.Second):
		t.Fatal("running receipt was not reached")
	}
	// The state mutex is held by the simulated fsync. Enforcement must still
	// reach only this attempt's cgroup while that durable write is stalled.
	deadline := time.Now().Add(2500 * time.Millisecond)
	killed := false
	for time.Now().Before(deadline) {
		groups.mu.Lock()
		killed = groups.kills[tasks.GroupName(in.AttemptID)] > 0
		groups.mu.Unlock()
		if killed {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	close(release)
	if !killed {
		t.Fatal("journal sync blocked deadline enforcement")
	}
	final := waitTask(t, s, tasks.SubmitIdentity(in), func(e protocol.TaskExecution) bool { return tasks.Final(e.Status) })
	if final.Status != "failed" || final.Reason != "timeout" {
		t.Fatalf("deadline result = %+v", final)
	}
}
