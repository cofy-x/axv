package prepare

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"

	"github.com/cofy-x/axv/apps/server/internal/compute"
	"github.com/cofy-x/axv/apps/server/internal/profile"
)

func (e *Engine) planExistingConfig(p *Plan, spec *specification, check Check, request Request, current profile.Profile) {
	spec.Existing = true
	if !sameExistingRequest(check.Defaults, request) {
		p.Checks = append(p.Checks, blocked("existing_configuration", "Existing configuration", "VM hosting is already configured. Preparation preserves its storage and capacity; changing them requires an explicit maintenance operation."))
	}
	spec.ComputeJSON, _ = json.Marshal(current.Compute)
	p.Provider = "firecracker"
	if current.Compute.Mode == "managed" {
		h, loadErr := compute.LoadConfig(current.Compute.HostConfig)
		if loadErr != nil {
			p.Checks = append(p.Checks, blocked("host_configuration", "VM service configuration", loadErr.Error()))
		} else {
			spec.HostJSON, _ = json.Marshal(h)
			if h.Lima != nil {
				p.Provider = "lima"
			}
		}
		p.HostConfigPath = current.Compute.HostConfig
	}
	p.Actions = append(p.Actions, "Preserve the existing VM configuration and storage.", "Verify and connect the local VM service.")
}

func (e *Engine) planImportedDarwin(ctx context.Context, p *Plan, spec *specification) {
	r := p.Request
	spec.Imported = true
	p.Provider = "lima"
	filtered := p.Checks[:0]
	for _, condition := range p.Checks {
		if condition.ID != "guest" {
			filtered = append(filtered, condition)
		}
	}
	p.Checks = filtered
	if r.HostConfig != "" && r.Socket != "" {
		p.Checks = append(p.Checks, blocked("local_service", "Local VM service", "Choose --socket or --host-config."))
	} else if r.HostConfig != "" {
		if !filepath.IsAbs(r.HostConfig) {
			p.Checks = append(p.Checks, blocked("local_service", "Local VM configuration", "The host configuration path must be absolute."))
		} else if host, loadErr := compute.LoadConfig(r.HostConfig); loadErr != nil {
			p.Checks = append(p.Checks, blocked("local_service", "Local VM configuration", loadErr.Error()))
		} else if host.Lima == nil || host.Firecracker != nil {
			p.Checks = append(p.Checks, blocked("local_service", "Local VM configuration", "Managed macOS hosting requires a Lima configuration."))
		} else {
			if probeErr := validateLima(ctx, host.Lima.Binary, e.arch); probeErr != nil {
				p.Checks = append(p.Checks, blocked("lima", "Lima installation", probeErr.Error()))
			}
			spec.HostJSON, _ = json.Marshal(host)
			spec.ComputeJSON, _ = json.Marshal(profile.Compute{Mode: "managed", HostConfig: r.HostConfig})
			p.HostConfigPath = r.HostConfig
		}
	} else if !filepath.IsAbs(r.Socket) || len(r.Socket) > 100 {
		p.Checks = append(p.Checks, blocked("local_service", "Local VM service", "The Unix socket must be absolute and at most 100 bytes."))
	} else {
		binding, probeErr := probeLocalService(ctx, r.Socket, false)
		if probeErr != nil {
			p.Checks = append(p.Checks, blocked("local_service", "Local VM service", probeErr.Error()))
		} else {
			spec.ExpectedHostID = binding.HostID
		}
		spec.ComputeJSON, _ = json.Marshal(profile.Compute{Mode: "external", Socket: r.Socket})
	}
	p.Actions = append(p.Actions, "Preserve the selected local VM service configuration and all existing VM storage.", "Save this profile's reference to that configuration and verify the local service.")
}

