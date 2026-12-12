package profile

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"

	"github.com/cofy-x/axv/apps/server/internal/cloudflare/policy"
	"github.com/cofy-x/axv/apps/server/internal/platform/atomicfile"
)

// Initialize publishes defaults only when absent and never creates a workspace.
func Initialize(home string) (Profile, error) {
	return initialize(home, readStrict)
}

// InitializeDesktop preserves compute configuration errors for the Web setup UI.
func InitializeDesktop(home string) (Profile, error) {
	return initialize(home, readDesktop)
}

func initialize(home string, mode readMode) (Profile, error) {
	if err := os.MkdirAll(home, 0700); err != nil {
		return Profile{}, fmt.Errorf("create AXV home: %w", err)
	}
	defaults := Profile{RuntimeVersion: 1, Desktop: Desktop{Addr: "127.0.0.1:3001"}, Remote: Remote{Hostname: "axv"}, Compute: Compute{Mode: "disabled"}}
	if err := createDefault(filepath.Join(home, "config.json"), defaults); err != nil {
		return Profile{}, fmt.Errorf("initialize AXV configuration: %w", err)
	}
	return readProfile(home, mode)
}

// SaveCompute updates only fields owned by this package, preserving workspace,
// proxy and future agent settings. The caller holds the profile command lock.
func SaveCompute(home string, c Compute) error {
	if _, err := Read(home); err != nil {
		return err
	}
	path := filepath.Join(home, "config.json")
	values, err := readConfigForUpdate(path)
	if err != nil {
		return err
	}
	values["runtime_version"] = json.RawMessage("1")
	values["compute"], err = json.Marshal(c)
	if err != nil {
		return err
	}
	return writeConfig(path, values)
}

// RemotePatch describes an atomic update to mutable remote access fields.
// Nil pointers preserve the existing configured value.
type RemotePatch struct {
	Enabled     *bool
	Hostname    *string
	OwnerUserID *string
}

// SaveRemoteEnabled changes only the durable remote switch. The caller holds
// Lock, shared with compute preparation and CLI profile writers. Unknown fields
// and the existing enrollment identity settings retain their ownership.
func SaveRemoteEnabled(home string, enabled bool) (Remote, error) {
	return SaveRemote(home, RemotePatch{Enabled: &enabled})
}

// SaveRemote updates selected remote fields atomically while preserving unknown
// profile and remote keys. The caller holds Lock.
func SaveRemote(home string, patch RemotePatch) (Remote, error) {
	remote, err := ReadRemote(home)
	if err != nil {
		return Remote{}, err
	}
	next := remote
	if patch.Enabled != nil {
		next.Enabled = *patch.Enabled
	}
	if patch.Hostname != nil {
		next.Hostname = *patch.Hostname
	}
	if patch.OwnerUserID != nil {
		next.OwnerUserID = *patch.OwnerUserID
	}
	if err := ValidateRemote(next); err != nil {
		return Remote{}, err
	}
	if next == remote {
		return remote, nil
	}
	path := filepath.Join(home, "config.json")
	values, err := readConfigForUpdate(path)
	if err != nil {
		return Remote{}, err
	}
	fields := map[string]json.RawMessage{}
	if data, exists := values["remote"]; exists {
		if err := decode(data, &fields); err != nil {
			return Remote{}, err
		}
		// Recheck the exact data we will preserve if an external editor replaced
		// the profile between reads. Participating AXV writers hold the lock.
		remote = Remote{}
		if err := decode(data, &remote); err != nil {
			return Remote{}, err
		}
		if err := ValidateRemote(remote); err != nil {
			return Remote{}, err
		}
	}
	if patch.Enabled != nil {
		fields["enabled"], _ = json.Marshal(*patch.Enabled)
		remote.Enabled = *patch.Enabled
	}
	if patch.Hostname != nil {
		if *patch.Hostname == "" {
			delete(fields, "hostname")
		} else {
			fields["hostname"], _ = json.Marshal(*patch.Hostname)
		}
		remote.Hostname = *patch.Hostname
	}
	if patch.OwnerUserID != nil {
		if *patch.OwnerUserID == "" {
			delete(fields, "owner_user_id")
		} else {
			fields["owner_user_id"], _ = json.Marshal(*patch.OwnerUserID)
		}
		remote.OwnerUserID = *patch.OwnerUserID
	}
	if err := ValidateRemote(remote); err != nil {
		return Remote{}, err
	}
	if _, hasVersion := values["runtime_version"]; !hasVersion {
		values["runtime_version"] = json.RawMessage("1")
	}
	values["remote"], _ = json.Marshal(fields)
	if err := writeConfig(path, values); err != nil {
		return Remote{}, err
	}
	if remote.Hostname == "" {
		remote.Hostname = "axv"
	}
	return remote, nil
}

