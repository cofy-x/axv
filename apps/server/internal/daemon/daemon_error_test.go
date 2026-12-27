package daemon

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/app"
	desktoplaunch "github.com/cofy-x/axv/apps/server/internal/app/launch"
)

func TestWaitDesktopFailsFastOnMatchingLaunchError(t *testing.T) {
	home := t.TempDir()
	if err := os.MkdirAll(filepath.Join(home, "run"), 0700); err != nil {
		t.Fatal(err)
	}
	s := app.Settings{Inputs: desktoplaunch.Inputs{Home: home, LaunchID: "launch-current"}}
	if err := desktoplaunch.WriteLaunchError(home, "launch-current", "incompatible development database format"); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	_, err := waitDesktop(context.Background(), s)
	if err == nil || !strings.Contains(err.Error(), "incompatible development database format") {
		t.Fatalf("waitDesktop() err = %v, want exact startup error", err)
	}
	if elapsed := time.Since(start); elapsed > 2*time.Second {
		t.Fatalf("waitDesktop() took %v instead of failing fast", elapsed)
	}
}

func TestWaitDesktopIgnoresStaleLaunchError(t *testing.T) {
	home := t.TempDir()
	if err := os.MkdirAll(filepath.Join(home, "run"), 0700); err != nil {
		t.Fatal(err)
	}
	s := app.Settings{Inputs: desktoplaunch.Inputs{Home: home, LaunchID: "launch-new"}}
	if err := desktoplaunch.WriteLaunchError(home, "launch-old", "stale failure"); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	_, err := waitDesktop(ctx, s)
	if err == nil || strings.Contains(err.Error(), "stale failure") {
		t.Fatalf("waitDesktop() unexpectedly surfaced stale error: %v", err)
	}
}