func (e *Engine) planLinuxHost(ctx context.Context, p *Plan, spec *specification) {
	p.Provider = "firecracker"
	var err error
	p.Request.Socket, err = localServiceSocket(p.Request)
	if err != nil {
		p.Checks = append(p.Checks, blocked("local_service", "Local Firecracker service", err.Error()))
	} else {
		binding, probeErr := probeLocalService(ctx, p.Request.Socket, true)
		if probeErr != nil {
			diagnostic := localServiceFailure(p.Request.Socket, probeErr)
			label := "Firecracker service unavailable"
			switch diagnostic.Status {
			case localServiceMissing:
				label = "Firecracker service not found"
			case localServicePermission:
				label = "Socket access denied"
			}
			check := blocked("local_service", label, diagnostic.Detail)
			check.Code = diagnostic.Status
			p.Checks = append(p.Checks, check)
		} else {
			spec.ExpectedHostID = binding.HostID
			p.Checks = append(p.Checks, ready("local_service", "Local Firecracker service", "The service on this computer has a compatible identity, protocol and available Firecracker provider."))
		}
	}
	p.Actions = append(p.Actions, "Verify the existing Firecracker system service on this computer.", "Save its local Unix socket in this AXV profile.", "Connect the desktop without starting or stopping the system service.")
}

func (e *Engine) planDarwinManaged(ctx context.Context, p *Plan, spec *specification) {
	p.Provider = "lima"
	var err error
	p.Request, err = e.validateStorage(p.Request)
	if err != nil {
		p.Checks = append(p.Checks, blocked("storage", "VM storage", err.Error()))
	}
	if err = validateCapacity(p.Request); err != nil {
		p.Checks = append(p.Checks, blocked("capacity", "VM capacity", err.Error()))
	}
	if err = macPrerequisites(ctx, e.arch); err != nil {
		p.Checks = append(p.Checks, blocked("platform", "macOS virtualization", err.Error()))
	} else {
		p.Checks = append(p.Checks, ready("platform", "macOS virtualization", "Native VZ and system SSH tools are available."))
	}
	lima, ok := e.catalog.Lima[e.arch]
	if !ok {
		p.Checks = append(p.Checks, blocked("architecture", "VM architecture", "This architecture has no validated VM artifacts."))
	} else {
		spec.LimaBinary = e.matchingLima(ctx)
		if _, statErr := os.Lstat(e.privateLima()); statErr == nil {
			if verifyErr := verifyInstallation(ctx, e.privateLima(), lima.SHA256); verifyErr != nil {
				p.Checks = append(p.Checks, blocked("private_lima", "Private Lima installation", verifyErr.Error()))
			}
		}
		if spec.LimaBinary == "" {
			spec.LimaBinary = filepath.Join(e.privateLima(), "bin", "limactl")
			p.Downloads = append(p.Downloads, Download{ID: lima.ID, Name: lima.Name, URL: lima.URL, SHA256: lima.SHA256, Bytes: lima.Bytes})
			p.Actions = append(p.Actions, "Install verified Lima 2.2.1 privately in "+e.privateLima()+".")
		} else {
			p.Actions = append(p.Actions, "Reuse the verified Lima 2.2.1 installation at "+spec.LimaBinary+".")
		}
		e.planLimaImage(ctx, p, spec)
	}
	p.Actions = append(p.Actions, "Verify and copy the selected immutable VM image into "+filepath.Join(p.Request.StorageRoot, "images")+".", "Create VM storage in "+filepath.Join(p.Request.StorageRoot, "compute")+" and Lima state in "+p.Request.LimaHome+".", "Save the reviewed VM capacity and local service configuration.")
	if e.options.Activator != nil {
		p.Actions = append(p.Actions, "Start and verify the local VM service, then connect this desktop.")
	}
}

func (e *Engine) enrichPlanDownloads(ctx context.Context, p *Plan, spec specification) {
	for i := range p.Downloads {
		download := &p.Downloads[i]
		a := spec.LimaArtifact
		if download.SHA256 == spec.ImageArtifact.SHA256 {
			a = spec.ImageArtifact
		}
		download.URL, download.OriginURL = a.URL, a.OriginURL
		if a.OriginURL != "" {
			p.Checks = append(p.Checks, ready("artifact_source_"+a.ID, "Artifact download source", "Explicit mirror: "+a.URL+"; original: "+a.OriginURL+". No automatic fallback; the pinned SHA-256 is unchanged."))
		}
		status, cacheErr := e.cache.Status(ctx, a)
		if cacheErr != nil {
			p.Checks = append(p.Checks, blocked("cache", "Download cache", cacheErr.Error()))
			continue
		}
		download.CacheState, download.CachePath, download.Cached = status.State, status.Path, status.State == "ready"
	}
}
