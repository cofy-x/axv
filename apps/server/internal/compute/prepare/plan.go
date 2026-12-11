package prepare

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/artifactcache"
	"github.com/cofy-x/axv/apps/server/internal/compute"
	"github.com/cofy-x/axv/apps/server/internal/compute/artifacts"
	"github.com/cofy-x/axv/apps/server/internal/compute/internal/providerutil"
	"github.com/cofy-x/axv/apps/server/internal/platform/owneddir"
	"github.com/cofy-x/axv/apps/server/internal/profile"
)

type artifact = artifactcache.Artifact
type artifactCatalog = artifacts.Catalog

func productionCatalog() artifactCatalog { return artifacts.Official() }

func (e *Engine) Plan(ctx context.Context, request Request) (Plan, error) {
	check, err := e.Check(ctx)
	if err != nil {
		return Plan{}, err
	}
	p, spec := e.initPlanSpec(check, request)
	current, profileErr := profile.Read(e.options.Home)
	if profileErr == nil {
		spec.ComputeMode = current.Compute.Mode
	}
	if check.LockedReason != "" {
		p.Checks = append(p.Checks, blocked("configuration_locked", "Configuration source", check.LockedReason))
	}
	switch {
	case check.Configured && profileErr == nil:
		e.planExistingConfig(&p, &spec, check, request, current)
	case e.platform == "darwin" && (p.Request.HostConfig != "" || p.Request.Socket != ""):
		e.planImportedDarwin(ctx, &p, &spec)
	case e.platform == "linux":
		e.planLinuxHost(ctx, &p, &spec)
	case e.platform == "darwin":
		e.planDarwinManaged(ctx, &p, &spec)
	}
	e.enrichPlanDownloads(ctx, &p, spec)
	if check.ActiveJob != nil {
		p.Checks = append(p.Checks, blocked("active_task", "Preparation task", "Another preparation task is already running. Follow it before starting a new task."))
	}
	for _, condition := range p.Checks {
		if condition.Status == "blocked" {
			p.CanStart = false
		}
	}
	spec.Plan = p
	if err = e.store.savePlan(ctx, spec); err != nil {
		return Plan{}, err
	}
	e.options.Logger.Info("preparation.plan_created", "planId", p.ID, "provider", p.Provider, "canStart", p.CanStart)
	return p, nil
}

func (e *Engine) initPlanSpec(check Check, request Request) (Plan, specification) {
	r := mergeRequest(check.Defaults, request)
	p := Plan{
		CacheHome: e.cache.Home, ID: compute.NewID("plan"), CreatedAt: now(),
		ExpiresAt: time.Now().UTC().Add(30 * time.Minute).Format(time.RFC3339Nano),
		Platform:  e.platform, Arch: e.arch, Request: r,
		Actions: []string{}, Downloads: []Download{}, Checks: append([]Requirement{}, check.Checks...),
		CanStart: true, ConfigPath: filepath.Join(e.options.Home, "config.json"),
		HostConfigPath: filepath.Join(e.options.Home, "host.json"), Activation: "configured",
	}
	if r.GuestVersion != "" && (e.platform != "darwin" || r.ImageSource != "official" || r.ImageBundle != "" || r.HostConfig != "" || r.Socket != "") {
		p.Checks = append(p.Checks, blocked("guest_version", "Guest version", "Select an official Guest image to request a version."))
	}
	// Plans perform fresh dependency checks; cached status must not preserve a
	// blocker that the user has already resolved since the previous poll.
	filteredChecks := p.Checks[:0]
	for _, condition := range p.Checks {
		if condition.ID != "platform_dependencies" && condition.ID != "lima_dependency" && condition.ID != "dependency_check" {
			filteredChecks = append(filteredChecks, condition)
		}
	}
	p.Checks = filteredChecks
	if e.options.Activator != nil {
		p.Activation = "ready"
	}
	spec := specification{Plan: p, LimaVersion: compute.SupportedLimaVersion, LimaArtifact: e.catalog.Lima[e.arch]}
	var err error
	spec.OriginalCompute, spec.ComputeFingerprint, err = readCompute(e.options.Home)
	if err != nil {
		p.Checks = append(p.Checks, blocked("configuration", "Profile configuration", err.Error()))
	}
	return p, spec
}

