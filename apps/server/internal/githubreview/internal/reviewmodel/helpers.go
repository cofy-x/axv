package reviewmodel

import (
	"context"
	"errors"
	"io"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/cofy-x/axv/apps/server/internal/platform/netproxy"
)

var ColorSequence = regexp.MustCompile(`\x1b\[[0-?]*[ -/]*[@-~]`)

// ValidRepository reports whether repo matches GitHub owner/name constraints.
func ValidRepository(repo string) bool {
	_, name, _ := strings.Cut(repo, "/")
	return RepoName.MatchString(repo) && name != "." && name != ".."
}

// ValidReviewPath validates a relative repository path inside a git diff.
func ValidReviewPath(filename string) bool {
	return filename != "" && filename != "." && filename != ".." && !strings.HasPrefix(filename, "../") &&
		!path.IsAbs(filename) && path.Clean(filename) == filename &&
		!strings.ContainsAny(filename, "\x00\r\n\t") && utf8.ValidString(filename)
}

// ValidTestPath validates a relative test entry or scope path inside a repository.
func ValidTestPath(p string) bool {
	if p == "" || len(p) > 512 || p == "." || path.IsAbs(p) || path.Clean(p) != p ||
		strings.TrimSpace(p) != p || strings.ContainsAny(p, "\\*?[]") || strings.IndexFunc(p, unicode.IsControl) >= 0 {
		return false
	}
	for _, component := range strings.Split(p, "/") {
		if component == ".." || strings.EqualFold(component, ".git") {
			return false
		}
	}
	return true
}

// PrefixUTF8 truncates text on a UTF-8 rune boundary within maxBytes.
func PrefixUTF8(text string, maxBytes int) (string, bool) {
	if len(text) <= maxBytes {
		return text, false
	}
	end := maxBytes
	for end > 0 && !utf8.RuneStart(text[end]) {
		end--
	}
	return text[:end], true
}

// CLIEnvironment builds a minimal subprocess environment without ambient credentials.
// Restrict subprocess inputs to the device login and provider client settings.
// In particular, ambient API keys and GitHub tokens cannot select an account.
func CLIEnvironment(provider, proxy string) []string {
	env := []string{"NO_COLOR=1", "TERM=dumb"}
	for _, key := range []string{
		"PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TMPDIR", "TMP", "TEMP",
		"SystemRoot", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "XDG_CONFIG_HOME", "XDG_RUNTIME_DIR",
		"DBUS_SESSION_BUS_ADDRESS", "SSL_CERT_FILE", "SSL_CERT_DIR",
		"HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy",
	} {
		if value := os.Getenv(key); value != "" {
			env = append(env, key+"="+value)
		}
	}
	if provider == "gh" {
		env = append(env, "GH_PROMPT_DISABLED=1")
		if value := os.Getenv("GH_CONFIG_DIR"); value != "" {
			env = append(env, "GH_CONFIG_DIR="+value)
		}
	}
	if provider == "codex" {
		for _, key := range []string{"CODEX_HOME", "CODEX_CA_CERTIFICATE"} {
			if value := os.Getenv(key); value != "" {
				env = append(env, key+"="+value)
			}
		}
	}
	if !HasCLIProxy() {
		if proxy != "" {
			if strings.HasPrefix(proxy, "socks5") {
				env = append(env, "ALL_PROXY="+proxy, "all_proxy="+proxy)
			} else {
				env = append(env, "HTTP_PROXY="+proxy, "http_proxy="+proxy, "HTTPS_PROXY="+proxy, "https_proxy="+proxy)
			}
		} else {
			env = append(env, netproxy.SystemProxyEnv(context.Background())...)
		}
	}
	return env
}

// HasCLIProxy reports whether ambient HTTP or SOCKS proxy variables are already configured.
func HasCLIProxy() bool {
	for _, key := range []string{"HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"} {
		if os.Getenv(key) != "" {
			return true
		}
	}
	return false
}

// ContainsLine reports whether any stripped ANSI line equals expected after trimming whitespace.
func ContainsLine(output, expected string) bool {
	for _, line := range strings.Split(ColorSequence.ReplaceAllString(output, ""), "\n") {
		if strings.TrimSpace(line) == expected {
			return true
		}
	}
	return false
}

// ReviewProcessError hides subprocess diagnostics while preserving context cancellation errors.
// Hide subprocess diagnostics, which can include provider responses, source,
// or network details. Keep cancellation machine-readable for the scheduler.
func ReviewProcessError(ctx context.Context, message string) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	return errors.New(message)
}

// MakeReviewWorkspace creates a private temporary directory under parent.
func MakeReviewWorkspace(parent string) (string, error) {
	if err := os.MkdirAll(parent, 0700); err != nil {
		return "", err
	}
	parent, err := filepath.Abs(parent)
	if err != nil {
		return "", err
	}
	return os.MkdirTemp(parent, "review-")
}

// ReadReviewOutput reads up to limit bytes from filename, failing if exceeded.
func ReadReviewOutput(filename string, limit int64) ([]byte, error) {
	file, err := os.Open(filename)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, limit+1))
	if int64(len(data)) > limit {
		return nil, ErrReviewOutputLimit
	}
	return data, err
}

// BindReviewScenarioReferences normalizes unoffered scenario IDs returned by the model.
func BindReviewScenarioReferences(findings []Finding, offers []ReviewScenarioOffer) {
	offered := make(map[string]bool, len(offers))
	for _, s := range offers {
		offered[s.ID] = true
	}
	for i := range findings {
		if id := findings[i].VerificationScenarioID; id != "" && !offered[id] {
			// Preserve the distinction from omission without retaining model-supplied
			// strings or allowing title fallback after a rejected reference.
			findings[i].VerificationScenarioID = UnrecognizedReviewScenario
		}
	}
}
