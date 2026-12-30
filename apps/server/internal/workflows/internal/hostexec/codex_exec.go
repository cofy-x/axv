package hostexec

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"

	"github.com/cofy-x/axv/apps/server/internal/platform/filelock"
	"github.com/cofy-x/axv/apps/server/internal/platform/limitedbuffer"
	"github.com/cofy-x/axv/apps/server/internal/platform/netproxy"
)

// Keep the login and proxy in the provider process. Its shell receives only
// the fixed environment in codexArgs, never the calling desktop environment.
func (e *Executor) providerEnv(ctx context.Context) []string {
	env := environment("PATH", "HOME", "USER", "LANG", "LC_ALL", "TMPDIR", "CODEX_HOME",
		"CODEX_CA_CERTIFICATE", "SSL_CERT_FILE", "SSL_CERT_DIR",
		"HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy")
	for _, key := range []string{"HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"} {
		if os.Getenv(key) != "" {
			return env
		}
	}
	if e.proxy == "" {
		return append(env, netproxy.SystemProxyEnv(ctx)...)
	}
	if strings.HasPrefix(e.proxy, "socks5") {
		return append(env, "ALL_PROXY="+e.proxy, "all_proxy="+e.proxy)
	}
	return append(env, "HTTP_PROXY="+e.proxy, "HTTPS_PROXY="+e.proxy, "http_proxy="+e.proxy, "https_proxy="+e.proxy)
}

