package control

import (
	"context"

	"github.com/cofy-x/axv/apps/server/internal/compute"
	controlstore "github.com/cofy-x/axv/apps/server/internal/compute/control/internal/store"
	guestimage "github.com/cofy-x/axv/apps/server/internal/guest/image"
	"github.com/cofy-x/axv/apps/server/internal/guest/protocol"
)

func (s *Service) ProjectBackups(ctx context.Context) ([]compute.Volume, error) {
	volumes, err := s.store.Volumes(ctx)
	result := []compute.Volume{}
	for _, v := range volumes {
		if v.IsProjectBackup() {
			result = append(result, v)
		}
	}
	return result, err
}

func (s *Service) canCopyProvider(provider string) bool {
	_, ok := s.drivers[provider].(compute.VolumeCopier)
	return ok
}

func (s *Service) BackupProject(ctx context.Context, id string, req compute.BackupProjectRequest) (compute.VolumeResult, error) {
	return s.store.BackupProject(ctx, id, s.config.Capacity, req, s.canCopyProvider)
}

func (s *Service) RestoreProjectVolume(ctx context.Context, id string, req compute.RestoreProjectVolumeRequest) (compute.VolumeResult, error) {
	return s.store.RestoreProjectVolume(ctx, id, s.config.Capacity, req, s.canCopyProvider)
}

// BindRestoredProject is a distinct, explicit publication. It never edits an
// existing project's volume or grants an old execution binding a new target.
func (s *Service) BindRestoredProject(ctx context.Context, backupID string, req compute.BindRestoredProjectRequest) (compute.Project, error) {
	if err := compute.ValidateRequestID(req.RequestID); err != nil {
		return compute.Project{}, err
	}
	if req.Name != "" {
		if err := compute.ValidateResourceName(req.Name); err != nil {
			return compute.Project{}, err
		}
	}
	if req.VolumeID == "" || req.MachineID == "" || req.SourceProjectID == "" || req.VolumeRevision < 1 {
		return compute.Project{}, compute.Problem("invalid_request", "Select the original project and exact restored volume, revision and running VM.")
	}
	hash := controlstore.Fingerprint(struct {
		BackupID string
		Request  compute.BindRestoredProjectRequest
	}{backupID, req})
	if p, found, err := controlstore.RestoredProjectReceipt(ctx, s.store.DB(), req.RequestID, hash); err != nil || found {
		return p, err
	}
	release, err := s.store.AcquireLease(ctx, false, req.VolumeID, req.MachineID)
	if err != nil {
		return compute.Project{}, err
	}
	defer release()
	v, m, err := controlstore.ProjectEnvironment(ctx, s.store.DB(), req.VolumeID, req.MachineID, req.VolumeRevision)
	if err != nil {
		return compute.Project{}, err
	}
	source, err := controlstore.RestoredSource(v, backupID, req.SourceProjectID)
	if err != nil {
		return compute.Project{}, err
	}
	driver, health, err := s.projectGuest(ctx, m)
	if err != nil {
		return compute.Project{}, err
	}
	image, err := s.resolveImage(ctx, m.Spec.ImageID, m.Spec.Provider)
	if err != nil {
		return compute.Project{}, err
	}
	if image.Guest == nil || !guestimage.Has(image.Guest.Capabilities, "project-restore") || !guestimage.Has(health.Capabilities, "project-restore") {
		return compute.Project{}, compute.Problem("unsupported", "Restored project verification requires project-restore in both the selected image and the running guest. Rebuild/import a capable image explicitly.")
	}
	var root protocol.ProjectFileRoot
	scope := protocol.ProjectFileScope{Root: source.Root, RootIdentity: source.RootIdentity, BootID: health.BootID, InstanceID: health.InstanceID}
	if err := projectJSON(ctx, m, driver, "restore-check", scope, &root); err != nil {
		return compute.Project{}, err
	}
	if root.Root != source.Root || root.RootIdentity != source.RootIdentity {
		return compute.Project{}, compute.Problem("project_changed", "The restored project root differs from its backup identity.")
	}
	return s.store.CompleteRestoredProject(ctx, backupID, req, hash, root.RootIdentity)
}
