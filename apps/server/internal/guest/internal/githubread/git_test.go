package githubread

import "testing"

func TestGitHubRemoteRepositoryAcceptsOnlyCleanGitHubSelectors(t *testing.T) {
	for _, value := range []string{"https://github.com/cofy-x/axv.git", "https://github.com/cofy-x/axv", "ssh://git@github.com/cofy-x/axv.git", "git@github.com:cofy-x/axv.git"} {
		if got := RemoteRepository(value); got != "cofy-x/axv" {
			t.Errorf("clean remote %q = %q", value, got)
		}
	}
	for _, value := range []string{"https://secret@github.com/o/r", "https://github.com/o/r?secret", "https://github.com/o/r?", "https://github.com/o/r#secret", "https://github.com/o/r#", "https://github.com/o%2Fr", "https://github.com:443/o/r", "https://github.com.attacker.example/o/r", "ssh://git:secret@github.com/o/r", "ssh://other@github.com/o/r", "git@github.com:o/r/extra", "file:///private/repo", "../private/repo", "https://github.com/o/.."} {
		if got := RemoteRepository(value); got != "" {
			t.Errorf("unsafe remote %q = %q", value, got)
		}
	}
}
