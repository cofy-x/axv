package workflows

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/notifications/event"
)

type Attention struct {
	WorkflowID string `json:"workflowId"`
	RunID      string `json:"runId"`
	Name       string `json:"name"`
	Status     string `json:"status"`
	Iteration  int    `json:"iteration"`
	Node       string `json:"node"`
	UpdatedAt  string `json:"updatedAt"`
}

func (s *Service) Attention() ([]Attention, error) {
	rows, err := s.db.Query(`SELECT r.workflow,r.id,json_extract(v.body,'$.definition.name'),r.summary
 FROM runs r JOIN workflows w ON w.id=r.workflow JOIN versions v ON v.workflow=w.id AND v.version=w.version
 WHERE r.owner IS NOT NULL AND json_extract(r.summary,'$.status') IN ('approval','input','blocked','recovery')`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []Attention{}
	for rows.Next() {
		var item Attention
		var b string
		if err := rows.Scan(&item.WorkflowID, &item.RunID, &item.Name, &b); err != nil {
			return nil, err
		}
		r, err := decode[Summary](b)
		if err != nil {
			return nil, err
		}
		item.Status, item.Iteration, item.Node, item.UpdatedAt = r.Status, r.Iteration, r.Node, r.UpdatedAt
		items = append(items, item)
	}
	return items, rows.Err()
}
func (s *Service) NotificationSources(ctx context.Context, cursors map[string]uint64) ([]event.Batch, error) {
	b := event.Batch{SourceID: "workflows", StoreID: s.id}
	rows, err := s.db.QueryContext(ctx, "SELECT seq,id,run,project,state,at FROM events ORDER BY seq")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	cursor := cursors[b.SourceID]
	for rows.Next() {
		var e event.Event
		var at string
		if err := rows.Scan(&e.Sequence, &e.ID, &e.Target.RunID, &e.Target.ProjectID, &e.State, &at); err != nil {
			return nil, err
		}
		if b.First == 0 {
			b.First = e.Sequence
			b.Gap = cursor+1 < b.First
		}
		b.Next = e.Sequence
		if e.Sequence <= cursor {
			continue
		}
		e.Target.Kind = "workflow"
		e.Target.StoreID = s.id
		e.Target.EventID = e.ID
		e.ObservedAt, err = time.Parse(time.RFC3339Nano, at)
		if err != nil {
			return nil, err
		}
		b.Events = append(b.Events, e)
	}
	return []event.Batch{b}, rows.Err()
}

func (s *Service) ResolveNotification(ctx context.Context, t event.Target) (event.Resolution, error) {
	v := event.Resolution{Target: t}
	if s == nil || t.StoreID != s.id {
		return v, nil
	}
	err := s.db.QueryRowContext(ctx, `SELECT json_extract(summary,'$.status'),coalesce(?=(SELECT id FROM events WHERE run=? ORDER BY seq DESC LIMIT 1),0)
 FROM runs WHERE id=? AND json_extract(body,'$.projectId')=?`, t.EventID, t.RunID, t.RunID, t.ProjectID).Scan(&v.State, &v.Current)
	if errors.Is(err, sql.ErrNoRows) {
		return v, nil
	}
	v.Available = err == nil
	return v, err
}
