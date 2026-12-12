package daemon

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	desktoplaunch "github.com/cofy-x/axv/apps/server/internal/app/launch"
	"github.com/cofy-x/axv/apps/server/internal/platform/jsonfile"
	"github.com/cofy-x/axv/apps/server/internal/profile"
)

func TestGCPrunesOnlyUnreferencedStaleArtifacts(t *testing.T) {
	home := t.TempDir()
	for _, dir := range []string{"bin", "run", "data/codex/runs"} {
		if err := os.MkdirAll(filepath.Join(home, dir), 0700); err != nil {
			t.Fatal(err)
		}
	}
	activeBin := filepath.Join(home, "bin", "axv-"+strings.Repeat("a", 64))
	codexBin := filepath.Join(home, "bin", "axv-"+strings.Repeat("b", 64))
	staleBin := filepath.Join(home, "bin", "axv-"+strings.Repeat("c", 64))
	freshBin := filepath.Join(home, "bin", "axv-"+strings.Repeat("d", 64))
	staleSnap := filepath.Join(home, "run", "desktop-stale.json")
	stalePlist := filepath.Join(home, "run", "com.axv.old.plist")
	for _, f := range []string{activeBin, codexBin, staleBin, freshBin, staleSnap, stalePlist} {
		if err := os.WriteFile(f, []byte("fixture-payload"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	oldTime := time.Now().Add(-5 * time.Minute)
	for _, f := range []string{activeBin, codexBin, staleBin, staleSnap, stalePlist} {
		if err := os.Chtimes(f, oldTime, oldTime); err != nil {
			t.Fatal(err)
		}
	}
	// Reference activeBin in desktop.json and codexBin in a codex run manifest.
	if err := jsonfile.Write(filepath.Join(home, "run", "desktop.json"), desktoplaunch.State{Executable: activeBin}, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, "data", "codex", "runs", "run1.json"), []byte(`{"executable":"`+codexBin+`"}`), 0600); err != nil {
		t.Fatal(err)
	}

	dry, err := gc(context.Background(), home, true, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if len(dry.Removed) != 3 {
		t.Fatalf("dry run expected 3 removals (staleBin, staleSnap, stalePlist), got %+v", dry.Removed)
	}
	if _, err := os.Stat(staleBin); err != nil {
		t.Fatalf("dry run deleted %s", staleBin)
	}

	applied, err := gc(context.Background(), home, false, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if len(applied.Removed) != 3 || applied.ReclaimedBytes == 0 {
		t.Fatalf("unexpected GC result: %+v", applied)
	}
	for _, kept := range []string{activeBin, codexBin, freshBin} {
		if _, err := os.Stat(kept); err != nil {
			t.Fatalf("GC removed referenced or fresh file %s: %v", kept, err)
		}
	}
	for _, gone := range []string{staleBin, staleSnap, stalePlist} {
		if _, err := os.Stat(gone); !os.IsNotExist(err) {
			t.Fatalf("GC left stale file %s behind: %v", gone, err)
		}
	}
}

func TestSystemdUnitEscapesEnvironmentAndArguments(t *testing.T) {
	j := Job{
		Role:  "desktop",
		Label: "com.axv.test.desktop",
		Args:  []string{"/tmp/path with spaces/axv", "_desktop", "--snapshot", "/tmp/$snap\"1.json"},
		Log:   "/tmp/desktop.log",
		Environment: map[string]string{
			"AXV_HOME": "/tmp/home",
			"SPECIAL":  `a$b"c\d%e`,
		},
	}
	unit := systemdUnit(j, true)
	for _, want := range []string{
		"KillMode=process",
		"Type=exec",
		`Environment="SPECIAL=a$$b\"c\\d%%e"`,
		`ExecStart="/tmp/path with spaces/axv" "_desktop" "--snapshot" "/tmp/$$snap\"1.json"`,
		"[Install]",
		"WantedBy=default.target",
	} {
		if !strings.Contains(unit, want) {
			t.Fatalf("systemd unit missing %q:\n%s", want, unit)
		}
	}
}

func TestAutostartLifecycleUnderSymlinkedParent(t *testing.T) {
	if runtime.GOOS != "linux" && runtime.GOOS != "darwin" {
		t.Skip("desktop autostart requires Linux or macOS")
	}
	root := t.TempDir()
	link := filepath.Join(root, "linked")
	if err := os.Symlink(root, link); err != nil {
		t.Fatal(err)
	}
	home := filepath.Join(link, "profile")
	xdg := filepath.Join(root, "xdg")
	t.Setenv("HOME", root)
	t.Setenv("USER", "axv-test")
	t.Setenv("XDG_CONFIG_HOME", xdg)
	t.Setenv("PATH", root)
	commands := filepath.Join(root, "commands")
	t.Setenv("COMMANDS", commands)
	for name, script := range map[string]string{
		"systemctl": "printf '%s\n' \"$*\" >> \"$COMMANDS\"",
		"launchctl": "printf '%s\n' \"$*\" >> \"$COMMANDS\"",
		"loginctl":  "echo yes",
	} {
		if err := os.WriteFile(filepath.Join(root, name), []byte("#!/bin/sh\n"+script+"\n"), 0700); err != nil {
			t.Fatal(err)
		}
	}
	before := AutostartStatus(t.Context(), home)
	if !before.Supported || before.Enabled || before.UnitPath == "" {
		t.Fatalf("status before enable = %+v", before)
	}
	if runtime.GOOS == "linux" && (!before.LingerChecked || !before.LingerEnabled) {
		t.Fatalf("expected linger probe without unit: %+v", before)
	}
	if _, err := os.Stat(filepath.Dir(before.UnitPath)); !os.IsNotExist(err) {
		t.Fatalf("status should leave unit directory absent: %v", err)
	}
	var out strings.Builder
	if err := EnableAutostart(t.Context(), home, "/bin/axv", &out); err != nil {
		t.Fatal(err)
	}
	// The new profile now resolves through the symlink to its canonical identity.
	status := AutostartStatus(t.Context(), home)
	if !status.Enabled || status.UnitPath == before.UnitPath {
		t.Fatalf("status after enable = %+v (initial path %s)", status, before.UnitPath)
	}
	id := profile.Identity(home)
	name := "axv-desktop-" + id + ".service"
	wantPath := filepath.Join(xdg, "systemd", "user", name)
	wantCommands := "--user daemon-reload\n--user enable " + name + "\n--user disable --now " + name + "\n--user daemon-reload\n"
	if runtime.GOOS == "darwin" {
		label := "com.axv." + id + ".desktop.autostart"
		wantPath = filepath.Join(root, "Library", "LaunchAgents", label+".plist")
		wantCommands = fmt.Sprintf("bootout gui/%d/%s\n", os.Getuid(), label)
		plist, err := os.ReadFile(wantPath)
		if err != nil || !strings.Contains(string(plist), "<key>Label</key><string>"+label+"</string>") {
			t.Fatalf("unexpected launchd label in %s: %v", wantPath, err)
		}
	}
	if status.UnitPath != wantPath {
		t.Fatalf("enabled unit = %s, want %s", status.UnitPath, wantPath)
	}
	if err := DisableAutostart(t.Context(), home, &out); err != nil {
		t.Fatal(err)
	}
	if entries, err := os.ReadDir(filepath.Dir(wantPath)); err != nil || len(entries) != 0 {
		t.Fatalf("units after disable: %v, %v", entries, err)
	}
	got, err := os.ReadFile(commands)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != wantCommands {
		t.Fatalf("service manager commands = %q, want %q", got, wantCommands)
	}
}
