package apps

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"math"
	"net"
	"net/url"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/cofy-x/axv/apps/server/internal/platform/sqlitemigrate"
)

const (
	ServiceTargetLocal = "local"
	ServiceTargetVM    = "vm"
	ServiceTargetURL   = "url"
)

type ServiceConfig struct {
	TargetType  string `json:"targetType"`
	Port        int    `json:"port,omitempty"`
	Path        string `json:"path,omitempty"`
	ProjectID   string `json:"projectId,omitempty"`
	ProjectName string `json:"projectName,omitempty"`
	URL         string `json:"url,omitempty"`
	RemoteURL   string `json:"remoteUrl,omitempty"`
}

type UpsertServiceInput struct {
	ID                 string        `json:"id"`
	Title              string        `json:"title"`
	Description        string        `json:"description,omitempty"`
	Icon               string        `json:"icon,omitempty"`
	Window             WindowConfig  `json:"window,omitempty"`
	Service            ServiceConfig `json:"service"`
	ExpectedGeneration *int64        `json:"expectedGeneration,omitempty"`
}

type LaunchResult struct {
	Mode        string `json:"mode"` // "embed" | "remote-fallback" | "local-only" | "unavailable"
	EmbedURL    string `json:"embedUrl,omitempty"`
	ExternalURL string `json:"externalUrl,omitempty"`
	LocalURL    string `json:"localUrl,omitempty"`
	Reachable   bool   `json:"reachable"`
	Note        string `json:"note,omitempty"`
	Error       string `json:"error,omitempty"`
}

func normalizeServicePath(raw string) (string, error) {
	p := strings.TrimSpace(raw)
	if p == "" {
		return "/", nil
	}
	if !strings.HasPrefix(p, "/") || strings.HasPrefix(p, "//") || strings.ContainsAny(p, " \t\r\n\\") || strings.ContainsRune(p, 0) {
		return "", failure("invalid_service_config", "Service path must start with a single '/' and contain no whitespace.")
	}
	if len(p) > 512 {
		return "", failure("invalid_service_config", "Service path must be at most 512 characters.")
	}
	return p, nil
}

func normalizeHTTPSURL(raw, fieldName string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	u, err := url.Parse(trimmed)
	if err != nil || u == nil || strings.ToLower(u.Scheme) != "https" || u.Hostname() == "" || u.User != nil {
		return "", failure("invalid_service_config", fmt.Sprintf("%s must be a valid https:// URL without embedded credentials.", fieldName))
	}
	host := strings.ToLower(u.Hostname())
	if host == "localhost" || strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".local") || strings.HasSuffix(host, ".internal") {
		return "", failure("invalid_service_config", fmt.Sprintf("%s must point to a public or published HTTPS host, not a local address.", fieldName))
	}
	if ip := net.ParseIP(host); ip != nil && !isSafePublicIP(ip) {
		return "", failure("invalid_service_config", fmt.Sprintf("%s cannot target a private or loopback IP address.", fieldName))
	}
	if len(trimmed) > 1024 {
		return "", failure("invalid_service_config", fmt.Sprintf("%s must be at most 1024 characters.", fieldName))
	}
	return u.String(), nil
}

