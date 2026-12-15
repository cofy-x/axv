// Package apps owns installed bundle and service applications, capability grants,
// private KV/blob storage, and sandboxed runtime sessions.
package apps

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"path"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	MaxBundleZipBytes      = 16 << 20
	MaxBundleUnpackedBytes = 32 << 20
	MaxBundleFiles         = 512
	MaxIconBytes           = 256 << 10
	MaxKVValueBytes        = 1 << 20
	MaxBlobBytes           = 4 << 20
	MaxAppDataBytes        = 32 << 20
	MaxHTTPDomains         = 32
	MaxKVListLimit         = 256
)

const (
	KindBundle  = "bundle"
	KindService = "service"

	WindowModeSingle = "single"
	WindowModeMulti  = "multi"
)

var (
	appIDPattern   = regexp.MustCompile(`^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$`)
	versionPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9.+_-]{0,63}$`)
	domainPattern  = regexp.MustCompile(`^(\*\.)?[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$`)
)

// SupportedIcons lists every curated built-in Nextstep icon an app may select.
var SupportedIcons = map[string]bool{
	"applications":      true,
	"appearance":        true,
	"checklist":         true,
	"clock":             true,
	"cloud-tunnel":      true,
	"code-review":       true,
	"companion":         true,
	"computer":          true,
	"document":          true,
	"folder":            true,
	"gallery":           true,
	"guest-terminal":    true,
	"image":             true,
	"info":              true,
	"inspector":         true,
	"mesh-network":      true,
	"network":           true,
	"notes":             true,
	"notification-bell": true,
	"project":           true,
	"sliders":           true,
	"terminal":          true,
	"virtual-machine":   true,
	"virtual-machines":  true,
	"workspace":         true,
}

type WindowConfig struct {
	Mode          string `json:"mode,omitempty"`
	DefaultWidth  int    `json:"defaultWidth,omitempty"`
	DefaultHeight int    `json:"defaultHeight,omitempty"`
	MinWidth      int    `json:"minWidth,omitempty"`
	MinHeight     int    `json:"minHeight,omitempty"`
}

type HTTPGrant struct {
	Domains []string `json:"domains"`
}

type Capabilities struct {
	Storage       bool       `json:"storage,omitempty"`
	Clipboard     bool       `json:"clipboard,omitempty"`
	Notifications bool       `json:"notifications,omitempty"`
	HTTP          *HTTPGrant `json:"http,omitempty"`
}

type Manifest struct {
	SchemaVersion int          `json:"schemaVersion"`
	ID            string       `json:"id"`
	Title         string       `json:"title"`
	Description   string       `json:"description,omitempty"`
	Version       string       `json:"version"`
	APIVersion    int          `json:"apiVersion"`
	Entry         string       `json:"entry,omitempty"`
	Icon          string       `json:"icon,omitempty"`
	IconFile      string       `json:"iconFile,omitempty"`
	Window        WindowConfig `json:"window,omitempty"`
	Capabilities  Capabilities `json:"capabilities,omitempty"`
}

type Record struct {
	ID           string         `json:"id"`
	Kind         string         `json:"kind"`
	Title        string         `json:"title"`
	Description  string         `json:"description,omitempty"`
	Version      string         `json:"version"`
	APIVersion   int            `json:"apiVersion"`
	Entry        string         `json:"entry,omitempty"`
	Icon         string         `json:"icon,omitempty"`
	HasIconFile  bool           `json:"hasIconFile,omitempty"`
	IconURL      string         `json:"iconUrl,omitempty"`
	Window       WindowConfig   `json:"window"`
	Capabilities Capabilities   `json:"capabilities"`
	Grants       Capabilities   `json:"grants"`
	Service      *ServiceConfig `json:"service,omitempty"`
	Digest       string         `json:"digest,omitempty"`
	Generation   int64          `json:"generation"`
	Enabled      bool           `json:"enabled"`
	Installed    bool           `json:"installed"`
	DataBytes    int64          `json:"dataBytes"`
	UpdatedAt    string         `json:"updatedAt"`
}

type Error struct{ Code, Message string }

func (e *Error) Error() string           { return e.Message }
func failure(code, message string) error { return &Error{Code: code, Message: message} }

func normalizeManifest(m Manifest) (Manifest, error) {
	if m.SchemaVersion != 2 || m.APIVersion != 2 {
		return Manifest{}, failure("invalid_app_manifest", "This app requires schemaVersion 2 and apiVersion 2.")
	}
	if len(m.ID) > 96 || !appIDPattern.MatchString(m.ID) {
		return Manifest{}, failure("invalid_app_manifest", "Use a lowercase, namespaced app ID such as local.checklist.")
	}
	if strings.TrimSpace(m.Title) != m.Title || m.Title == "" || utf8.RuneCountInString(m.Title) > 80 || strings.IndexFunc(m.Title, unicode.IsControl) >= 0 {
		return Manifest{}, failure("invalid_app_manifest", "Provide an app title of 1 to 80 printable characters.")
	}
	if m.Description != "" && (strings.TrimSpace(m.Description) != m.Description || utf8.RuneCountInString(m.Description) > 240 || strings.IndexFunc(m.Description, unicode.IsControl) >= 0) {
		return Manifest{}, failure("invalid_app_manifest", "Provide a description of at most 240 printable characters.")
	}
	if !versionPattern.MatchString(m.Version) {
		return Manifest{}, failure("invalid_app_manifest", "Provide a valid app version of at most 64 characters.")
	}
	if m.Entry == "" {
		m.Entry = "index.html"
	}
	cleanEntry, err := cleanRelativePath(m.Entry)
	if err != nil || !strings.HasSuffix(strings.ToLower(cleanEntry), ".html") {
		return Manifest{}, failure("invalid_app_manifest", "Provide a relative HTML entry file inside the bundle.")
	}
	m.Entry = cleanEntry

	if m.Icon != "" && !SupportedIcons[m.Icon] {
		return Manifest{}, failure("invalid_app_manifest", "Select a supported built-in application icon.")
	}
	if m.IconFile != "" {
		cleanIcon, err := cleanRelativePath(m.IconFile)
		if err != nil || !isSupportedIconPath(cleanIcon) {
			return Manifest{}, failure("invalid_app_manifest", "Provide a relative PNG, SVG, or WebP icon file inside the bundle.")
		}
		m.IconFile = cleanIcon
	}

	win, err := normalizeWindowConfig(m.Window)
	if err != nil {
		return Manifest{}, err
	}
	m.Window = win

	caps, err := normalizeCapabilities(m.Capabilities)
	if err != nil {
		return Manifest{}, err
	}
	m.Capabilities = caps
	return m, nil
}

func normalizeWindowConfig(w WindowConfig) (WindowConfig, error) {
	if w.Mode == "" {
		w.Mode = WindowModeSingle
	}
	if w.Mode != WindowModeSingle && w.Mode != WindowModeMulti {
		return WindowConfig{}, failure("invalid_app_manifest", "Window mode must be single or multi.")
	}
	if w.MinWidth == 0 {
		w.MinWidth = 300
	}
	if w.MinHeight == 0 {
		w.MinHeight = 240
	}
	if w.DefaultWidth == 0 {
		w.DefaultWidth = max(580, w.MinWidth)
	}
	if w.DefaultHeight == 0 {
		w.DefaultHeight = max(460, w.MinHeight)
	}
	if w.MinWidth < 240 || w.MinWidth > 1200 || w.MinHeight < 200 || w.MinHeight > 900 {
		return WindowConfig{}, failure("invalid_app_manifest", "Window minimum dimensions are out of bounds.")
	}
	if w.DefaultWidth < w.MinWidth || w.DefaultWidth > 1600 || w.DefaultHeight < w.MinHeight || w.DefaultHeight > 1200 {
		return WindowConfig{}, failure("invalid_app_manifest", "Window default dimensions are out of bounds.")
	}
	return w, nil
}

func normalizeCapabilities(c Capabilities) (Capabilities, error) {
	if c.HTTP == nil {
		return c, nil
	}
	if len(c.HTTP.Domains) == 0 || len(c.HTTP.Domains) > MaxHTTPDomains {
		return Capabilities{}, failure("invalid_app_manifest", "HTTP capability requires 1 to 32 allowed domains.")
	}
	seen := make(map[string]bool, len(c.HTTP.Domains))
	normalized := make([]string, 0, len(c.HTTP.Domains))
	for _, raw := range c.HTTP.Domains {
		d := strings.ToLower(strings.TrimSpace(raw))
		if d != raw || len(d) > 253 || !isValidHTTPDomain(d) {
			return Capabilities{}, failure("invalid_app_manifest", fmt.Sprintf("Invalid HTTP domain pattern %q.", raw))
		}
		if !seen[d] {
			seen[d] = true
			normalized = append(normalized, d)
		}
	}
	slices.Sort(normalized)
	c.HTTP = &HTTPGrant{Domains: normalized}
	return c, nil
}

func isValidHTTPDomain(domain string) bool {
	if !domainPattern.MatchString(domain) {
		return false
	}
	bare := strings.TrimPrefix(domain, "*.")
	if bare == "localhost" || strings.HasSuffix(bare, ".localhost") || strings.HasSuffix(bare, ".local") || strings.HasSuffix(bare, ".internal") {
		return false
	}
	if net.ParseIP(bare) != nil {
		return false
	}
	return true
}

func validateGrantsSubset(requested, granted Capabilities) (Capabilities, error) {
	norm, err := normalizeCapabilities(granted)
	if err != nil {
		return Capabilities{}, failure("invalid_app_grants", err.Error())
	}
	if norm.Storage && !requested.Storage {
		return Capabilities{}, failure("invalid_app_grants", "Cannot grant storage unless requested by the app manifest.")
	}
	if norm.Clipboard && !requested.Clipboard {
		return Capabilities{}, failure("invalid_app_grants", "Cannot grant clipboard unless requested by the app manifest.")
	}
	if norm.Notifications && !requested.Notifications {
		return Capabilities{}, failure("invalid_app_grants", "Cannot grant notifications unless requested by the app manifest.")
	}
	if norm.HTTP != nil {
		if requested.HTTP == nil {
			return Capabilities{}, failure("invalid_app_grants", "Cannot grant HTTP domains unless requested by the app manifest.")
		}
		allowed := make(map[string]bool, len(requested.HTTP.Domains))
		for _, d := range requested.HTTP.Domains {
			allowed[d] = true
		}
		for _, d := range norm.HTTP.Domains {
			if !allowed[d] {
				return Capabilities{}, failure("invalid_app_grants", fmt.Sprintf("Domain %q is not requested by the app manifest.", d))
			}
		}
	}
	return norm, nil
}

func cleanRelativePath(raw string) (string, error) {
	if raw == "" || strings.ContainsRune(raw, 0) || strings.Contains(raw, "\\") || strings.HasPrefix(raw, "/") {
		return "", fmt.Errorf("invalid path")
	}
	cleaned := path.Clean(raw)
	if cleaned == "." || cleaned == ".." || strings.HasPrefix(cleaned, "../") || strings.HasPrefix(cleaned, "/") {
		return "", fmt.Errorf("path escapes bundle root")
	}
	if cleaned == "_axv" || strings.HasPrefix(cleaned, "_axv/") {
		return "", fmt.Errorf("reserved _axv path")
	}
	return cleaned, nil
}

func isSupportedIconPath(rel string) bool {
	lower := strings.ToLower(rel)
	return strings.HasSuffix(lower, ".png") || strings.HasSuffix(lower, ".svg") || strings.HasSuffix(lower, ".webp")
}

// decodeJSON rejects duplicate keys, case-insensitive struct field collisions,
// unknown fields, and trailing JSON values.
func decodeJSON(data []byte, into any) error {
	probe := json.NewDecoder(bytes.NewReader(data))
	probe.UseNumber()
	if err := uniqueJSON(probe); err != nil {
		return err
	}
	if _, err := probe.Token(); err != io.EOF {
		return fmt.Errorf("provide exactly one JSON value")
	}
	if err := exactFields(data, reflect.TypeOf(into)); err != nil {
		return err
	}
	d := json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	if err := d.Decode(into); err != nil {
		return err
	}
	if d.Decode(new(any)) != io.EOF {
		return fmt.Errorf("provide exactly one JSON value")
	}
	return nil
}

func exactFields(data []byte, typ reflect.Type) error {
	for typ.Kind() == reflect.Pointer {
		typ = typ.Elem()
	}
	if typ == reflect.TypeOf(json.RawMessage(nil)) || typ.Kind() != reflect.Struct {
		return nil
	}
	trimmed := bytes.TrimSpace(data)
	if bytes.Equal(trimmed, []byte("null")) {
		return nil
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(trimmed, &fields); err != nil {
		return err
	}
	allowed := map[string]reflect.Type{}
	for i := 0; i < typ.NumField(); i++ {
		f := typ.Field(i)
		name := strings.Split(f.Tag.Get("json"), ",")[0]
		if f.IsExported() && name != "" && name != "-" {
			allowed[name] = f.Type
		}
	}
	for key, value := range fields {
		fieldType, ok := allowed[key]
		if !ok {
			return fmt.Errorf("unknown JSON field %q", key)
		}
		if err := exactFields(value, fieldType); err != nil {
			return err
		}
	}
	return nil
}

func uniqueJSON(d *json.Decoder) error {
	t, err := d.Token()
	if err != nil {
		return err
	}
	delim, ok := t.(json.Delim)
	if !ok {
		return nil
	}
	switch delim {
	case '{':
		seen := map[string]bool{}
		for d.More() {
			key, err := d.Token()
			if err != nil {
				return err
			}
			s, ok := key.(string)
			if !ok || seen[s] {
				return fmt.Errorf("duplicate or invalid JSON field")
			}
			seen[s] = true
			if err := uniqueJSON(d); err != nil {
				return err
			}
		}
	case '[':
		for d.More() {
			if err := uniqueJSON(d); err != nil {
				return err
			}
		}
	default:
		return fmt.Errorf("invalid JSON value")
	}
	_, err = d.Token()
	return err
}
