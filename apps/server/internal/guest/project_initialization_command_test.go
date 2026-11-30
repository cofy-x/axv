package guest

import (
	"slices"
	"testing"

	"github.com/cofy-x/axv/apps/server/internal/guest/protocol"
)

func TestInitializationCommandKeepsRepositoryAfterFixedOptions(t *testing.T) {
	const repository = "ssh://git@example.test/owner/project.git"
	cmd := initializationCommand(&protocol.ProjectInitialization{Repository: repository})
	want := []string{
		"git",
		"-c", "core.hooksPath=/dev/null",
		"-c", "core.worktree=.",
		"-c", "protocol.allow=never",
		"-c", "protocol.https.allow=always",
		"-c", "protocol.ssh.allow=always",
		"clone", "--", repository, ".",
	}
	if !slices.Equal(cmd.Args, want) {
		t.Fatalf("clone argv = %q, want %q", cmd.Args, want)
	}

	empty := initializationCommand(&protocol.ProjectInitialization{})
	if !slices.Equal(empty.Args, []string{"/bin/true"}) {
		t.Fatalf("empty initialization argv = %q, want [/bin/true]", empty.Args)
	}
}
