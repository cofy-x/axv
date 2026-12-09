package store

import (
	"context"
	"database/sql"
	"errors"
	"math"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/cofy-x/axv/apps/server/internal/compute"
	"github.com/cofy-x/axv/apps/server/internal/guest/protocol"
	notificationevent "github.com/cofy-x/axv/apps/server/internal/notifications/event"
	"github.com/cofy-x/axv/apps/server/internal/platform/diskspace"
)

const (
	TaskNotificationRetention = 2048
	TaskNotificationBatchSize = 256
)

// ValidateFinalTaskLog verifies a confirmed terminal attempt's log boundary never shifts.
func ValidateFinalTaskLog(a compute.TaskAttempt, e protocol.TaskExecution) error {
	// A host interruption only records the last observed output size. Freeze
	// that boundary after an actual guest terminal receipt confirms its end.
	if a.GuestFinal && (!compute.TaskFinal(e.Status) || e.LogBytes != a.LogBytes || e.LogLimited != a.LogLimited) {
		return compute.Problem("guest_identity_mismatch", "The guest changed a previously confirmed final task log.")
	}
	return nil
}

// ValidateTaskLog checks the offset and contiguity of a guest log chunk against attempt state.
func ValidateTaskLog(a compute.TaskAttempt, e protocol.TaskExecution, chunk protocol.TaskLog) error {
	// Inspection fixes a known durable prefix. Output may grow before the log
	// request arrives while execution is active, but final logs are immutable.
	// Every byte requested from either known prefix must exist.
	expected := min(int64(65536), e.LogBytes-a.CachedBytes)
	finalChanged := compute.TaskFinal(e.Status) && (chunk.LogBytes != e.LogBytes || chunk.LogLimited != e.LogLimited)
	if expected <= 0 || int64(len(chunk.Data)) != expected || chunk.Offset != a.CachedBytes || chunk.NextOffset != chunk.Offset+expected || chunk.LogBytes < e.LogBytes || (e.LogLimited && !chunk.LogLimited) || finalChanged {
		return compute.Problem("guest_identity_mismatch", "The guest returned an incomplete or inconsistent task log prefix.")
	}
	return nil
}

func TaskRecord(ctx context.Context, q Querier, id string) (compute.ProjectTask, error) {
	return DecodeRow[compute.ProjectTask](q.QueryRowContext(ctx, "SELECT data FROM project_tasks WHERE id=?", id))
}

func AttemptRecord(ctx context.Context, q Querier, id string) (compute.TaskAttempt, error) {
	return DecodeRow[compute.TaskAttempt](q.QueryRowContext(ctx, "SELECT data FROM task_attempts WHERE id=?", id))
}

func WriteAttempt(ctx context.Context, tx *sql.Tx, a compute.TaskAttempt) error {
	var previous string
	if err := tx.QueryRowContext(ctx, "SELECT status FROM task_attempts WHERE id=?", a.ID).Scan(&previous); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, "UPDATE task_attempts SET status=?,log_bytes=?,cached_bytes=?,updated_at=?,data=? WHERE id=?", a.Status, a.LogBytes, a.CachedBytes, time.Now().UTC().Format(time.RFC3339Nano), Encode(a), a.ID)
	if err != nil || previous == a.Status {
		return err
	}
	return AppendTaskNotification(ctx, tx, a)
}

