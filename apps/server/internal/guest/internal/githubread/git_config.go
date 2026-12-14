package githubread

import (
	"net/url"
	"regexp"
	"strings"
	"unicode"
)

type githubGitRemoteConfig struct {
	name string
	url  string
}

type githubGitConfig struct {
	objectFormat   string
	worktreeConfig bool
	partial        bool
	remotes        []githubGitRemoteConfig
}

var githubGitSection = regexp.MustCompile(`^\[([A-Za-z][A-Za-z0-9.-]*)(?:[ \t]+"((?:[^"\\]|\\["\\])*)")?\][ \t]*(?:[#;].*)?$`)
var githubGitKey = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9-]*$`)

func parseGitHubGitConfig(text string) (githubGitConfig, error) {
	result := githubGitConfig{objectFormat: "sha1"}
	section, subsection := "", ""
	continuation := false
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(line)
		continued := strings.HasSuffix(line, "\\") && !strings.HasSuffix(line, "\\\\")
		if continuation || continued {
			result.partial = true
			continuation = continued
			continue
		}
		if line == "" || strings.HasPrefix(line, "#") || strings.HasPrefix(line, ";") {
			continue
		}
		if strings.HasPrefix(line, "[") {
			match := githubGitSection.FindStringSubmatch(line)
			if match == nil {
				return result, githubGitInvalid()
			}
			section, subsection = strings.ToLower(match[1]), match[2]
			if subsection == "" {
				if base, name, ok := strings.Cut(section, "."); ok {
					section, subsection = base, name
				}
			}
			if section == "include" || section == "includeif" {
				result.partial = true
			}
			continue
		}
		key, raw, assigned := strings.Cut(line, "=")
		key = strings.ToLower(strings.TrimSpace(key))
		if !githubGitKey.MatchString(key) || section == "" {
			return result, githubGitInvalid()
		}
		value := "true"
		if assigned {
			var err error
			value, err = githubGitConfigValue(raw)
			if err != nil {
				return result, err
			}
		}
		if section == "extensions" {
			switch key {
			case "refstorage":
				if !strings.EqualFold(value, "files") {
					return result, githubGitUnsupported()
				}
			case "objectformat":
				if value != "sha1" && value != "sha256" {
					return result, githubGitUnsupported()
				}
				result.objectFormat = value
			case "worktreeconfig":
				result.worktreeConfig = value == "true" || value == "yes" || value == "on" || value == "1"
			}
		}
		if section == "core" && key == "repositoryformatversion" && value != "0" && value != "1" {
			return result, githubGitUnsupported()
		}
		if section == "remote" && key == "url" && assigned && subsection != "" && len(subsection) <= 256 && strings.IndexFunc(subsection, unicode.IsControl) < 0 {
			result.remotes = append(result.remotes, githubGitRemoteConfig{name: subsection, url: value})
		}
	}
	return result, nil
}

func githubGitConfigValue(raw string) (string, error) {
	var value strings.Builder
	quoted, escaped := false, false
	for _, c := range strings.TrimSpace(raw) {
		if escaped {
			switch c {
			case '\\', '"':
				value.WriteRune(c)
			case 'n':
				value.WriteByte('\n')
			case 't':
				value.WriteByte('\t')
			case 'b':
				value.WriteByte('\b')
			default:
				return "", githubGitInvalid()
			}
			escaped = false
			continue
		}
		switch {
		case c == '\\':
			escaped = true
		case c == '"':
			quoted = !quoted
		case !quoted && (c == '#' || c == ';'):
			return strings.TrimSpace(value.String()), nil
		default:
			value.WriteRune(c)
		}
	}
	if quoted || escaped {
		return "", githubGitInvalid()
	}
	return strings.TrimSpace(value.String()), nil
}

var githubRepositoryOwner = regexp.MustCompile(`^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$`)
var githubRepositoryName = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,100}$`)

func RemoteRepository(value string) string {
	if strings.ContainsAny(value, "\\?#") {
		return ""
	}
	name := ""
	if strings.HasPrefix(value, "git@github.com:") {
		name = strings.TrimPrefix(value, "git@github.com:")
	} else {
		u, err := url.Parse(value)
		if err != nil || !strings.EqualFold(u.Host, "github.com") || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || u.RawFragment != "" || u.RawPath != "" {
			return ""
		}
		if u.Scheme == "https" {
			if u.User != nil {
				return ""
			}
		} else if u.Scheme == "ssh" {
			if u.User == nil || u.User.Username() != "git" {
				return ""
			}
			if _, password := u.User.Password(); password {
				return ""
			}
		} else {
			return ""
		}
		name = strings.TrimPrefix(u.Path, "/")
	}
	name = strings.TrimSuffix(name, ".git")
	owner, repository, ok := strings.Cut(name, "/")
	if !ok || !githubRepositoryOwner.MatchString(owner) || !githubRepositoryName.MatchString(repository) || repository == "." || repository == ".." {
		return ""
	}
	return owner + "/" + repository
}