func mergeRequest(defaults, request Request) Request {
	r := defaults
	if request.StorageRoot != "" {
		r.StorageRoot = request.StorageRoot
		if request.LimaHome == "" {
			r.LimaHome = filepath.Join(r.StorageRoot, "lima")
		}
	}
	if request.LimaHome != "" {
		r.LimaHome = request.LimaHome
	}
	if request.CPUs != 0 {
		r.CPUs = request.CPUs
	}
	if request.MemoryMiB != 0 {
		r.MemoryMiB = request.MemoryMiB
	}
	if request.DiskGiB != 0 {
		r.DiskGiB = request.DiskGiB
	}
	if request.Machines != 0 {
		r.Machines = request.Machines
	}
	if request.Socket != "" {
		r.Socket = request.Socket
	}
	r.HostConfig = request.HostConfig
	if request.ImageSource != "" {
		r.ImageSource = request.ImageSource
		if r.ImageSource != "bundle" {
			r.ImageBundle = ""
		}
	}
	if request.ImageBundle != "" {
		if request.ImageSource == "" {
			r.ImageSource = "bundle"
		}
		r.ImageBundle = request.ImageBundle
	}
	if request.GuestVersion != "" {
		if request.ImageSource == "" && request.ImageBundle == "" {
			r.ImageSource, r.ImageBundle = "official", ""
		}
		r.GuestVersion = request.GuestVersion
	}
	return r
}

func sameExistingRequest(defaults, request Request) bool {
	r := mergeRequest(defaults, request)
	return r.StorageRoot == defaults.StorageRoot && r.LimaHome == defaults.LimaHome && r.CPUs == defaults.CPUs && r.MemoryMiB == defaults.MemoryMiB && r.DiskGiB == defaults.DiskGiB && r.Machines == defaults.Machines && r.Socket == defaults.Socket && r.HostConfig == "" && r.ImageSource == defaults.ImageSource && r.ImageBundle == defaults.ImageBundle && r.GuestVersion == defaults.GuestVersion
}

func validateCapacity(r Request) error {
	if r.CPUs < 1 || r.CPUs > 4096 || r.MemoryMiB < 256 || r.MemoryMiB > 1<<30 || r.DiskGiB < 1 || r.DiskGiB > 1<<30 || r.Machines < 1 || r.Machines > 100 {
		return fmt.Errorf("use CPUs 1–4096, memory 256 MiB or more, disk 1 GiB or more, and 1–100 machines")
	}
	return nil
}

func (e *Engine) validateStorage(r Request) (Request, error) {
	var err error
	if r.StorageRoot, err = absoluteDirectory(r.StorageRoot); err != nil {
		return r, err
	}
	if r.LimaHome, err = absoluteDirectory(r.LimaHome); err != nil {
		return r, err
	}
	if !shortLimaHome(r.LimaHome) {
		return r, fmt.Errorf("Lima's SSH socket path would exceed macOS's limit. Choose a shorter AXV_HOME (AXV_DEV_HOME for development), or explicitly select a shorter dedicated Lima directory in advanced settings")
	}
	if len(filepath.Join(e.options.Home, "host", "control.sock")) > 100 {
		return r, fmt.Errorf("AXV_HOME is too long for the VM service socket; use a shorter profile path")
	}
	resolvedCache, cacheErr := absoluteDirectory(e.cache.Home)
	if cacheErr != nil {
		return r, cacheErr
	}
	for _, managed := range []string{filepath.Join(r.StorageRoot, "compute"), filepath.Join(r.StorageRoot, "images"), r.LimaHome} {
		if within(resolvedCache, managed) || within(managed, resolvedCache) {
			return r, fmt.Errorf("VM runtime directories must be separate from AXV_CACHE_HOME")
		}
	}
	for _, reserved := range []string{filepath.Join(r.StorageRoot, "compute"), filepath.Join(r.StorageRoot, "images"), e.dir} {
		if within(reserved, r.LimaHome) || within(r.LimaHome, reserved) {
			return r, fmt.Errorf("Lima state must be separate from VM storage, image cache and preparation state")
		}
	}
	if within(e.dir, r.StorageRoot) {
		return r, fmt.Errorf("VM storage cannot be inside preparation state")
	}
	if _, err = os.Lstat(filepath.Join(e.options.Home, "host.json")); err == nil {
		return r, fmt.Errorf("host.json already exists; preserve and explicitly configure its original VM service instead of replacing it")
	} else if !os.IsNotExist(err) {
		return r, err
	}
	for _, path := range []string{filepath.Join(r.StorageRoot, "compute"), r.LimaHome, filepath.Join(e.options.Home, "host")} {
		if err = requireEmptyDirectory(path); err != nil {
			return r, err
		}
	}
	if err = checkOwnedOrEmpty(filepath.Join(r.StorageRoot, "images"), e.owner+":images"); err != nil {
		return r, err
	}
	if err = checkOwnedOrEmpty(filepath.Join(e.options.Home, "tools"), e.owner+":tools"); err != nil {
		return r, err
	}
	return r, nil
}

