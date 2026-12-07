package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"path"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/compute"
)

func ProjectQ(ctx context.Context, q Querier, id string) (compute.Project, error) {
	return DecodeRow[compute.Project](q.QueryRowContext(ctx, "SELECT data FROM projects WHERE id=?", id))
}

func (s *Store) Project(ctx context.Context, id string) (compute.Project, error) {
	return ProjectQ(ctx, s.db, id)
}

func (s *Store) Projects(ctx context.Context) ([]compute.Project, error) {
	return RowsJSON[compute.Project](s.db.QueryContext(ctx, "SELECT data FROM projects ORDER BY id"))
}

func ProtectProjectVolume(ctx context.Context, q Querier, volumeID string) error {
	var exists bool
	if err := q.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM projects WHERE volume_id=?)", volumeID).Scan(&exists); err != nil {
		return err
	}
	if exists {
		return compute.Problem("volume_conflict", "This volume owns a registered VM project and must remain retained. Its project data cannot be deleted by a volume action.")
	}
	return nil
}

func ProjectRequest(ctx context.Context, q Querier, req compute.RegisterProjectRequest) (compute.Project, bool, error) {
	var hash, id string
	err := q.QueryRowContext(ctx, "SELECT fingerprint,project_id FROM project_requests WHERE request_id=?", req.RequestID).Scan(&hash, &id)
	if err == nil {
		if hash != Fingerprint(req) {
			return compute.Project{}, false, compute.Problem("idempotency_conflict", "This project requestId was already used with a different payload.")
		}
		p, err := ProjectQ(ctx, q, id)
		return p, true, err
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return compute.Project{}, false, err
	}
	var exists bool
	if err := q.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM operations WHERE request_id=? UNION ALL SELECT 1 FROM task_requests WHERE request_id=?)", req.RequestID, req.RequestID).Scan(&exists); err != nil {
		return compute.Project{}, false, err
	}
	if exists {
		return compute.Project{}, false, compute.Problem("idempotency_conflict", "This requestId already belongs to a compute operation.")
	}
	return compute.Project{}, false, nil
}

