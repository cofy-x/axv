package compute

import (
	"testing"

	guestimage "github.com/cofy-x/axv/apps/server/internal/guest/image"
	"github.com/cofy-x/axv/apps/server/internal/guest/protocol"
)

func TestCreationDefaultsKeepResourcesIndependentOfImageAndCapacity(t *testing.T) {
	images := []ImageInfo{
		{ID: "wrong-arch", Provider: "lima", Arch: "amd64", Status: "configured"},
		{ID: "unavailable-provider", Provider: "firecracker", Arch: "arm64", Status: "ready"},
		{ID: "retired", Provider: "lima", Arch: "arm64", Status: "deleting"},
		{ID: "large-image", Provider: "lima", Arch: "arm64", Status: "ready", MinRootGiB: 20},
	}
	got := DefaultCreationSpec(images, []Capability{{Provider: "lima", Available: true}}, "arm64")
	if got.Spec.Name != "my-vm" || got.Spec.ImageID != "large-image" || got.Spec.Provider != "lima" || got.Spec.Resources != (Resources{CPUs: 2, MemoryMiB: 1024, DiskGiB: 8}) || got.Spec.ProjectGiB != 4 || !got.Spec.RetainVolume || got.Spec.Kind != "development" || !got.Start || got.TaskTTLSeconds != 3600 {
		t.Fatalf("defaults drifted or adopted an image's resource requirement: %+v", got)
	}
	empty := DefaultCreationSpec(images, nil, "arm64")
	if empty.Spec.ImageID != "" || empty.Spec.Provider != "" || empty.Spec.Resources != got.Spec.Resources {
		t.Fatalf("defaults selected an unavailable provider: %+v", empty)
	}
}

func TestCreationDefaultsChooseNewestReadyCompatibleGuest(t *testing.T) {
	contract := &guestimage.Contract{ImageVersion: guestimage.Version, ProtocolVersion: protocol.Version}
	images := []ImageInfo{
		{ID: "custom", Provider: "lima", Arch: "arm64", Status: "ready"},
		{ID: "ready-ten", Provider: "lima", Arch: "arm64", Status: "ready", GuestVersion: "0.1.0-guest.10", Guest: contract},
		{ID: "queued-eleven", Provider: "lima", Arch: "arm64", Status: "queued", GuestVersion: "0.1.0-guest.11", Guest: contract},
		{ID: "ready-three", Provider: "lima", Arch: "arm64", Status: "configured", GuestVersion: "0.1.0-guest.3", Guest: contract},
		{ID: "incompatible", Provider: "lima", Arch: "arm64", Status: "ready", GuestVersion: "0.1.0-guest.12", Guest: &guestimage.Contract{ImageVersion: guestimage.Version, ProtocolVersion: protocol.Version + 1}},
	}
	if got := DefaultCreationSpec(images, []Capability{{Provider: "lima", Available: true}}, "arm64"); got.Spec.ImageID != "ready-ten" {
		t.Fatalf("default image = %s", got.Spec.ImageID)
	}
}
