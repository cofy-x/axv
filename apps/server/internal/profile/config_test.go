package profile

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestInitializeCreatesOnlyThePortableStarterProfile(t *testing.T) {
	home := filepath.Join(t.TempDir(), "profile")
	p, err := Initialize(home)
	if err != nil || p.RuntimeVersion != 1 || p.Desktop.Addr != "127.0.0.1:3001" || p.Compute.Mode != "disabled" || p.WorkspaceDir != "" {
		t.Fatalf("starter: %#v %v", p, err)
	}
	path := filepath.Join(home, "config.json")
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = Initialize(home); err != nil {
		t.Fatal(err)
	}
	after, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatalf("repeated initialization changed the profile: %v", err)
	}
	entries, err := os.ReadDir(home)
	if err != nil || len(entries) != 1 || entries[0].Name() != "config.json" {
		t.Fatalf("initialized runtime, data or workspace directories: %#v %v", entries, err)
	}
	info, err := os.Stat(path)
	if err != nil || info.Mode().Perm() != 0600 {
		t.Fatalf("configuration is not private: %v", err)
	}
}

func TestComputeReadIgnoresUnrelatedConfigurationAndKeepsComputeErrors(t *testing.T) {
	home := t.TempDir()
	path := filepath.Join(home, "config.json")
	data := `{"runtime_version":1,"desktop":42,"workspace_dir":true,"proxy_url":[],"compute":{"mode":"external","socket":"/run/axv.sock"}}`
	if err := os.WriteFile(path, []byte(data), 0600); err != nil {
		t.Fatal(err)
	}
	p, err := ReadCompute(home)
	if err != nil || p.ComputeError != "" || p.Compute.Socket != "/run/axv.sock" || p.Desktop != (Desktop{}) || p.WorkspaceDir != "" || p.ProxyURL != "" {
		t.Fatalf("compute read depended on desktop: %#v %v", p, err)
	}
	for _, data := range []string{`{"compute":42}`, `{"compute":{"mode":"external","socket":"relative"}}`} {
		if err := os.WriteFile(path, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
		p, err = ReadCompute(home)
		if err != nil || p.ComputeError == "" {
			t.Fatalf("compute error was not preserved for override: %#v %v", p, err)
		}
	}
	for _, data := range []string{`{`, `null`, `{} {}`, `{"runtime_version":2}`, `{"runtime_version":"1"}`} {
		if err := os.WriteFile(path, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := ReadCompute(home); err == nil {
			t.Fatalf("accepted invalid shared configuration: %s", data)
		}
	}
}

func TestSavePreservesAgentConfiguration(t *testing.T) {
	home := t.TempDir()
	path := filepath.Join(home, "config.json")
	original := `{"workspace_dir":"/projects","proxy_url":"http://localhost:7890","future":{"nested":[1,true]},"desktop":{"addr":"127.0.0.1:4100"}}`
	if err := os.WriteFile(path, []byte(original), 0600); err != nil {
		t.Fatal(err)
	}
	if err := SaveCompute(home, Compute{Mode: "external", Socket: "/run/axv/control.sock"}); err != nil {
		t.Fatal(err)
	}
	var values map[string]json.RawMessage
	b, _ := os.ReadFile(path)
	if err := json.Unmarshal(b, &values); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"workspace_dir", "proxy_url", "future", "desktop"} {
		var before map[string]any
		var after map[string]any
		_ = json.Unmarshal([]byte(original), &before)
		_ = json.Unmarshal(b, &after)
		a, _ := json.Marshal(before[key])
		z, _ := json.Marshal(after[key])
		if string(a) != string(z) {
			t.Fatalf("changed %s", key)
		}
	}
	p, err := Read(home)
	if err != nil || p.Compute.Mode != "external" || p.Desktop.Addr != "127.0.0.1:4100" {
		t.Fatalf("read: %+v %v", p, err)
	}
}

func TestInvalidProfilesAreNeverReplaced(t *testing.T) {
	for _, data := range []string{`null`, `[]`, `{`, `{} {}`, `{"runtime_version":42}`, `{"compute":{"mode":"mystery"}}`, `{"compute":{"mode":"managed","host_config":"relative"}}`} {
		t.Run(data, func(t *testing.T) {
			home := t.TempDir()
			path := filepath.Join(home, "config.json")
			_ = os.WriteFile(path, []byte(data), 0600)
			if _, err := Read(home); err == nil {
				t.Fatal("accepted invalid profile")
			}
			if err := SaveCompute(home, Compute{Mode: "disabled"}); err == nil {
				t.Fatal("replaced invalid profile")
			}
			b, _ := os.ReadFile(path)
			if string(b) != data {
				t.Fatal("modified invalid profile")
			}
		})
	}
}

func TestProfileConfigurationSizeLimit(t *testing.T) {
	home := t.TempDir()
	path := filepath.Join(home, "config.json")
	data := bytes.Repeat([]byte(" "), 1<<20)
	copy(data, "{}")
	for _, test := range []struct {
		name string
		run  func() error
		want string
	}{
		{"read", func() error { _, err := Read(home); return err }, "AXV configuration: configuration exceeds 1 MiB"},
		{"preparation", func() error { _, err := ReadComputeSection(home); return err }, "profile configuration exceeds 1 MiB"},
		{"compute", func() error { return SaveCompute(home, Compute{Mode: "disabled"}) }, "AXV configuration: configuration exceeds 1 MiB"},
		{"remote", func() error { _, err := SaveRemoteEnabled(home, true); return err }, "AXV configuration: configuration exceeds 1 MiB"},
		{"cloudflare-switch", func() error { _, err := SaveCloudflareEnabled(home, false); return err }, "configuration exceeds 1 MiB"},
		{"cloudflare-management", func() error { _, _, err := ReadCloudflareConfiguration(home); return err }, "Invalid AXV configuration"},
	} {
		t.Run(test.name, func(t *testing.T) {
			if err := os.WriteFile(path, data, 0600); err != nil {
				t.Fatal(err)
			}
			if err := test.run(); err != nil {
				t.Fatalf("exactly 1 MiB: %v", err)
			}
			oversized := append(data, ' ')
			if err := os.WriteFile(path, oversized, 0600); err != nil {
				t.Fatal(err)
			}
			if err := test.run(); err == nil || err.Error() != test.want {
				t.Fatalf("oversized profile: got %v, want %q", err, test.want)
			}
			got, err := os.ReadFile(path)
			if err != nil || !bytes.Equal(got, oversized) {
				t.Fatalf("oversized profile changed: %v", err)
			}
		})
	}
}

func TestConfigUpdatesStayWithinReadLimit(t *testing.T) {
	// The account fields permit enabling Cloudflare. Every update below adds
	// fields to this document, while the unknown value must survive the update.
	const prefix = `{"cloudflare":{"origin":"https://axv.example.com","issuer":"https://my-team.cloudflareaccess.com","audience":"aud","owner_subject":"owner"},"future":"`
	const suffix = `"}`
	updates := map[string]func(string, string) error{
		"compute": func(home, _ string) error {
			return SaveCompute(home, Compute{Mode: "disabled"})
		},
		"remote": func(home, _ string) error {
			_, err := SaveRemoteEnabled(home, true)
			return err
		},
		"ingress": func(home, _ string) error {
			_, err := SaveCloudflareEnabled(home, true)
			return err
		},
		"management": func(home, revision string) error {
			settings := completeCloudflare()
			settings.Enabled = false
			_, _, err := SaveCloudflareConfiguration(home, revision, settings)
			return err
		},
		"token": func(home, revision string) error {
			_, _, err := SaveCloudflareAPIToken(home, revision, "token")
			return err
		},
	}
	for name, update := range updates {
		t.Run(name, func(t *testing.T) {
			home := t.TempDir()
			path := filepath.Join(home, "config.json")
			save := func(future string) error {
				t.Helper()
				if err := os.WriteFile(path, []byte(prefix+future+suffix), 0600); err != nil {
					t.Fatal(err)
				}
				_, revision, err := ReadCloudflareConfiguration(home)
				if err != nil {
					t.Fatal(err)
				}
				return update(home, revision)
			}
			read := func() []byte {
				t.Helper()
				data, err := os.ReadFile(path)
				if err != nil {
					t.Fatal(err)
				}
				return data
			}

			if err := save(""); err != nil {
				t.Fatal(err)
			}
			pretty := read()
			if !bytes.HasSuffix(pretty, []byte("\n")) || !bytes.Contains(pretty, []byte("\n  ")) {
				t.Fatal("small profile lost its usual indented representation")
			}
			var compact bytes.Buffer
			if err := json.Compact(&compact, pretty); err != nil {
				t.Fatal(err)
			}
			future := strings.Repeat("x", maxConfigBytes-compact.Len())
			if err := save(future); err != nil {
				t.Fatalf("update at the limit: %v", err)
			}
			saved := read()
			if len(saved) != maxConfigBytes || !bytes.Contains(saved, []byte(`"future":"`+future+`"`)) {
				t.Fatalf("size = %d or unknown field changed", len(saved))
			}
			if _, err := Read(home); err != nil {
				t.Fatalf("saved profile is unreadable: %v", err)
			}
			if err := save(future + "x"); !errors.Is(err, errConfigTooLarge) {
				t.Fatalf("update above the limit: %v", err)
			}
			if string(read()) != prefix+future+"x"+suffix {
				t.Fatal("rejected update replaced the previous configuration")
			}
		})
	}
}

func TestReadDoesNotCreateProfile(t *testing.T) {
	home := filepath.Join(t.TempDir(), "missing")
	p, err := Read(home)
	if err != nil || p.Compute.Mode != "disabled" {
		t.Fatalf("%+v %v", p, err)
	}
	if _, err = os.Stat(home); !os.IsNotExist(err) {
		t.Fatalf("read created profile: %v", err)
	}
}

func TestDesktopRetainsComputeErrorsWithoutDiscardingTheProfile(t *testing.T) {
	for _, value := range []string{`{"mode":"managed","host_config":"relative"}`, `{"mode":"mystery"}`, `42`, `{"mode":42}`} {
		t.Run(value, func(t *testing.T) {
			home := t.TempDir()
			path := filepath.Join(home, "config.json")
			data := `{"runtime_version":1,"workspace_dir":"/projects","compute":` + value + `}`
			if err := os.WriteFile(path, []byte(data), 0600); err != nil {
				t.Fatal(err)
			}
			profile, err := ReadDesktop(home)
			if err != nil || profile.ComputeError == "" || profile.WorkspaceDir != "/projects" {
				t.Fatalf("desktop could not retain compute failure: %#v %v", profile, err)
			}
			if _, err := Read(home); err == nil {
				t.Fatal("strict reader accepted invalid compute settings")
			}
			if _, err := InitializeDesktop(home); err != nil {
				t.Fatal(err)
			}
			got, _ := os.ReadFile(path)
			if string(got) != data {
				t.Fatal("desktop initialization modified broken compute configuration")
			}
		})
	}
	for _, value := range []string{`{`, `null`, `{} {}`, `{"runtime_version":9}`, `{"desktop":{"data_dir":42}}`} {
		home := t.TempDir()
		os.WriteFile(filepath.Join(home, "config.json"), []byte(value), 0600)
		if _, err := ReadDesktop(home); err == nil {
			t.Fatalf("desktop accepted invalid whole profile: %s", value)
		}
	}
}
