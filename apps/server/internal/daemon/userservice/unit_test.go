//go:build linux || darwin

package userservice

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/cofy-x/axv/apps/server/internal/profile"
)

func TestDesktopAutostartUnit(t *testing.T) {
	root := t.TempDir()
	home := filepath.Join(root, "profile")
	xdg := filepath.Join(root, "xdg")
	t.Setenv("HOME", root)
	service := "axv-desktop-" + profile.Identity(home) + ".service"
	label := "com.axv." + profile.Identity(home) + ".desktop.autostart"
	for _, tt := range []struct {
		platform, xdg string
		unit          Unit
	}{
		{"linux", " " + xdg + " ", Unit{service, filepath.Join(xdg, "systemd", "user", service)}},
		{"linux", "relative", Unit{service, filepath.Join(root, ".config", "systemd", "user", service)}},
		{"darwin", xdg, Unit{label, filepath.Join(root, "Library", "LaunchAgents", label+".plist")}},
	} {
		t.Setenv("XDG_CONFIG_HOME", tt.xdg)
		dir, err := AutostartDirectory(tt.platform)
		if err != nil {
			t.Fatal(err)
		}
		if got := dir.DesktopUnit(home); got != tt.unit {
			t.Errorf("%s with XDG_CONFIG_HOME=%q: got %+v, want %+v", tt.platform, tt.xdg, got, tt.unit)
		}
	}
	if entries, err := os.ReadDir(root); err != nil || len(entries) != 0 {
		t.Fatalf("resolving units changed the filesystem: %v, %v", entries, err)
	}
	if _, err := AutostartDirectory("windows"); err == nil {
		t.Fatal("resolved a unit for an unsupported platform")
	}
}