func AppendTaskNotification(ctx context.Context, tx *sql.Tx, attempt compute.TaskAttempt) error {
	if attempt.Status != "unknown" && !compute.TaskFinal(attempt.Status) {
		return nil
	}
	task, err := TaskRecord(ctx, tx, attempt.TaskID)
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO task_notification_events(id,observed_at,state,project_id,task_id,attempt_id)
VALUES(?,?,?,?,?,?)`, compute.NewID("task-event"), time.Now().UTC().Format(time.RFC3339Nano), attempt.Status, task.ProjectID, task.ID, attempt.ID); err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `DELETE FROM task_notification_events WHERE sequence NOT IN
(SELECT sequence FROM task_notification_events ORDER BY sequence DESC LIMIT ?)`, TaskNotificationRetention)
	return err
}

func (s *Store) TaskNotificationEvents(ctx context.Context, after uint64) (notificationevent.Batch, error) {
	if after > math.MaxInt64 {
		return notificationevent.Batch{}, compute.Problem("invalid_request", "The task event cursor is outside its supported range.")
	}
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return notificationevent.Batch{}, err
	}
	defer tx.Rollback()
	batch := notificationevent.Batch{SourceID: "compute:" + s.HostID, StoreID: s.HostID, Events: []notificationevent.Event{}}
	var latest uint64
	if err := tx.QueryRowContext(ctx, "SELECT COALESCE(MIN(sequence),0),COALESCE(MAX(sequence),0) FROM task_notification_events").Scan(&batch.First, &latest); err != nil {
		return notificationevent.Batch{}, err
	}
	batch.Gap = batch.First > 0 && after < batch.First-1
	rows, err := tx.QueryContext(ctx, `SELECT sequence,id,observed_at,state,project_id,task_id,attempt_id
FROM task_notification_events WHERE sequence>? ORDER BY sequence LIMIT ?`, after, TaskNotificationBatchSize)
	if err != nil {
		return notificationevent.Batch{}, err
	}
	for rows.Next() {
		var event notificationevent.Event
		var observed string
		if err := rows.Scan(&event.Sequence, &event.ID, &observed, &event.State, &event.Target.ProjectID, &event.Target.TaskID, &event.Target.AttemptID); err != nil {
			rows.Close()
			return notificationevent.Batch{}, err
		}
		if event.ObservedAt, err = time.Parse(time.RFC3339Nano, observed); err != nil {
			rows.Close()
			return notificationevent.Batch{}, err
		}
		event.Target.Kind, event.Target.StoreID, event.Target.HostID, event.Target.EventID = "task", s.HostID, s.HostID, event.ID
		batch.Events = append(batch.Events, event)
		batch.Next = event.Sequence
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return notificationevent.Batch{}, err
	}
	if err := rows.Close(); err != nil {
		return notificationevent.Batch{}, err
	}
	if len(batch.Events) == 0 {
		batch.Next = latest
	}
	return batch, tx.Commit()
}

func (s *Store) TaskResult(ctx context.Context, projectID, id, attemptID string) (compute.ProjectTaskResult, error) {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return compute.ProjectTaskResult{}, err
	}
	defer tx.Rollback()
	t, err := TaskRecord(ctx, tx, id)
	if err != nil {
		return compute.ProjectTaskResult{}, err
	}
	if t.ProjectID != projectID {
		return compute.ProjectTaskResult{}, compute.Problem("not_found", "Project task not found.")
	}
	if attemptID == "" {
		attemptID = t.CurrentAttemptID
	}
	a, err := AttemptRecord(ctx, tx, attemptID)
	if err != nil {
		return compute.ProjectTaskResult{}, err
	}
	if a.TaskID != t.ID {
		return compute.ProjectTaskResult{}, compute.Problem("not_found", "Task attempt not found.")
	}
	attempts, err := RowsJSON[compute.TaskAttempt](tx.QueryContext(ctx, "SELECT data FROM task_attempts WHERE task_id=? ORDER BY json_extract(data,'$.number')", id))
	if err != nil {
		return compute.ProjectTaskResult{}, err
	}
	return compute.ProjectTaskResult{Task: t, Attempt: a, Attempts: attempts}, tx.Commit()
}

func taskReceipt(ctx context.Context, q Querier, projectID, requestID, hash string) (string, string, bool, error) {
	var p, saved, t, a string
	err := q.QueryRowContext(ctx, "SELECT project_id,fingerprint,task_id,attempt_id FROM task_requests WHERE request_id=?", requestID).Scan(&p, &saved, &t, &a)
	if errors.Is(err, sql.ErrNoRows) {
		return "", "", false, nil
	}
	if err != nil {
		return "", "", false, err
	}
	if p != projectID || (hash != "" && saved != hash) {
		return "", "", false, compute.Problem("idempotency_conflict", "This task request ID belongs to a different project or payload.")
	}
	return t, a, true, nil
}

func (s *Store) TaskByRequest(ctx context.Context, projectID, requestID, hash string) (compute.ProjectTaskResult, bool, error) {
	t, a, exists, err := taskReceipt(ctx, s.db, projectID, requestID, hash)
	if err != nil || !exists {
		return compute.ProjectTaskResult{}, exists, err
	}
	result, err := s.TaskResult(ctx, projectID, t, a)
	return result, true, err
}

func (s *Store) ProjectTasks(ctx context.Context, projectID string) ([]compute.ProjectTaskResult, error) {
	if _, err := s.Project(ctx, projectID); err != nil {
		return nil, err
	}
	tasks, err := RowsJSON[compute.ProjectTask](s.db.QueryContext(ctx, "SELECT data FROM project_tasks WHERE project_id=? ORDER BY json_extract(data,'$.createdAt') DESC", projectID))
	if err != nil {
		return nil, err
	}
	result := make([]compute.ProjectTaskResult, 0, len(tasks))
	for _, task := range tasks {
		item, err := s.TaskResult(ctx, projectID, task.ID, "")
		if err != nil {
			return nil, err
		}
		result = append(result, item)
	}
	return result, nil
}

func (s *Store) PendingTaskAttempts(ctx context.Context) ([]compute.TaskAttempt, error) {
	return RowsJSON[compute.TaskAttempt](s.db.QueryContext(ctx, "SELECT data FROM task_attempts WHERE status NOT IN ('succeeded','failed','cancelled','interrupted') OR cached_bytes<log_bytes ORDER BY updated_at LIMIT 32"))
}

func (s *Store) TaskLogChunk(ctx context.Context, projectID, id, attemptID string, offset int64, limit int) (compute.ProjectTaskLog, error) {
	var result compute.ProjectTaskLog
	err := s.Transaction(ctx, func(tx *sql.Tx) error {
		t, err := TaskRecord(ctx, tx, id)
		if err != nil {
			return err
		}
		a, err := AttemptRecord(ctx, tx, attemptID)
		if err != nil {
			return err
		}
		if t.ProjectID != projectID || a.TaskID != id {
			return compute.Problem("not_found", "Task attempt not found.")
		}
		if offset > a.CachedBytes {
			return compute.Problem("invalid_request", "The requested offset is beyond the persisted task log.")
		}
		data := []byte{}
		if err := tx.QueryRowContext(ctx, "SELECT substr(log,?,?) FROM task_attempts WHERE id=?", offset+1, limit, attemptID).Scan(&data); err != nil {
			return err
		}
		if data == nil {
			data = []byte{}
		}
		result = compute.ProjectTaskLog{TaskID: id, AttemptID: attemptID, Status: a.Status, TaskLog: protocol.TaskLog{Offset: offset, Data: data, NextOffset: offset + int64(len(data)), LogBytes: a.LogBytes, LogLimited: a.LogLimited}}
		return nil
	})
	return result, err
}

// AdmitTask reserves bounded lifetime metadata/log space. Receipts are retained;
// quota exhaustion is visible instead of silently pruning recoverable history.
func (s *Store) AdmitTask(ctx context.Context, projectID, taskID, requestID, hash string, binding compute.ProjectBinding, spec compute.TaskSpec) (compute.ProjectTaskResult, error) {
	var savedTask, savedAttempt string
	err := s.Transaction(ctx, func(tx *sql.Tx) error {
		var exists bool
		var err error
		savedTask, savedAttempt, exists, err = taskReceipt(ctx, tx, projectID, requestID, hash)
		if err != nil || exists {
			return err
		}
		var reused bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM operations WHERE request_id=? UNION ALL SELECT 1 FROM project_requests WHERE request_id=?)", requestID, requestID).Scan(&reused); err != nil {
			return err
		}
		if reused {
			return compute.Problem("idempotency_conflict", "This request ID already belongs to another AXV operation.")
		}
		p, err := ProjectQ(ctx, tx, projectID)
		if err != nil {
			return err
		}
		if p.VolumeID != binding.VolumeID || p.Revision != binding.ProjectRevision || p.ID != binding.ProjectID || p.HostID != binding.HostID {
			return compute.Problem("binding_changed", "The original project binding changed.")
		}
		_, m, err := ProjectEnvironment(ctx, tx, binding.VolumeID, binding.MachineID, binding.VolumeRevision)
		if err != nil {
			return err
		}
		if spec.Limits.CPUs > m.Spec.Resources.CPUs || spec.Limits.MemoryMiB > m.Spec.Resources.MemoryMiB {
			return compute.Problem("invalid_request", "Task CPU and memory limits must fit their VM allocation.")
		}
		var count, tasks int
		var reserved int64
		if err := tx.QueryRowContext(ctx, "SELECT count(*),COALESCE(SUM(reserved_bytes),0) FROM task_attempts").Scan(&count, &reserved); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM project_tasks").Scan(&tasks); err != nil {
			return err
		}
		var metadata int64
		if err := tx.QueryRowContext(ctx, "SELECT COALESCE(SUM(length(CAST(data AS BLOB))),0) FROM project_tasks").Scan(&metadata); err != nil {
			return err
		}
		// Root, final reason and synchronization error can each expand to 24 KiB
		// under JSON escaping. Reserve all three plus bounded identities/status
		// overhead. List responses duplicate the current attempt; keeping this
		// budget below 8 MiB fits the 16 MiB client cap.
		metadata += int64(count+1) * (96 << 10)
		if taskID == "" {
			metadata += int64(len(Encode(spec))) + 2048
		}
		if metadata > 8<<20 {
			return compute.Problem("capacity_exceeded", "The task metadata reservation is full (8 MiB). Existing receipts were preserved.")
		}
		if count >= 1024 || (taskID == "" && tasks >= 256) || reserved+spec.Limits.MaxLogBytes > 256<<20 {
			return compute.Problem("capacity_exceeded", "The task history or reserved log quota is full (256 tasks, 1024 attempts, 256 MiB logs). Preserve the existing history before an explicit store reset.")
		}
		if err := diskspace.Require(s.directory, spec.Limits.MaxLogBytes*2); err != nil {
			return compute.Problem("disk_full", "Task log storage cannot be reserved: %v", err)
		}
		now := time.Now().UTC()
		a := compute.TaskAttempt{ID: compute.NewID("attempt"), TaskID: taskID, Number: 1, Binding: binding, Root: p.Root, RootIdentity: p.RootIdentity, RequestID: requestID, Status: "accepted", CreatedAt: now}
		var t compute.ProjectTask
		if taskID == "" {
			t = compute.ProjectTask{ID: compute.NewID("task"), HostID: s.HostID, ProjectID: projectID, RequestID: requestID, Spec: spec, CurrentAttemptID: a.ID, CreatedAt: now}
			a.TaskID = t.ID
			if _, err := tx.ExecContext(ctx, "INSERT INTO project_tasks(id,project_id,data) VALUES(?,?,?)", t.ID, projectID, Encode(t)); err != nil {
				return err
			}
		} else {
			t, err = TaskRecord(ctx, tx, taskID)
			if err != nil {
				return err
			}
			if t.ProjectID != projectID {
				return compute.Problem("not_found", "Project task not found.")
			}
			previous, err := AttemptRecord(ctx, tx, t.CurrentAttemptID)
			if err != nil {
				return err
			}
			if !compute.TaskFinal(previous.Status) {
				return compute.Problem("task_conflict", "The original attempt is active or uncertain. Reconcile it before retrying.")
			}
			a.Number = previous.Number + 1
			t.CurrentAttemptID = a.ID
			if _, err := tx.ExecContext(ctx, "UPDATE project_tasks SET data=? WHERE id=?", Encode(t), t.ID); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO task_attempts(id,task_id,status,reserved_bytes,updated_at,data) VALUES(?,?,?,?,?,?)", a.ID, t.ID, a.Status, spec.Limits.MaxLogBytes, now.Format(time.RFC3339Nano), Encode(a)); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO task_requests(request_id,project_id,fingerprint,task_id,attempt_id) VALUES(?,?,?,?,?)", requestID, projectID, hash, t.ID, a.ID); err != nil {
			return err
		}
		savedTask, savedAttempt = t.ID, a.ID
		return nil
	})
	if err != nil {
		return compute.ProjectTaskResult{}, err
	}
	return s.TaskResult(ctx, projectID, savedTask, savedAttempt)
}

func (s *Store) ClaimTask(ctx context.Context, id string) (compute.TaskAttempt, bool, error) {
	var a compute.TaskAttempt
	claimed := false
	err := s.Transaction(ctx, func(tx *sql.Tx) error {
		var err error
		a, err = AttemptRecord(ctx, tx, id)
		if err != nil || a.Status != "accepted" {
			return err
		}
		if a.Cancel {
			now := time.Now().UTC()
			a.Status, a.FinishedAt = "cancelled", &now
			a.Reason = "Cancelled before guest dispatch."
		} else {
			a.Status = "dispatching"
			claimed = true
		}
		return WriteAttempt(ctx, tx, a)
	})
	return a, claimed, err
}

func (s *Store) SaveTaskFailure(ctx context.Context, id, status, reason string) error {
	// Transport/provider errors are untrusted input too. Preserve useful text
	// while keeping durable metadata and plain-text interfaces bounded.
	reason = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return ' '
		}
		return r
	}, strings.ToValidUTF8(reason, "\ufffd"))
	if len(reason) > 4096 {
		reason = reason[:4096]
		for !utf8.ValidString(reason) {
			reason = reason[:len(reason)-1]
		}
	}
	return s.Transaction(ctx, func(tx *sql.Tx) error {
		a, err := AttemptRecord(ctx, tx, id)
		if err != nil {
			return err
		}
		if compute.TaskFinal(a.Status) {
			a.SyncError = reason
			return WriteAttempt(ctx, tx, a)
		}
		a.Status, a.Reason = status, reason
		if compute.TaskFinal(status) {
			now := time.Now().UTC()
			a.FinishedAt = &now
		}
		return WriteAttempt(ctx, tx, a)
	})
}

func (s *Store) SaveTaskExecution(ctx context.Context, id string, e protocol.TaskExecution, chunk *protocol.TaskLog) error {
	return s.Transaction(ctx, func(tx *sql.Tx) error {
		a, err := AttemptRecord(ctx, tx, id)
		if err != nil {
			return err
		}
		if err := ValidateFinalTaskLog(a, e); err != nil {
			return err
		}
		// Recheck inside the write transaction: another reconciliation may have
		// captured the root after this response was validated against a snapshot.
		if a.CreatedRoot != nil && e.CreatedRoot != nil && *a.CreatedRoot != *e.CreatedRoot {
			return compute.Problem("guest_identity_mismatch", "The guest changed the initialization's captured directory identity.")
		}
		// A verified terminal result is immutable; later stale observations or
		// cancellation acknowledgements cannot resurrect it.
		if !compute.TaskFinal(a.Status) {
			a.Status, a.Reason, a.ExitCode = e.Status, e.Reason, e.ExitCode
			if a.Status == "accepted" {
				a.Status = "dispatching"
			}
			a.StartedAt, a.FinishedAt = e.StartedAt, e.FinishedAt
			if a.Cancel && !compute.TaskFinal(a.Status) {
				a.Status = "cancelling"
			}
		}
		a.LogBytes, a.LogLimited = e.LogBytes, e.LogLimited
		if e.CreatedRoot != nil {
			root := *e.CreatedRoot
			a.CreatedRoot = &root
		}
		a.GuestFinal = a.GuestFinal || compute.TaskFinal(e.Status)
		a.SyncError = ""
		if chunk != nil {
			if err := ValidateTaskLog(a, e, *chunk); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "UPDATE task_attempts SET log=CAST(log || ? AS BLOB) WHERE id=?", append([]byte{}, chunk.Data...), a.ID); err != nil {
				return err
			}
			a.CachedBytes = chunk.NextOffset
		}
		return WriteAttempt(ctx, tx, a)
	})
}

func (s *Store) CancelTask(ctx context.Context, projectID, taskID, attemptID string, b compute.ProjectBinding) (compute.ProjectTaskResult, error) {
	err := s.Transaction(ctx, func(tx *sql.Tx) error {
		t, err := TaskRecord(ctx, tx, taskID)
		if err != nil {
			return err
		}
		a, err := AttemptRecord(ctx, tx, attemptID)
		if err != nil {
			return err
		}
		if t.ProjectID != projectID || a.TaskID != taskID {
			return compute.Problem("not_found", "Task attempt not found.")
		}
		if a.Binding != b {
			return compute.Problem("binding_changed", "Cancellation requires the original attempt binding; it was not redirected.")
		}
		if compute.TaskFinal(a.Status) {
			return nil
		}
		a.Cancel = true
		if a.Status != "accepted" {
			a.Status = "cancelling"
		}
		return WriteAttempt(ctx, tx, a)
	})
	if err != nil {
		return compute.ProjectTaskResult{}, err
	}
	return s.TaskResult(ctx, projectID, taskID, attemptID)
}