// ProjectEnvironment runs under a file lease or lifecycle transaction. Active
// operations are rejected before guest I/O, including queued stop/restart work.
func ProjectEnvironment(ctx context.Context, q Querier, volumeID, machineID string, revision int64) (compute.Volume, compute.Machine, error) {
	v, err := VolumeQ(ctx, q, volumeID)
	if err != nil {
		return v, compute.Machine{}, err
	}
	if revision < 1 || v.Revision != revision || machineID == "" || v.MachineID != machineID {
		return v, compute.Machine{}, compute.Problem("binding_changed", "The project volume attachment changed. Open an explicit new binding before accessing files.")
	}
	if !v.Retain || v.Status != "ready" || v.PendingAction != "" || v.PendingMachineID != "" || v.PendingSizeGiB != 0 {
		return v, compute.Machine{}, compute.Problem("unavailable", "The project requires a ready retained volume without pending storage changes.")
	}
	m, err := MachineQ(ctx, q, machineID)
	if err != nil {
		return v, m, err
	}
	if m.Spec.VolumeID != v.ID || m.Spec.Provider != v.Provider || m.PendingSpec != nil {
		return v, m, compute.Problem("binding_changed", "The VM no longer has this exact project volume and configuration.")
	}
	if m.Status != "running" || m.Desired != "running" {
		return v, m, compute.Problem("unavailable", "The project's VM is unavailable. Start it explicitly; file operations are never executed on the host.")
	}
	for _, resource := range []string{v.ID, m.ID} {
		var active bool
		if err := q.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM operations WHERE status IN ('queued','running') AND
 (resource_id=? OR EXISTS(SELECT 1 FROM json_each(operations.data,'$.locks') WHERE value=?)))`, resource, resource).Scan(&active); err != nil {
			return v, m, err
		}
		if active {
			return v, m, compute.Problem("operation_conflict", "A lifecycle operation owns the project volume or VM. Wait for its result before accessing files.")
		}
	}
	return v, m, nil
}

func (s *Store) RegisterProject(ctx context.Context, req compute.RegisterProjectRequest, rootIdentity string) (result compute.Project, err error) {
	err = s.Transaction(ctx, func(tx *sql.Tx) error {
		var exists bool
		result, exists, err = ProjectRequest(ctx, tx, req)
		if err != nil || exists {
			return err
		}
		v, _, err := ProjectEnvironment(ctx, tx, req.VolumeID, req.MachineID, req.VolumeRevision)
		if err != nil {
			return err
		}
		p, err := DecodeRow[compute.Project](tx.QueryRowContext(ctx, "SELECT data FROM projects WHERE volume_id=? AND root=?", v.ID, req.Root))
		if err == nil {
			if p.RootIdentity != rootIdentity {
				return compute.Problem("project_changed", "The registered project directory was replaced. The existing project was not rebound.")
			}
		} else if compute.ErrorCode(err) != "not_found" {
			return err
		} else {
			name := req.Name
			if name == "" {
				name = path.Base(req.Root)
				if req.Root == "" {
					name = v.Name
				}
			}
			if err := compute.ValidateResourceName(name); err != nil {
				return err
			}
			p = compute.Project{ID: compute.NewID("project"), HostID: s.HostID, Kind: "vm", Name: name, VolumeID: v.ID, Root: req.Root, RootIdentity: rootIdentity, Revision: 1, CreatedAt: time.Now().UTC()}
			if _, err := tx.ExecContext(ctx, "INSERT INTO projects(id,volume_id,root,data) VALUES(?,?,?,?)", p.ID, p.VolumeID, p.Root, Encode(p)); err != nil {
				return err
			}
		}
		_, err = tx.ExecContext(ctx, "INSERT INTO project_requests(request_id,fingerprint,project_id) VALUES(?,?,?)", req.RequestID, Fingerprint(req), p.ID)
		result = p
		return err
	})
	return
}

func (s *Store) DeleteProject(ctx context.Context, id, requestID string, revision int64) (compute.Project, error) {
	if err := compute.ValidateRequestID(requestID); err != nil {
		return compute.Project{}, err
	}
	if revision < 1 {
		return compute.Project{}, compute.Problem("invalid_request", "A positive project revision is required.")
	}
	var deleted compute.Project
	err := s.Transaction(ctx, func(tx *sql.Tx) error {
		p, err := ProjectQ(ctx, tx, id)
		if err != nil {
			return err
		}
		if p.Revision != revision {
			return compute.Problem("revision_conflict", "The project changed. Refresh before removing it.")
		}
		var activeTask bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(
			SELECT 1 FROM task_attempts a
			JOIN project_tasks t ON t.id=a.task_id
			WHERE t.project_id=? AND a.status NOT IN ('succeeded','failed','cancelled','interrupted')
		)`, p.ID).Scan(&activeTask); err != nil {
			return err
		}
		if activeTask {
			return compute.Problem("task_conflict", "Finish or reconcile active project tasks before removing this project.")
		}
		var activeOp bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(
			SELECT 1 FROM operations WHERE status IN ('queued','running') AND
			(resource_id=? OR EXISTS(SELECT 1 FROM json_each(operations.data,'$.locks') WHERE value=?))
		)`, p.VolumeID, p.VolumeID).Scan(&activeOp); err != nil {
			return err
		}
		if activeOp {
			return compute.Problem("operation_conflict", "A lifecycle operation owns the project volume. Wait for its result before removing this project.")
		}
		for _, stmt := range []string{
			"DELETE FROM task_notification_events WHERE project_id=?",
			"DELETE FROM task_requests WHERE project_id=?",
			"DELETE FROM task_attempts WHERE task_id IN (SELECT id FROM project_tasks WHERE project_id=?)",
			"DELETE FROM project_tasks WHERE project_id=?",
			"DELETE FROM project_requests WHERE project_id=?",
			"DELETE FROM projects WHERE id=?",
		} {
			if _, err := tx.ExecContext(ctx, stmt, p.ID); err != nil {
				return err
			}
		}
		deleted = p
		return nil
	})
	return deleted, err
}

func (s *Store) SetProjectGitHub(ctx context.Context, id string, revision int64, association *compute.ProjectGitHubAssociation) (result compute.ProjectGitHubState, err error) {
	err = s.Transaction(ctx, func(tx *sql.Tx) error {
		p, err := ProjectQ(ctx, tx, id)
		if err != nil {
			return err
		}
		if p.GitHubRevision != revision {
			return compute.Problem("github_association_changed", "The GitHub association was edited elsewhere; no settings were overwritten.")
		}
		p.GitHubRevision++
		p.GitHub = association
		if _, err := tx.ExecContext(ctx, "UPDATE projects SET data=? WHERE id=?", Encode(p), id); err != nil {
			return err
		}
		result = compute.ProjectGitHubState{Revision: p.GitHubRevision, Association: p.GitHub}
		return nil
	})
	return
}

func CopySourceReady(v compute.Volume) bool {
	return v.Status == "ready" && v.PendingSizeGiB == 0 && v.PendingAction == "" && v.PendingMachineID == ""
}

func queueProjectCopy(ctx context.Context, tx *sql.Tx, capacity compute.Capacity, requestID, hash, name string, source compute.Volume, manifest *compute.ProjectVolumeBackup, restoredFrom string) (compute.VolumeResult, error) {
	v := compute.Volume{ID: compute.NewID("vol"), Name: name, Provider: source.Provider, SizeGiB: source.SizeGiB, TransientGiB: source.SizeGiB, Retain: true, Revision: 1, Status: "copying", CreatedAt: time.Now().UTC(), Backup: manifest, RestoredFrom: restoredFrom}
	if err := admit(ctx, tx, capacity, compute.Resources{DiskGiB: v.SizeGiB + v.TransientGiB}, false); err != nil {
		return compute.VolumeResult{}, err
	}
	op := NewOperation(requestID, "", "copy-volume")
	op.VolumeID, op.ResourceKind = v.ID, "volume"
	op.Payload = json.RawMessage(Encode(VolumeChange{Source: &source, Target: v}))
	if err := InsertOperation(ctx, tx, op, hash, v.ID, source.ID, source.MachineID); err != nil {
		return compute.VolumeResult{}, err
	}
	if err := writeVolume(ctx, tx, v); err != nil {
		return compute.VolumeResult{}, err
	}
	return compute.VolumeResult{Volume: v, Operation: op.Operation}, nil
}

func (s *Store) BackupProject(ctx context.Context, id string, capacity compute.Capacity, req compute.BackupProjectRequest, canCopy func(string) bool) (compute.VolumeResult, error) {
	p, err := s.Project(ctx, id)
	if err != nil {
		return compute.VolumeResult{}, err
	}
	if err := compute.ValidateRequestID(req.RequestID); err != nil {
		return compute.VolumeResult{}, err
	}
	if err := compute.ValidateResourceName(req.Name); err != nil {
		return compute.VolumeResult{}, err
	}
	var result compute.VolumeResult
	err = s.ResourceTransaction(ctx, []string{p.VolumeID, req.MachineID}, func(tx *sql.Tx) error {
		hash := Fingerprint(struct {
			ProjectID string
			Request   compute.BackupProjectRequest
		}{id, req})
		op, exists, err := Replay(ctx, tx, req.RequestID, hash)
		if err != nil {
			return err
		}
		if exists {
			result.Operation = op.Operation
			result.Volume, err = VolumeQ(ctx, tx, op.VolumeID)
			return err
		}
		p, err := ProjectQ(ctx, tx, id)
		if err != nil {
			return err
		}
		v, err := VolumeQ(ctx, tx, p.VolumeID)
		if err != nil {
			return err
		}
		if !canCopy(v.Provider) {
			return compute.Problem("unsupported", "This provider does not support offline project backups.")
		}
		if p.Revision != req.ProjectRevision || v.Revision != req.VolumeRevision || req.MachineRevision < 1 {
			return compute.Problem("revision_conflict", "The reviewed project, volume or VM revision changed.")
		}
		if v.IsProjectBackup() || !v.Retain || v.MachineID == "" || v.MachineID != req.MachineID || !CopySourceReady(v) {
			return compute.Problem("volume_conflict", "Back up a ready retained project volume attached to the explicitly selected stopped VM.")
		}
		m, err := stoppedVolumeMachine(ctx, tx, req.MachineID, req.MachineRevision)
		if err != nil {
			return err
		}
		if m.Spec.VolumeID != v.ID || m.Spec.Provider != v.Provider {
			return compute.Problem("binding_changed", "The VM no longer owns the reviewed project volume.")
		}
		var active bool
		if err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM task_attempts WHERE status NOT IN ('succeeded','failed','cancelled','interrupted') AND json_extract(data,'$.binding.volumeId')=?)`, v.ID).Scan(&active); err != nil {
			return err
		}
		if active {
			return compute.Problem("task_conflict", "Finish or reconcile all active and unknown project tasks before backing up this volume.")
		}
		projects, err := RowsJSON[compute.Project](tx.QueryContext(ctx, "SELECT data FROM projects WHERE volume_id=? ORDER BY id", v.ID))
		if err != nil {
			return err
		}
		manifest := &compute.ProjectVolumeBackup{HostID: s.HostID, SourceVolumeID: v.ID, SourceVolumeRevision: v.Revision, SourceMachineID: m.ID, SourceMachineRevision: m.Revision, Projects: projects, CreatedAt: time.Now().UTC()}
		result, err = queueProjectCopy(ctx, tx, capacity, req.RequestID, hash, req.Name, v, manifest, "")
		return err
	})
	return result, err
}

