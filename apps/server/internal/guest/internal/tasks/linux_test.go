//go:build linux

package tasks

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestDelegatedTaskPathAndEventParsing(t *testing.T) {
	valid := "0::/system.slice/axv-guest.service/supervisor\n"
	if path, err := delegatedTaskPath(valid); err != nil || path != "system.slice/axv-guest.service" {
		t.Fatalf("valid delegated path = %q, %v", path, err)
	}
	for _, value := range []string{"0::/", "0::/system.slice/other.service/supervisor", "0::/system.slice/axv-guest.service", "0::/a/../axv-guest.service/supervisor", valid + valid} {
		if _, err := delegatedTaskPath(value); err == nil {
			t.Fatalf("unsafe cgroup parent accepted: %q", value)
		}
	}
	if count, err := taskEventCount("oom 0\noom_kill 3\n", "oom_kill"); err != nil || count != 3 {
		t.Fatalf("events = %d, %v", count, err)
	}
	if _, err := taskEventCount("max bad", "max"); err == nil {
		t.Fatal("invalid cgroup event accepted")
	}
}

func TestTaskCgroupControlsStayOnOriginalDirectoryHandle(t *testing.T) {
	fixture := t.TempDir()
	root, err := os.OpenRoot(fixture)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	manager := &linuxTaskGroups{root: root}
	name, other := GroupName("original-attempt"), GroupName("another-attempt")
	for _, child := range []string{name, other} {
		if err := os.Mkdir(filepath.Join(fixture, child), 0700); err != nil {
			t.Fatal(err)
		}
		for file, value := range map[string]string{"cgroup.kill": "0", "cgroup.events": "populated 1\n", "memory.events": "oom_kill 0\n", "pids.events": "max 0\n"} {
			if err := os.WriteFile(filepath.Join(fixture, child, file), []byte(value), 0600); err != nil {
				t.Fatal(err)
			}
		}
	}
	group, err := manager.Existing(name)
	if err != nil {
		t.Fatal(err)
	}
	defer group.Close()
	cmd := exec.Command("/bin/true")
	if err := group.Configure(cmd); err != nil {
		t.Fatal(err)
	}
	if cmd.SysProcAttr == nil || !cmd.SysProcAttr.UseCgroupFD || cmd.SysProcAttr.Pdeathsig != 0 {
		t.Fatal("task launch must use atomic cgroup placement without creating-thread lifetime signals")
	}
	if err := group.Kill(); err != nil {
		t.Fatal(err)
	}
	for child, expected := range map[string]string{name: "1", other: "0"} {
		data, err := os.ReadFile(filepath.Join(fixture, child, "cgroup.kill"))
		if err != nil || string(data) != expected {
			t.Fatalf("cancellation changed another cgroup: %q %v", data, err)
		}
	}
	if err := os.WriteFile(filepath.Join(fixture, name, "memory.events"), []byte("oom_kill 1\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if reason, populated, err := group.Events(); err != nil || reason != "memory_limit" || !populated {
		t.Fatalf("memory event: %q %v %v", reason, populated, err)
	}
	if err := os.WriteFile(filepath.Join(fixture, name, "memory.events"), []byte("oom_kill 0\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(fixture, name, "pids.events"), []byte("max 1\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if reason, _, err := group.Events(); err != nil || reason != "process_limit" {
		t.Fatalf("pids event: %q %v", reason, err)
	}
}

func TestTaskCgroupCleanupRemovesOnlyOriginalNestedDirectories(t *testing.T) {
	fixture := t.TempDir()
	root, err := os.OpenRoot(fixture)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	manager := &linuxTaskGroups{root: root}
	name, sibling := GroupName("cleanup-original"), GroupName("cleanup-sibling")
	for _, directory := range []string{filepath.Join(name, "tool", "worker"), filepath.Join(name, "another"), sibling} {
		if err := os.MkdirAll(filepath.Join(fixture, directory), 0700); err != nil {
			t.Fatal(err)
		}
	}
	sentinel := filepath.Join(fixture, sibling, "unrelated")
	if err := os.WriteFile(sentinel, []byte("retained"), 0600); err != nil {
		t.Fatal(err)
	}
	group, err := manager.Existing(name)
	if err != nil {
		t.Fatal(err)
	}
	defer group.Close()
	if err := group.Remove(); err != nil {
		t.Fatalf("empty nested task groups blocked cleanup: %v", err)
	}
	if _, err := os.Stat(filepath.Join(fixture, name)); !os.IsNotExist(err) {
		t.Fatalf("original attempt group was not removed: %v", err)
	}
	if data, err := os.ReadFile(sentinel); err != nil || string(data) != "retained" {
		t.Fatalf("cleanup touched another attempt: %q, %v", data, err)
	}
}

func TestTaskCgroupCleanupFailsWithoutDeletingUnknownContents(t *testing.T) {
	for _, kind := range []string{"file", "symlink", "count", "depth"} {
		t.Run(kind, func(t *testing.T) {
			fixture := t.TempDir()
			child := filepath.Join(fixture, "child")
			if err := os.Mkdir(child, 0700); err != nil {
				t.Fatal(err)
			}
			remaining := maxTaskGroupDescendants
			sentinel := filepath.Join(child, "unknown")
			switch kind {
			case "file":
				if err := os.WriteFile(sentinel, []byte("retained"), 0600); err != nil {
					t.Fatal(err)
				}
			case "symlink":
				if err := os.Symlink(t.TempDir(), sentinel); err != nil {
					t.Fatal(err)
				}
			case "count":
				remaining = 1
				if err := os.Mkdir(filepath.Join(fixture, "another-child"), 0700); err != nil {
					t.Fatal(err)
				}
			case "depth":
				for i := 0; i < maxTaskGroupDepth; i++ {
					child = filepath.Join(child, "child")
					if err := os.Mkdir(child, 0700); err != nil {
						t.Fatal(err)
					}
				}
			}
			root, err := os.OpenRoot(fixture)
			if err != nil {
				t.Fatal(err)
			}
			defer root.Close()
			if err := removeTaskGroupChildren(root, 0, &remaining); err == nil {
				t.Fatal("unsafe or unbounded group cleanup was accepted")
			}
			if kind == "file" || kind == "symlink" {
				if _, err := os.Lstat(sentinel); err != nil {
					t.Fatalf("cleanup removed unknown contents: %v", err)
				}
			}
		})
	}
}
