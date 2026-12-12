// Package userservice resolves AXV user service locations and inspects Linux lingering.
package userservice

import (
	"errors"
	"os"
	"path/filepath"
	"strings"

	"github.com/cofy-x/axv/apps/server/internal/profile"
)

// Unit identifies a service definition and its launchd label or systemd unit name.
type Unit struct {
	Name string
	Path string
}

// Directory locates persistent user service definitions for a native service manager.
type Directory struct {
	Path     string
	platform string
}

// AutostartDirectory locates the current user's persistent service definitions.
func AutostartDirectory(platform string) (Directory, error) {
	switch platform {
	case "darwin":
		home, err := os.UserHomeDir()
		if err != nil {
			return Directory{}, err
		}
		return Directory{Path: filepath.Join(home, "Library", "LaunchAgents"), platform: platform}, nil
	case "linux":
		dir, err := SystemdUserUnitDir()
		if err != nil {
			return Directory{}, err
		}
		return Directory{Path: dir, platform: platform}, nil
	default:
		return Directory{}, errors.New("autostart is supported on macOS and Linux")
	}
}

// DesktopUnit resolves the unit name and path from the profile's current identity.
func (dir Directory) DesktopUnit(home string) Unit {
	id := profile.Identity(home)
	if dir.platform == "darwin" {
		label := "com.axv." + id + ".desktop.autostart"
		return Unit{Name: label, Path: filepath.Join(dir.Path, label+".plist")}
	}
	name := "axv-desktop-" + id + ".service"
	return Unit{Name: name, Path: filepath.Join(dir.Path, name)}
}

// SystemdUserUnitDir locates the current user's systemd unit definitions.
func SystemdUserUnitDir() (string, error) {
	if xdg := strings.TrimSpace(os.Getenv("XDG_CONFIG_HOME")); xdg != "" && filepath.IsAbs(xdg) {
		return filepath.Join(xdg, "systemd", "user"), nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, ".config", "systemd", "user"), nil
}
