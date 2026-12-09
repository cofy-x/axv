package control

import (
	"context"
	"encoding/json"

	"github.com/cofy-x/axv/apps/server/internal/compute"
	controlstore "github.com/cofy-x/axv/apps/server/internal/compute/control/internal/store"
)

func (s *Service) performVolume(ctx context.Context, op operationRecord) (compute.Observation, error) {
	v, err := s.store.Volume(ctx, op.VolumeID)
	if err != nil {
		return compute.Observation{}, err
	}
	driver := s.drivers[v.Provider]
	if driver == nil {
		return compute.Observation{}, compute.Problem("unsupported", "The volume provider is unavailable.")
	}
	if op.Action == "delete-volume" {
		return compute.Observation{}, driver.DeleteVolume(ctx, v)
	}
	var change controlstore.VolumeChange
	if err = json.Unmarshal(op.Payload, &change); err != nil {
		return compute.Observation{}, err
	}
	if change.Target.ID != v.ID {
		return compute.Observation{}, compute.Problem("invalid_request", "Volume operation identity mismatch.")
	}
	if err = s.phase(ctx, op, op.Action); err != nil {
		return compute.Observation{}, err
	}
	if op.Action == "copy-volume" {
		copier, ok := driver.(compute.VolumeCopier)
		if !ok || change.Source == nil {
			return compute.Observation{}, compute.Problem("unsupported", "The volume provider cannot copy this source.")
		}
		return compute.Observation{Volume: &change.Target}, copier.CopyVolume(ctx, *change.Source, change.Target)
	}
	d, ok := driver.(compute.VolumeDriver)
	if !ok {
		return compute.Observation{}, compute.Problem("unsupported", "This provider does not support volume management.")
	}
	switch op.Action {
	case "create-volume":
		err = d.EnsureVolume(ctx, change.Target)
	case "resize-volume":
		err = d.ResizeVolume(ctx, v, change.Target.SizeGiB)
	case "attach-volume", "detach-volume":
		m, machineErr := s.store.Machine(ctx, op.MachineID)
		if machineErr != nil {
			return compute.Observation{}, machineErr
		}
		attachment := change.Target
		if op.Action == "detach-volume" {
			attachment = compute.Volume{}
		}
		err = d.AttachVolume(ctx, m, attachment)
	case "rename-volume", "retain-volume":
		// Metadata changes need no provider mutation.
	default:
		err = compute.Problem("invalid_request", "Unknown volume operation.")
	}
	return compute.Observation{Volume: &change.Target}, err
}
