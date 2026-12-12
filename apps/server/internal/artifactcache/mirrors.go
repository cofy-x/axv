package artifactcache

import (
	"encoding/json"
	"fmt"
	"net/url"
	"strings"
)

// Mirrors selects exact operator-supplied sources by reviewed SHA-256 digest.
type Mirrors struct {
	byDigest map[string]string
}

// WithMirror selects a source for one artifact without changing its digest or bounds.
func (a Artifact) WithMirror(configuration string) (Artifact, error) {
	mirrors, err := ParseMirrors(configuration)
	if err != nil {
		return a, err
	}
	return mirrors.Select(a), nil
}

// ParseMirrors validates the complete configuration, including entries for
// other digests, before a caller selects any download source.
func ParseMirrors(configuration string) (Mirrors, error) {
	if configuration == "" {
		return Mirrors{}, nil
	}
	var mirrors map[string]string
	if len(configuration) > 64<<10 || json.Unmarshal([]byte(configuration), &mirrors) != nil || mirrors == nil {
		return Mirrors{}, fmt.Errorf("AXV_ARTIFACT_MIRRORS must be a JSON object mapping full SHA-256 to exact HTTPS URL")
	}
	for sum, location := range mirrors {
		probe := Artifact{SHA256: sum, URL: location, MaxBytes: 1}
		u, err := url.Parse(location)
		if probe.Validate() != nil || err != nil || u.RawQuery != "" || u.Fragment != "" || strings.ContainsAny(location, "\r\n\x00") {
			// Never echo an invalid value: it may contain credentials.
			return Mirrors{}, fmt.Errorf("AXV_ARTIFACT_MIRRORS requires full lowercase digests and credential-free HTTPS URLs without query or fragment")
		}
	}
	return Mirrors{byDigest: mirrors}, nil
}

// Select preserves the original reviewed URL when a mirror is reapplied.
func (m Mirrors) Select(a Artifact) Artifact {
	if location, ok := m.byDigest[a.SHA256]; ok {
		if a.OriginURL == "" {
			a.OriginURL = a.URL
		}
		a.URL = location
	}
	return a
}
