package control

import (
	"context"
	"crypto/sha256"
	"fmt"
	"path"
	"strings"
	"unicode/utf8"

	"github.com/cofy-x/axv/apps/server/internal/compute"
	controlstore "github.com/cofy-x/axv/apps/server/internal/compute/control/internal/store"
	"github.com/cofy-x/axv/apps/server/internal/guest/protocol"
)

func validateProjectRequest(req compute.RegisterProjectRequest) error {
	for _, value := range []string{req.RequestID, req.VolumeID, req.MachineID, req.Root, req.Name} {
		if !utf8.ValidString(value) {
			return compute.Problem("invalid_request", "Project registration requires valid UTF-8 without replacing submitted characters.")
		}
	}
	if err := compute.ValidateRequestID(req.RequestID); err != nil {
		return err
	}
	if err := compute.ValidateProjectRoot(req.Root); err != nil {
		return err
	}
	if req.Name != "" {
		if err := compute.ValidateResourceName(req.Name); err != nil {
			return err
		}
	}
	if req.VolumeID == "" || req.MachineID == "" || req.VolumeRevision < 1 {
		return compute.Problem("invalid_request", "The original volume ID, volume revision and attached machine ID are required.")
	}
	return nil
}

func (s *Service) Projects(ctx context.Context) ([]compute.Project, error) {
	return s.store.Projects(ctx)
}

func (s *Service) Project(ctx context.Context, id string) (compute.Project, error) {
	return s.store.Project(ctx, id)
}

func (s *Service) requireProjectHost(hostID string) error {
	if strings.TrimSpace(hostID) == "" || hostID != s.store.HostID {
		return compute.Problem("binding_changed", "The original AXV host identity is required for VM project access.")
	}
	return nil
}

func (s *Service) DeleteProject(ctx context.Context, id, hostID, requestID string, revision int64) (compute.Project, error) {
	if err := s.requireProjectHost(hostID); err != nil {
		return compute.Project{}, err
	}
	p, err := s.store.Project(ctx, id)
	if err != nil {
		return compute.Project{}, err
	}
	release, err := s.store.AcquireLease(ctx, true, p.VolumeID)
	if err != nil {
		return compute.Project{}, err
	}
	defer release()
	return s.store.DeleteProject(ctx, id, requestID, revision)
}

func (s *Service) InitializeProject(ctx context.Context, projectID string, req compute.InitializeProjectRequest) (compute.ProjectTaskResult, error) {
	spec, err := compute.ProjectInitializeSpec(req)
	if err != nil {
		return compute.ProjectTaskResult{}, err
	}
	return s.submitProjectTask(ctx, projectID, compute.SubmitProjectTaskRequest{RequestID: req.RequestID, Binding: req.Binding, Spec: spec}, true)
}

// FinishProjectInitialization is an explicit registration of the task's new
// directory. It never refreshes the original task's execution environment.
func (s *Service) FinishProjectInitialization(ctx context.Context, projectID, requestID string, binding compute.ProjectBinding) (compute.Project, error) {
	result, err := s.ProjectTaskByRequest(ctx, projectID, requestID, binding.HostID)
	if err != nil {
		return compute.Project{}, err
	}
	if binding != result.Attempt.Binding {
		return compute.Project{}, compute.Problem("binding_changed", "Finish must retain the initialization attempt's original environment.")
	}
	intent := result.Task.Spec.Initialization
	if intent == nil || compute.ValidateInitializationTaskSpec(result.Task.Spec) != nil {
		return compute.Project{}, compute.Problem("invalid_request", "This receipt is not an AXV project initialization task.")
	}
	if result.Attempt.Status != "succeeded" || !result.Attempt.GuestFinal {
		return compute.Project{}, compute.Problem("task_conflict", "The original project initialization must succeed before its directory can be opened as a project.")
	}
	created := result.Attempt.CreatedRoot
	if created == nil || created.Root != path.Join(result.Attempt.Root, intent.Directory) || created.RootIdentity == "" {
		return compute.Project{}, compute.Problem("guest_identity_mismatch", "The initialization has no verified receipt for its created directory.")
	}
	hash := sha256.Sum256([]byte(result.Attempt.ID))
	req := compute.RegisterProjectRequest{RequestID: fmt.Sprintf("initialize-finish-%x", hash), VolumeID: binding.VolumeID, VolumeRevision: binding.VolumeRevision, MachineID: binding.MachineID, Root: created.Root, Name: intent.Name}
	// A committed finalization remains recoverable even after the VM is gone.
	if p, exists, err := controlstore.ProjectRequest(ctx, s.store.DB(), req); exists || err != nil {
		return p, err
	}
	release, err := s.store.AcquireLease(ctx, false, binding.VolumeID, binding.MachineID)
	if err != nil {
		return compute.Project{}, err
	}
	defer release()
	parent, machine, driver, err := s.taskEnvironment(ctx, projectID, binding)
	if err != nil {
		return compute.Project{}, err
	}
	if parent.Root != result.Attempt.Root || parent.RootIdentity != result.Attempt.RootIdentity {
		return compute.Project{}, compute.Problem("project_changed", "The initialization parent no longer matches its original receipt.")
	}
	var root protocol.ProjectFileRoot
	if err = projectJSON(ctx, machine, driver, "inspect", protocol.ProjectFileScope{Root: parent.Root, RootIdentity: parent.RootIdentity, BootID: binding.BootID, InstanceID: binding.InstanceID}, &root); err != nil {
		return compute.Project{}, err
	}
	if root.Root != parent.Root || root.RootIdentity != parent.RootIdentity {
		return compute.Project{}, compute.Problem("project_changed", "The initialization's parent directory changed; no replacement was adopted.")
	}
	if err = projectJSON(ctx, machine, driver, "inspect", protocol.ProjectFileScope{Root: req.Root, RootIdentity: created.RootIdentity, BootID: binding.BootID, InstanceID: binding.InstanceID}, &root); err != nil {
		return compute.Project{}, err
	}
	if root.Root != req.Root || root.RootIdentity != created.RootIdentity {
		return compute.Project{}, compute.Problem("guest_identity_mismatch", "The guest could not verify the initialized directory.")
	}
	return s.store.RegisterProject(ctx, req, root.RootIdentity)
}

// ProjectPreviewAccess validates the original environment on every request.
// Preview streams do not hold lifecycle leases: stopping a VM must remain
// possible while a development service has an open WebSocket.
func (s *Service) ProjectPreviewAccess(ctx context.Context, b compute.ProjectBinding) (GuestAccess, protocol.ProjectFileScope, error) {
	current, err := s.ProjectBinding(ctx, b.ProjectID, b.HostID)
	if err != nil {
		return GuestAccess{}, protocol.ProjectFileScope{}, err
	}
	if current.Binding != b {
		return GuestAccess{}, protocol.ProjectFileScope{}, compute.Problem("binding_changed", "The preview environment changed. Register a new preview explicitly.")
	}
	access, err := s.BoundGuestAccess(ctx, b.MachineID, "project-previews", b.HostID, true)
	return access, protocol.ProjectFileScope{Root: current.Project.Root, RootIdentity: current.Project.RootIdentity, BootID: b.BootID, InstanceID: b.InstanceID}, err
}
