package prepare

import (
	"context"
	"errors"

	"github.com/cofy-x/axv/apps/server/internal/compute"
	"github.com/cofy-x/axv/apps/server/internal/compute/artifacts"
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

func (e *Engine) GuestVersions(ctx context.Context) ([]GuestRelease, error) {
	versions := []GuestRelease{}
	if e.platform != "darwin" {
		return versions, nil
	}
	releases, offline, err := e.officialGuestReleases(ctx, "")
	if offline {
		err = artifacts.ErrGuestCatalogUnavailable
	}
	if err != nil {
		return nil, problem(KindUnavailable, "guest_catalog_unavailable", "%s", err.Error())
	}
	for _, release := range releases {
		versions = append(versions, GuestRelease{Version: release.Version, SHA256: release.Artifact.SHA256})
	}
	return versions, nil
}

func (e *Engine) planOfficialGuest(ctx context.Context, plan *Plan, spec *specification) {
	version := plan.Request.GuestVersion
	if _, ok := guestimage.ParseReleaseVersion(version); !ok && version != "" && version != "latest" {
		plan.Checks = append(plan.Checks, blocked("guest_version", "Guest version", "Select latest or a Guest version such as 0.1.0-guest.3."))
		return
	}
	if version == "" {
		version = "latest"
	}
	releases, offline, err := e.officialGuestReleases(ctx, version)
	if err != nil {
		plan.Checks = append(plan.Checks, blocked("release_invalid", "Official AXV image", err.Error()))
		return
	}
	release, err := artifacts.SelectGuestRelease(releases, version)
	if err != nil {
		plan.Checks = append(plan.Checks, blocked("release_pending", "Official AXV image", err.Error()))
		return
	}
	if release.Artifact.OriginURL == "" {
		release.Artifact, err = artifacts.MirrorArtifact(release.Artifact, e.mirrors)
		if err != nil {
			plan.Checks = append(plan.Checks, blocked("release_invalid", "Official AXV image", err.Error()))
			return
		}
	}
	plan.GuestVersion = release.Version
	spec.ImageBundle, spec.ImageArtifact, spec.ImageShared = release.Bundle, release.Artifact, true
	detail := "Release " + release.Version + " for " + e.arch + ". The version and SHA-256 are fixed in this plan."
	if offline {
		detail = "GitHub release discovery is unavailable. This plan uses the bundled release " + release.Version + " for " + e.arch + "."
	}
	plan.Checks = append(plan.Checks, ready("official_image", "Official AXV image", detail))
}

// The bundled release is a known-good offline baseline. Fresh discovery owns
// selection while GitHub is reachable, including reports of invalid metadata.
func (e *Engine) officialGuestReleases(ctx context.Context, version string) ([]artifacts.Release, bool, error) {
	var feedErr error
	if e.publishedGuests != nil {
		releases, err := e.publishedGuests(ctx, e.arch, version)
		if err == nil || ctx.Err() != nil || !errors.Is(err, artifacts.ErrGuestCatalogUnavailable) {
			return releases, false, err
		}
		feedErr = err
	}
	release, exists := e.catalog.AXV["lima/"+e.arch]
	if exists {
		if err := release.Validate("lima", e.arch); err != nil {
			return nil, false, err
		}
		return []artifacts.Release{release}, feedErr != nil, nil
	}
	return nil, false, feedErr
}