func normalizeServiceConfig(cfg ServiceConfig) (ServiceConfig, error) {
	switch cfg.TargetType {
	case ServiceTargetLocal:
		if cfg.Port < 1024 || cfg.Port > 65535 {
			return ServiceConfig{}, failure("invalid_service_config", "Local service port must be between 1024 and 65535.")
		}
		p, err := normalizeServicePath(cfg.Path)
		if err != nil {
			return ServiceConfig{}, err
		}
		out := ServiceConfig{
			TargetType: ServiceTargetLocal,
			Port:       cfg.Port,
			Path:       p,
		}
		if strings.TrimSpace(cfg.RemoteURL) != "" {
			rURL, err := normalizeHTTPSURL(cfg.RemoteURL, "Remote URL")
			if err != nil {
				return ServiceConfig{}, err
			}
			out.RemoteURL = rURL
		}
		return out, nil

	case ServiceTargetVM:
		projectID := strings.TrimSpace(cfg.ProjectID)
		if projectID == "" || len(projectID) > 128 || strings.IndexFunc(projectID, unicode.IsControl) >= 0 {
			return ServiceConfig{}, failure("invalid_service_config", "VM service requires a valid projectId.")
		}
		if cfg.Port < 1024 || cfg.Port > 65535 {
			return ServiceConfig{}, failure("invalid_service_config", "VM service port must be between 1024 and 65535.")
		}
		p, err := normalizeServicePath(cfg.Path)
		if err != nil {
			return ServiceConfig{}, err
		}
		projectName := strings.TrimSpace(cfg.ProjectName)
		if utf8.RuneCountInString(projectName) > 80 || strings.IndexFunc(projectName, unicode.IsControl) >= 0 {
			return ServiceConfig{}, failure("invalid_service_config", "VM project display name must be at most 80 printable characters.")
		}
		out := ServiceConfig{
			TargetType:  ServiceTargetVM,
			ProjectID:   projectID,
			ProjectName: projectName,
			Port:        cfg.Port,
			Path:        p,
		}
		if strings.TrimSpace(cfg.RemoteURL) != "" {
			rURL, err := normalizeHTTPSURL(cfg.RemoteURL, "Remote URL")
			if err != nil {
				return ServiceConfig{}, err
			}
			out.RemoteURL = rURL
		}
		return out, nil

	case ServiceTargetURL:
		targetURL, err := normalizeHTTPSURL(cfg.URL, "Service URL")
		if err != nil {
			return ServiceConfig{}, err
		}
		return ServiceConfig{
			TargetType: ServiceTargetURL,
			URL:        targetURL,
		}, nil

	default:
		return ServiceConfig{}, failure("invalid_service_config", "Service targetType must be local, vm, or url.")
	}
}

func normalizeServiceManifest(input UpsertServiceInput) (Manifest, ServiceConfig, error) {
	service, err := normalizeServiceConfig(input.Service)
	if err != nil {
		return Manifest{}, ServiceConfig{}, err
	}
	icon := input.Icon
	if icon == "" {
		icon = "network"
	}
	manifest, err := normalizeManifest(Manifest{
		SchemaVersion: 2,
		APIVersion:    2,
		ID:            input.ID,
		Title:         input.Title,
		Description:   input.Description,
		Version:       "1.0.0",
		Entry:         "index.html",
		Icon:          icon,
		Window:        input.Window,
	})
	if err != nil {
		return Manifest{}, ServiceConfig{}, err
	}
	return manifest, service, nil
}

func (s *Store) UpsertService(ctx context.Context, input UpsertServiceInput) (app Record, created bool, err error) {
	manifest, service, err := normalizeServiceManifest(input)
	if err != nil {
		return app, false, err
	}
	manifestBytes, err := json.Marshal(manifest)
	if err != nil {
		return app, false, err
	}
	serviceBytes, err := json.Marshal(service)
	if err != nil {
		return app, false, err
	}
	now := s.timestamp()
	err = sqlitemigrate.WithTransaction(ctx, s.db, func(tx *sql.Tx) error {
		current, _, err := s.readTxRecord(ctx, tx, manifest.ID)
		if err != nil && !isCode(err, "app_not_found") {
			return err
		}
		created = isCode(err, "app_not_found")
		if created && input.ExpectedGeneration != nil || !created && (input.ExpectedGeneration == nil || *input.ExpectedGeneration != current.Generation) {
			return conflict()
		}
		generation := int64(1)
		enabled := true
		if !created {
			if current.Kind != KindService {
				return failure("app_conflict", "An application with this ID already exists as a bundle.")
			}
			if current.Generation == math.MaxInt64 {
				return conflict()
			}
			generation = current.Generation + 1
			if current.Installed {
				enabled = current.Enabled
			}
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO app_records(id,kind,digest,manifest_json,grants_json,service_json,generation,enabled,installed,created_at,updated_at)
VALUES(?,?,'',?,'{}',?,?,?,1,?,?)
ON CONFLICT(id) DO UPDATE SET
	manifest_json=excluded.manifest_json,
	service_json=excluded.service_json,
	generation=excluded.generation,
	enabled=excluded.enabled,
	installed=1,
	updated_at=excluded.updated_at`,
			manifest.ID, KindService, string(manifestBytes), string(serviceBytes), generation, enabled, now, now); err != nil {
			return err
		}
		app, _, err = s.readTxRecord(ctx, tx, manifest.ID)
		return err
	})
	return app, created, err
}
