package workflows

import (
	"strings"
	"testing"

	"github.com/cofy-x/axv/apps/server/internal/notifications/event"
)

func TestNotificationCursorAndResolution(t *testing.T) {
	b := newBench(t)
	d := stages("select")
	d.Nodes[0].Approval = true
	d.Nodes[0].Prompt = "private prompt"
	d.Objective = "private objective"
	w := b.save(d)
	r := b.wait(b.start(w), "approval")
	read := func(cursor uint64) event.Batch {
		t.Helper()
		batches, err := b.NotificationSources(t.Context(), map[string]uint64{"workflows": cursor})
		if err != nil || len(batches) != 1 {
			t.Fatalf("notification source: %+v, %v", batches, err)
		}
		return batches[0]
	}
	check := func(target event.Target, available, current bool) {
		t.Helper()
		v, err := b.ResolveNotification(t.Context(), target)
		if err != nil || v.Current != current || v.Available != available || v.Target != target {
			t.Fatalf("unexpected notification resolution: %+v, %v", v, err)
		}
	}
	batch := read(0)
	if batch.Gap || batch.SourceID != "workflows" || len(batch.Events) == 0 || strings.Contains(compact(batch), "private") {
		t.Fatalf("unexpected notification batch: %+v", batch)
	}
	last := batch.Events[len(batch.Events)-1]
	if last.State != "approval" || last.Target.RunID != r.ID || last.Target.StoreID != batch.StoreID ||
		last.Target.ProjectID != b.project.ID || last.Target.Kind != "workflow" || last.Target.EventID != last.ID {
		t.Fatalf("unexpected notification target: %+v", last)
	}
	check(last.Target, true, true)
	other := last.Target
	other.ProjectID = "different-project"
	check(other, false, false)
	other = last.Target
	other.StoreID = "different-store"
	check(other, false, false)
	if len(read(batch.Next).Events) != 0 {
		t.Fatal("cursor replayed an observed event")
	}
	again, err := b.Run(r.ID)
	if err != nil || again.Status != "approval" || again.UpdatedAt != r.UpdatedAt || b.exec.calls.Load() != 0 {
		t.Fatal("notification altered the pending approval")
	}
	b.act(r, "cancel")
	check(last.Target, true, false)
	next := read(batch.Next)
	if len(next.Events) == 0 || next.Events[len(next.Events)-1].State != "cancelled" {
		t.Fatal("missing cancellation")
	}
	if _, err := b.Service.db.Exec("DELETE FROM events WHERE run=?", r.ID); err != nil {
		t.Fatal(err)
	}
	check(last.Target, true, false)
	b.wait(b.start(w), "approval")
	if !read(0).Gap {
		t.Fatal("retention gap was not reported")
	}
}
