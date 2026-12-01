package prepare

import (
	"context"
	"errors"

	"github.com/cofy-x/axv/apps/server/internal/compute/artifacts"
	guestimage "github.com/cofy-x/axv/apps/server/internal/guest/image"
)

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
	plan.Downloads = append(plan.Downloads, Download{ID: release.Artifact.ID, Name: release.Artifact.Name, URL: release.Artifact.URL, SHA256: release.Artifact.SHA256, Bytes: release.Artifact.Bytes})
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