func (s *Store) RestoreProjectVolume(ctx context.Context, id string, capacity compute.Capacity, req compute.RestoreProjectVolumeRequest, canCopy func(string) bool) (compute.VolumeResult, error) {
	if err := compute.ValidateRequestID(req.RequestID); err != nil {
		return compute.VolumeResult{}, err
	}
	if err := compute.ValidateResourceName(req.Name); err != nil {
		return compute.VolumeResult{}, err
	}
	var result compute.VolumeResult
	err := s.ResourceTransaction(ctx, []string{id}, func(tx *sql.Tx) error {
		hash := Fingerprint(struct {
			BackupID string
			Request  compute.RestoreProjectVolumeRequest
		}{id, req})
		op, exists, err := Replay(ctx, tx, req.RequestID, hash)
		if err != nil {
			return err
		}
		if exists {
			result.Operation = op.Operation
			result.Volume, err = VolumeQ(ctx, tx, op.VolumeID)
			return err
		}
		v, err := VolumeQ(ctx, tx, id)
		if err != nil {
			return err
		}
		if req.Revision < 1 || v.Revision != req.Revision {
			return compute.Problem("revision_conflict", "The selected backup revision changed.")
		}
		if !v.IsProjectBackup() || !CopySourceReady(v) || v.MachineID != "" || v.Backup.HostID != s.HostID {
			return compute.Problem("volume_conflict", "Select a completed detached backup from this host.")
		}
		if !canCopy(v.Provider) {
			return compute.Problem("unsupported", "The backup provider is unavailable.")
		}
		result, err = queueProjectCopy(ctx, tx, capacity, req.RequestID, hash, req.Name, v, v.Backup, v.ID)
		return err
	})
	return result, err
}

