//go:build darwin || linux

package profile

import (
	"os"
	"path/filepath"
	"testing"

	"golang.org/x/sys/unix"
)

func TestRemoteSwitchRechecksExternallyReplacedProfile(t *testing.T) {
	home := t.TempDir()
	path := filepath.Join(home, "config.json")
	// The pipe keeps the first read open until the replacement is in place.
	if err := unix.Mkfifo(path, 0600); err != nil {
		t.Fatal(err)
	}
	replacement := filepath.Join(home, "replacement")
	const invalid = `{"remote":{"hostname":false},"external":1}`
	if err := os.WriteFile(replacement, []byte(invalid), 0600); err != nil {
		t.Fatal(err)
	}
	saved := make(chan error, 1)
	go func() {
		_, err := SaveRemoteEnabled(home, true)
		saved <- err
	}()
	writer, err := os.OpenFile(path, os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer writer.Close()
	if err := os.Rename(replacement, path); err != nil {
		t.Fatal(err)
	}
	if _, err := writer.WriteString("{}"); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	if err := <-saved; err == nil {
		t.Fatal("accepted invalid remote settings from the replacement")
	}
	if got, err := os.ReadFile(path); err != nil || string(got) != invalid {
		t.Fatalf("replaced the external edit: %s %v", got, err)
	}
}