func absoluteDirectory(path string) (string, error) {
	if !filepath.IsAbs(path) || strings.ContainsRune(path, 0) {
		return path, fmt.Errorf("storage paths must be absolute")
	}
	path = filepath.Clean(path)
	parent, err := existingParent(path)
	if err != nil {
		return path, err
	}
	real, err := filepath.EvalSymlinks(parent)
	if err != nil {
		return path, err
	}
	rel, err := filepath.Rel(parent, path)
	if err != nil {
		return path, err
	}
	return filepath.Join(real, rel), nil
}

func existingParent(path string) (string, error) {
	for {
		info, err := os.Stat(path)
		if err == nil {
			if !info.IsDir() {
				return "", fmt.Errorf("storage path is not a directory: %s", path)
			}
			return path, nil
		}
		if !os.IsNotExist(err) {
			return "", err
		}
		next := filepath.Dir(path)
		if next == path {
			return "", err
		}
		path = next
	}
}

func within(root, path string) bool {
	rel, err := filepath.Rel(root, path)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

func requireEmptyDirectory(path string) error {
	info, err := os.Lstat(path)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("runtime path must be a real directory: %s", path)
	}
	entries, err := os.ReadDir(path)
	if err != nil {
		return err
	}
	if len(entries) != 0 {
		return fmt.Errorf("existing non-empty runtime directory requires its original configuration: %s", path)
	}
	return nil
}

func checkOwnedOrEmpty(path, owner string) error {
	if err := requireEmptyDirectory(path); err == nil {
		return nil
	}
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("artifact directory must be a real directory: %s", path)
	}
	return owneddir.Check(path, owner)
}

func localServiceSocket(r Request) (string, error) {
	if r.Socket != "" && r.HostConfig != "" {
		return "", fmt.Errorf("choose a local socket or a host configuration file")
	}
	socket := r.Socket
	if r.HostConfig != "" {
		if !filepath.IsAbs(r.HostConfig) {
			return "", fmt.Errorf("host configuration path must be absolute")
		}
		c, err := compute.LoadConfig(r.HostConfig)
		if err != nil {
			return "", err
		}
		if c.Firecracker == nil {
			return "", fmt.Errorf("Linux preparation requires a Firecracker system service")
		}
		socket = c.Socket
	}
	if !filepath.IsAbs(socket) || len(socket) > 100 || strings.ContainsRune(socket, 0) {
		return "", fmt.Errorf("provide an absolute local Unix socket path of at most 100 bytes")
	}
	return filepath.Clean(socket), nil
}

