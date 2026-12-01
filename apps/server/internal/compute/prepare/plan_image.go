package prepare

import (
	"context"

	"github.com/cofy-x/axv/apps/server/internal/compute"
	guestimage "github.com/cofy-x/axv/apps/server/internal/guest/image"
)

func (e *Engine) planLimaImage(ctx context.Context, plan *Plan, spec *specification) {
	switch plan.Request.ImageSource {
	case "", "official":
		e.planOfficialGuest(ctx, plan, spec)
	case "ubuntu-base":
		base, exists := e.catalog.Ubuntu[e.arch]
		if !exists {
			plan.Checks = append(plan.Checks, blocked("architecture", "Ubuntu base", "No reviewed Ubuntu artifact exists for this architecture."))
			return
		}
		spec.ImageArtifact, spec.ImageShared = base, true
		spec.ImageBundle = guestimage.Bundle{
			Version: guestimage.Version, ID: "ubuntu-base", Name: base.Name, Provider: "lima", Arch: e.arch,
			Rootfs: guestimage.Artifact{SHA256: base.SHA256},
		}
		plan.Checks = append(plan.Checks, ready("base_image", "Ubuntu base (basic VM)", "Pinned official Ubuntu base: create, start, stop, restart and delete are available without AXV guest enhancements or browser terminals."))
	case "bundle":
		bundle, err := guestimage.LoadBundle(ctx, plan.Request.ImageBundle, "lima", e.arch)
		if err != nil {
			plan.Checks = append(plan.Checks, blocked("image_bundle", "Custom image bundle", err.Error()))
			return
		}
		spec.ImageBundle, spec.ImageSource = bundle, bundle.RootfsPath
		spec.ImageArtifact = artifact{ID: "image", Name: bundle.Name, SHA256: bundle.Rootfs.SHA256, MaxBytes: compute.MaxImageBytes}
		plan.Checks = append(plan.Checks, ready("image_bundle", "Custom image bundle", "Local rootfs checksum verified. Enhanced guest capabilities require a compatible runtime handshake."))
	default:
		plan.Checks = append(plan.Checks, blocked("image_source", "Image source", "Select official, bundle or ubuntu-base."))
	}
	if spec.ImageShared {
		image := spec.ImageArtifact
		plan.Downloads = append(plan.Downloads, Download{ID: image.ID, Name: image.Name, URL: image.URL, SHA256: image.SHA256, Bytes: image.Bytes})
	}
}
