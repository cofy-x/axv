//go:build linux || darwin

package userservice

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestLingerMarkerAndLoginctlFallback(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PATH", dir)
	const username = "axv-linger-test"
	// A failing command, including unexpected arguments, yields an unknown state.
	script := `#!/bin/sh
[ "$#" = 5 ] && [ "$1" = show-user ] && [ "$2" = axv-linger-test ] && [ "$3" = -p ] && [ "$4" = Linger ] && [ "$5" = --value ] || exit 2
printf ' %s\n' "$RESULT"
exit "$STATUS"
`
	if err := os.WriteFile(filepath.Join(dir, "loginctl"), []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("STATUS", "0")
	t.Setenv("RESULT", "YeS")
	if got := probeLinger(t.Context(), username, dir); got != (LingerStatus{username, true, true}) {
		t.Fatalf("enabled response = %+v", got)
	}
	t.Setenv("RESULT", "no")
	if got := probeLinger(t.Context(), username, dir); got != (LingerStatus{username, true, false}) {
		t.Fatalf("disabled response = %+v", got)
	}
	t.Setenv("STATUS", "1")
	if got := probeLinger(t.Context(), username, dir); got != (LingerStatus{Username: username}) {
		t.Fatalf("failed loginctl = %+v", got)
	}
	if got := probeLinger(t.Context(), "", dir); got != (LingerStatus{}) {
		t.Fatalf("missing user = %+v", got)
	}
	canceled, cancel := context.WithCancel(t.Context())
	cancel()
	t.Setenv("STATUS", "0")
	if got := probeLinger(canceled, username, dir); got.Checked {
		t.Fatalf("canceled loginctl = %+v", got)
	}
	if err := os.WriteFile(filepath.Join(dir, username), nil, 0600); err != nil {
		t.Fatal(err)
	}
	if got := probeLinger(canceled, username, dir); got != (LingerStatus{username, true, true}) {
		t.Fatalf("marker with canceled subprocess context = %+v", got)
	}
}