// SaveCloudflareEnabled updates only the ingress switch while preserving unknown
// profile and Cloudflare fields. The caller holds the shared profile Lock.
func SaveCloudflareEnabled(home string, enabled bool) (policy.Configuration, error) {
	path := filepath.Join(home, "config.json")
	values, err := readConfigForUpdate(path)
	if err != nil {
		return policy.Configuration{}, err
	}
	var version int
	if raw, exists := values["runtime_version"]; exists {
		if err := json.Unmarshal(raw, &version); err != nil {
			return policy.Configuration{}, fmt.Errorf("AXV runtime_version must be a supported integer")
		}
		if version != 0 && version != 1 {
			return policy.Configuration{}, fmt.Errorf("unsupported AXV runtime_version %d", version)
		}
	}
	settings := policy.Configuration{}
	fields := map[string]json.RawMessage{}
	if raw, exists := values["cloudflare"]; exists {
		if err := decode(raw, &fields); err != nil {
			return policy.Configuration{}, err
		}
		if err := decode(raw, &settings); err != nil {
			return policy.Configuration{}, err
		}
	}
	previous := settings.Enabled
	settings.Enabled = enabled
	if err := policy.Validate(settings); err != nil {
		return policy.Configuration{}, err
	}
	if settings.Listen == "" {
		settings.Listen = policy.DefaultDesktopListen
	}
	if previous == enabled {
		return settings, nil
	}
	fields["enabled"], _ = json.Marshal(enabled)
	values["cloudflare"], _ = json.Marshal(fields)
	if err := writeConfig(path, values); err != nil {
		return policy.Configuration{}, err
	}
	return settings, nil
}

func readConfigForUpdate(path string) (map[string]json.RawMessage, error) {
	values := map[string]json.RawMessage{}
	data, err := readConfigFile(path)
	if os.IsNotExist(err) {
		return values, nil
	}
	if err != nil {
		return nil, err
	}
	if err := decode(data, &values); err != nil {
		return nil, err
	}
	return values, nil
}

func writeConfig(path string, values map[string]json.RawMessage) error {
	data, err := marshalConfig(values)
	if err != nil {
		return err
	}
	return atomicfile.Write(path, data, 0600)
}

// Preserve human-readable JSON where it fits. Both the content and the optional
// trailing newline count towards the same limit used when reopening the file.
func marshalConfig(value any) ([]byte, error) {
	data, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return nil, err
	}
	if len(data) > maxConfigBytes {
		data, err = json.Marshal(value)
		if err != nil {
			return nil, err
		}
		if len(data) > maxConfigBytes {
			return nil, errConfigTooLarge
		}
	}
	if len(data) < maxConfigBytes {
		data = append(data, '\n')
	}
	return data, nil
}

func createDefault(path string, defaults any) error {
	if _, err := os.Lstat(path); err == nil {
		return nil
	} else if !os.IsNotExist(err) {
		return err
	}
	data, err := marshalConfig(defaults)
	if err != nil {
		return err
	}
	file, err := os.CreateTemp(filepath.Dir(path), ".config-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	if _, err := file.Write(data); err != nil {
		file.Close()
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	// Link publishes the complete file without replacing a concurrent initializer
	// or an existing user configuration. The temporary file is always removed.
	if err := os.Link(file.Name(), path); err != nil && !os.IsExist(err) {
		return err
	}
	return nil
}