func macPrerequisites(ctx context.Context, arch string) error {
	if arch != "arm64" && arch != "amd64" {
		return fmt.Errorf("native arm64 or amd64 architecture is required")
	}
	for _, name := range []string{"ssh", "scp", "ssh-keygen"} {
		if _, err := exec.LookPath(name); err != nil {
			return fmt.Errorf("system tool %s is required", name)
		}
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	b, err := providerutil.Command(ctx, "/usr/bin/sw_vers", "-productVersion")
	if err != nil {
		return fmt.Errorf("check macOS version: %w", err)
	}
	major, _ := strconv.Atoi(strings.Split(strings.TrimSpace(string(b)), ".")[0])
	if major < 13 {
		return fmt.Errorf("Lima VZ requires macOS 13 or later")
	}
	b, err = providerutil.Command(ctx, "/usr/sbin/sysctl", "-n", "kern.hv_support")
	if err != nil || strings.TrimSpace(string(b)) != "1" {
		return fmt.Errorf("native hardware virtualization is unavailable")
	}
	return nil
}

func (e *Engine) privateLima() string {
	a := e.catalog.Lima[e.arch]
	pin := a.SHA256
	if len(pin) > 12 {
		pin = pin[:12]
	}
	if pin == "" {
		pin = "unsupported"
	}
	return filepath.Join(e.options.Home, "tools", "lima", compute.SupportedLimaVersion, e.arch+"-"+pin)
}
func imageCache(root string, a artifact) string {
	return filepath.Join(root, "images", "axv-image-"+a.SHA256+".img")
}

func (e *Engine) matchingLima(ctx context.Context) string {
	root := e.privateLima()
	if err := verifyInstallation(ctx, root, e.catalog.Lima[e.arch].SHA256); err != nil {
		return ""
	}
	binary := filepath.Join(root, "bin", "limactl")
	if validateLima(ctx, binary, e.arch) != nil {
		return ""
	}
	return binary
}

func (e *Engine) lightweightLima() string {
	private := filepath.Join(e.privateLima(), "bin", "limactl")
	if info, err := os.Lstat(private); err == nil && info.Mode().IsRegular() {
		return private
	}
	return ""
}

func validateLima(ctx context.Context, binary, arch string) error {
	info, err := os.Stat(binary)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Mode()&0111 == 0 {
		return fmt.Errorf("Lima executable is not an executable regular file")
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	b, err := providerutil.Command(ctx, binary, "--version")
	if err != nil {
		return err
	}
	fields := strings.Fields(string(b))
	if len(fields) == 0 || strings.TrimPrefix(fields[len(fields)-1], "v") != compute.SupportedLimaVersion {
		return fmt.Errorf("Lima must report validated version %s", compute.SupportedLimaVersion)
	}
	name := "x86_64"
	if arch == "arm64" {
		name = "aarch64"
	}
	root := filepath.Dir(filepath.Dir(binary))
	guest := filepath.Join(root, "share", "lima", "lima-guestagent.Linux-"+name)
	for _, path := range []string{guest, guest + ".gz"} {
		if info, err := os.Stat(path); err == nil && info.Mode().IsRegular() {
			return nil
		}
	}
	return fmt.Errorf("Lima installation is missing its native Linux guest agent")
}

func probeLocalService(ctx context.Context, socket string, requireFirecracker bool) (Binding, error) {
	var response struct {
		Binding
		Providers []compute.Capability `json:"providers"`
	}
	transport := &http.Transport{Proxy: nil, DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", socket)
	}}
	client := &http.Client{Transport: transport, Timeout: 15 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	defer client.CloseIdleConnections()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://host/v1/info", nil)
	if err != nil {
		return Binding{}, err
	}
	res, err := client.Do(req)
	if err != nil {
		return Binding{}, fmt.Errorf("the local VM service could not be reached: %w", err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return Binding{}, fmt.Errorf("local VM service returned HTTP %d", res.StatusCode)
	}
	if err = json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&response); err != nil {
		return Binding{}, err
	}
	if response.HostID == "" || response.ProtocolVersion != compute.ProtocolVersion || response.ConfigFingerprint == "" {
		return Binding{}, fmt.Errorf("local VM service has an incompatible identity or protocol")
	}
	if requireFirecracker {
		available := false
		for _, p := range response.Providers {
			if p.Provider == "firecracker" && p.Available {
				available = true
			}
		}
		if !available {
			return Binding{}, fmt.Errorf("the local system service has no available Firecracker provider")
		}
	}
	return response.Binding, nil
}

func stepsFor(spec specification) []Step {
	steps := []Step{}
	add := func(id, label string) { steps = append(steps, Step{ID: id, Label: label, Status: "pending"}) }
	if !spec.Existing {
		add("check", "Check the reviewed configuration")
		if spec.Plan.Provider == "lima" && !spec.Imported {
			add("lima", "Prepare Lima")
			add("image", "Prepare the selected VM image")
		} else {
			add("connect", "Verify the local system service")
		}
		add("commit", "Save configuration")
	}
	add("activate", "Connect the local VM service")
	return steps
}