func (e *Executor) runCodex(ctx context.Context, in Invocation, lease *os.File) (Receipt, error) {
	if (in.Resume != "" && !threadID.MatchString(in.Resume)) || !json.Valid(in.Schema) || len(in.Prompt) == 0 {
		return Receipt{}, errors.New("Missing workflow prompt, schema or verified provider thread")
	}
	work := lease.Name() + ".work"
	if os.Mkdir(work, 0700) != nil {
		return Receipt{}, errors.New("Cannot create the private workflow directory")
	}
	defer os.RemoveAll(work)
	schema, output := filepath.Join(work, "schema.json"), filepath.Join(work, "result.json")
	if os.WriteFile(schema, in.Schema, 0600) != nil {
		return Receipt{}, errors.New("Cannot prepare the workflow response schema")
	}

	cwd := in.Root
	if in.Blind {
		cwd = filepath.Join(work, "materials")
		if in.Write || in.Retain || in.Resume != "" || !e.copyMaterials(in, cwd) {
			return Receipt{}, errors.New("Blind review requires fresh, isolated regular files without project instructions (16 MiB total)")
		}
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	cmd := exec.CommandContext(ctx, "codex", codexArgs(in, cwd, schema, output)...)
	if cmd.Err != nil {
		return Receipt{}, errors.New("Install Codex CLI on the AXV host")
	}
	cmd.Dir, cmd.Env, cmd.Stdin = cwd, e.providerEnv(ctx), strings.NewReader(in.Prompt)
	events := &codexEvents{in: in, cancel: cancel}
	diagnostics := &limitedbuffer.Buffer{Limit: 32 << 10}
	cmd.Stdout, cmd.Stderr = events, diagnostics
	err := runOwned(ctx, cmd, lease)
	receipt := events.receipt
	switch {
	case events.err != nil:
		return receipt, events.err
	case ctx.Err() != nil:
		return receipt, ctx.Err()
	case errors.Is(err, exec.ErrWaitDelay):
		return receipt, fmt.Errorf("%w: Codex output streams did not close", ErrInterrupted)
	case err != nil && processInterrupted(cmd):
		return receipt, fmt.Errorf("%w: Codex process terminated by signal", ErrInterrupted)
	case err != nil && receipt.Thread != "":
		return receipt, fmt.Errorf("%w: Codex process exited without a confirmed receipt", ErrInterrupted)
	case err != nil:
		return receipt, codexFailure(diagnostics.Data)
	case !events.done || len(events.line) != 0:
		return receipt, fmt.Errorf("%w: Incomplete Codex turn evidence", ErrInterrupted)
	}

	root, err := os.OpenRoot(work)
	if err != nil {
		return receipt, fmt.Errorf("%w: Codex result directory unavailable", ErrInterrupted)
	}
	defer root.Close()
	data, ok := privateRead(root, "result.json", 256<<10)
	if !ok || !json.Valid(data) {
		return receipt, fmt.Errorf("%w: Missing, invalid or oversized Codex result (256 KiB maximum)", ErrInterrupted)
	}
	receipt.Output = data
	return receipt, nil
}

// Use a named permission profile. A standard workspace-write sandbox can
// still read unrelated host files. :minimal provides only platform utilities.
// Linux needs the CLI executable itself to enter its inner sandbox, including
// when an administrator's proxy wrapper precedes the real binary on PATH.
// macOS CLT shims (/usr/bin/python3) and Homebrew toolchains need read access
// to their installation roots to execute inside Seatbelt.
func codexPermissions(root string, write bool) string {
	mode := "read"
	if write {
		mode = "write"
	}
	fields := []string{"glob_scan_max_depth=8", `":minimal"="read"`, `":project_roots"=` + strconv.Quote(mode)}
	if write {
		fields = append(fields, strconv.Quote(filepath.Join(root, ".git"))+`="read"`)
	}
	if runtime.GOOS == "darwin" {
		for _, dir := range []string{"/Library/Developer/CommandLineTools", "/opt/homebrew"} {
			if info, err := os.Stat(dir); err == nil && info.IsDir() {
				fields = append(fields, strconv.Quote(dir)+`="read"`)
			}
		}
	}
	seen := map[string]bool{}
	for _, dir := range filepath.SplitList(os.Getenv("PATH")) {
		if !filepath.IsAbs(dir) {
			continue
		}
		path, err := filepath.EvalSymlinks(filepath.Join(dir, "codex"))
		if err != nil || seen[path] {
			continue
		}
		if info, err := os.Stat(path); err == nil && info.Mode().IsRegular() && info.Mode()&0111 != 0 {
			fields = append(fields, strconv.Quote(path)+`="read"`)
			seen[path] = true
		}
	}
	for _, pattern := range []string{".env*", ".ssh", ".aws", ".netrc", ".npmrc", "auth.json", "*.pem", "*.key", "id_rsa", "id_ed25519"} {
		fields = append(fields, strconv.Quote(filepath.Join(root, "**", pattern))+`="deny"`)
	}
	return "permissions.axv.filesystem={" + strings.Join(fields, ",") + "}"
}

func shellEnvConfig(goos string) string {
	if goos == "darwin" {
		return `shell_environment_policy.set={PATH="/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin",LANG="en_US.UTF-8",GIT_OPTIONAL_LOCKS="0"}`
	}
	return `shell_environment_policy.set={PATH="/usr/local/bin:/usr/bin:/bin",LANG="C.UTF-8",GIT_OPTIONAL_LOCKS="0"}`
}

func codexArgs(in Invocation, cwd, schema, output string) []string {
	args := []string{"--ask-for-approval", "never", "exec", "--strict-config", "--ignore-user-config", "--ignore-rules",
		"--skip-git-repo-check", "--json", "--color", "never", "--output-schema", schema, "--output-last-message", output}
	if in.Model != "" {
		args = append(args, "--model", in.Model)
	}
	if in.ReasoningEffort != "" {
		args = append(args, "-c", "model_reasoning_effort="+strconv.Quote(in.ReasoningEffort))
	}
	for _, config := range []string{
		`default_permissions="axv"`, codexPermissions(cwd, in.Write), "permissions.axv.network.enabled=false",
		`approval_policy="never"`, `cli_auth_credentials_store="auto"`, `web_search="disabled"`,
		"allow_login_shell=false", "project_doc_max_bytes=0", "project_root_markers=[]",
		"agents.enabled=false", "skills.bundled.enabled=false", "mcp_servers={}",
		`shell_environment_policy.inherit="none"`, shellEnvConfig(runtime.GOOS),
	} {
		args = append(args, "-c", config)
	}
	for _, feature := range []string{"shell_snapshot", "hooks", "apps", "plugins", "remote_plugin", "browser_use",
		"browser_use_external", "in_app_browser", "computer_use", "image_generation", "workspace_dependencies"} {
		args = append(args, "--disable", feature)
	}
	if in.Resume != "" {
		args = append(args, "resume", in.Resume)
	} else if !in.Retain {
		args = append(args, "--ephemeral")
	}
	return append(args, "-")
}

func (e *Executor) copyMaterials(in Invocation, dst string) bool {
	if len(in.Materials) == 0 || os.Mkdir(dst, 0700) != nil {
		return false
	}
	root, err := os.OpenRoot(in.Root)
	if err != nil {
		return false
	}
	defer root.Close()
	remaining := int64(16 << 20)
	for _, name := range in.Materials {
		if e.validMaterial == nil || !e.validMaterial(name) || strings.EqualFold(filepath.Base(name), "AGENTS.md") ||
			strings.EqualFold(filepath.Base(name), "AGENTS.override.md") {
			return false
		}
		data, ok := privateRead(root, name, remaining)
		if !ok {
			return false
		}
		remaining -= int64(len(data))
		target := filepath.Join(dst, name)
		if os.MkdirAll(filepath.Dir(target), 0700) != nil || os.WriteFile(target, data, 0600) != nil {
			return false
		}
	}
	return true
}

func privateRead(root *os.Root, name string, limit int64) ([]byte, bool) {
	// os.Root can resolve a final in-root symlink internally before opening.
	before, err := root.Lstat(name)
	if err != nil || !before.Mode().IsRegular() {
		return nil, false
	}
	f, err := filelock.OpenRootNoFollow(root, name, os.O_RDONLY, 0)
	if err != nil {
		return nil, false
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !os.SameFile(before, info) || !info.Mode().IsRegular() || info.Size() > limit || !filelock.SingleLink(info) {
		return nil, false
	}
	data, err := io.ReadAll(io.LimitReader(f, info.Size()+1))
	return data, err == nil && int64(len(data)) == info.Size()
}
