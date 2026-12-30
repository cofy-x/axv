package localgit

import (
	"path"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

// CredentialPattern screens workflow inputs, outputs and local commits for
// recognizable credentials. Free-form text still needs the owner's review.
var CredentialPattern = regexp.MustCompile(`(?i)(-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(sk-[a-z0-9_-]{24,}|gh[pousr]_[a-z0-9]{30,}|github_pat_[a-z0-9_]{30,})\b|\bbearer\s+[a-z0-9._-]{12,}|\b(password|api[-_]?key|access[-_]?token|secret)\s*[:=]\s*["']?[a-z0-9._+/=-]{8,}|://[^/\s:]+:[^/\s@]+@)`)

var benignValuePattern = regexp.MustCompile(`(?i)[:=]\s*["']?(?:string|boolean|number|undefined|null|none|optional|required|redact(?:ed)?|\*{4,}|x{4,})["']?$`)

func isBenignMatch(match string) bool {
	return benignValuePattern.MatchString(strings.TrimSpace(match))
}

// HasCredential reports whether data appears to contain a real credential,
// ignoring common type annotations and masked placeholders.
func HasCredential(data []byte) bool {
	for _, match := range CredentialPattern.FindAll(data, -1) {
		if !isBenignMatch(string(match)) {
			return true
		}
	}
	return false
}

// HasCredentialText is the string form of HasCredential.
func HasCredentialText(s string) bool {
	for _, match := range CredentialPattern.FindAllString(s, -1) {
		if !isBenignMatch(match) {
			return true
		}
	}
	return false
}

// RedactCredentials masks recognizable credential matches for ephemeral display.
func RedactCredentials(s string) string {
	return CredentialPattern.ReplaceAllStringFunc(s, func(match string) string {
		if isBenignMatch(match) {
			return match
		}
		return "[redacted]"
	})
}

func safeLine(value string) bool {
	return len(value) <= 512 && utf8.ValidString(value) && strings.TrimSpace(value) != "" &&
		strings.IndexFunc(value, unicode.IsControl) < 0 && !HasCredentialText(value)
}

// ValidMaterial checks project-relative workflow evidence and Git paths.
func ValidMaterial(name string) bool {
	if !safeLine(name) || name != strings.TrimSpace(name) || name != path.Clean(name) ||
		name == "." || path.IsAbs(name) || strings.ContainsAny(name, "\\*?[]") {
		return false
	}
	for part := range strings.SplitSeq(strings.ToLower(name), "/") {
		switch part {
		case "..", ".git", ".env", ".ssh", ".codex", ".aws", ".netrc", ".npmrc", "auth.json", "id_rsa", "id_ed25519":
			return false
		}
		if strings.HasPrefix(part, ".env") || strings.HasSuffix(part, ".pem") || strings.HasSuffix(part, ".key") {
			return false
		}
	}
	return true
}