func RestoredProjectReceipt(ctx context.Context, q Querier, requestID, hash string) (compute.Project, bool, error) {
	var saved, id string
	err := q.QueryRowContext(ctx, "SELECT fingerprint,project_id FROM project_requests WHERE request_id=?", requestID).Scan(&saved, &id)
	if errors.Is(err, sql.ErrNoRows) {
		var reused bool
		if err := q.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM operations WHERE request_id=? UNION ALL SELECT 1 FROM task_requests WHERE request_id=?)", requestID, requestID).Scan(&reused); err != nil {
			return compute.Project{}, false, err
		}
		if reused {
			return compute.Project{}, false, compute.Problem("idempotency_conflict", "This request ID belongs to another compute operation.")
		}
		return compute.Project{}, false, nil
	}
	if err != nil {
		return compute.Project{}, false, err
	}
	if saved != hash {
		return compute.Project{}, false, compute.Problem("idempotency_conflict", "This request ID belongs to a different project request.")
	}
	p, err := ProjectQ(ctx, q, id)
	return p, true, err
}

func RestoredSource(v compute.Volume, backupID, sourceID string) (compute.Project, error) {
	if v.RestoredFrom != backupID || v.Backup == nil {
		return compute.Project{}, compute.Problem("binding_changed", "The selected volume was not restored from this backup.")
	}
	for _, p := range v.Backup.Projects {
		if p.ID == sourceID {
			return p, nil
		}
	}
	return compute.Project{}, compute.Problem("not_found", "This backup does not contain the selected original project.")
}

func (s *Store) CompleteRestoredProject(ctx context.Context, backupID string, req compute.BindRestoredProjectRequest, hash, rootIdentity string) (compute.Project, error) {
	var result compute.Project
	err := s.Transaction(ctx, func(tx *sql.Tx) error {
		p, found, err := RestoredProjectReceipt(ctx, tx, req.RequestID, hash)
		if err != nil || found {
			result = p
			return err
		}
		var reused bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM operations WHERE request_id=? UNION ALL SELECT 1 FROM task_requests WHERE request_id=?)", req.RequestID, req.RequestID).Scan(&reused); err != nil {
			return err
		}
		if reused {
			return compute.Problem("idempotency_conflict", "This request ID belongs to another compute operation.")
		}
		current, _, err := ProjectEnvironment(ctx, tx, req.VolumeID, req.MachineID, req.VolumeRevision)
		if err != nil {
			return err
		}
		source, err := RestoredSource(current, backupID, req.SourceProjectID)
		if err != nil {
			return err
		}
		p, err = DecodeRow[compute.Project](tx.QueryRowContext(ctx, "SELECT data FROM projects WHERE volume_id=? AND root=?", current.ID, source.Root))
		if compute.ErrorCode(err) == "not_found" {
			name := req.Name
			if name == "" {
				name = source.Name
			}
			if err := compute.ValidateResourceName(name); err != nil {
				return err
			}
			p = compute.Project{ID: compute.NewID("project"), HostID: s.HostID, Kind: "vm", Name: name, VolumeID: current.ID, Root: source.Root, RootIdentity: rootIdentity, Revision: 1, CreatedAt: time.Now().UTC()}
			_, err = tx.ExecContext(ctx, "INSERT INTO projects(id,volume_id,root,data) VALUES(?,?,?,?)", p.ID, p.VolumeID, p.Root, Encode(p))
		} else if err == nil && p.RootIdentity != rootIdentity {
			return compute.Problem("project_changed", "The restored root was replaced after registration.")
		}
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "INSERT INTO project_requests(request_id,fingerprint,project_id) VALUES(?,?,?)", req.RequestID, hash, p.ID)
		result = p
		return err
	})
	return result, err
}
