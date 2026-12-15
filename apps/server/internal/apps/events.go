package apps

import (
	"encoding/json"
	"fmt"
	"net/http"
	"time"
)

const DevReloadHeader = "X-AXV-App-Dev"

// CatalogEvent is broadcast over GET /api/apps/events whenever the application
// catalog changes so desktop views and dev-mode windows react immediately.
type CatalogEvent struct {
	StoreID    string `json:"storeId"`
	AppID      string `json:"appId,omitempty"`
	Generation int64  `json:"generation,omitempty"`
	Action     string `json:"action"`
	AutoReload bool   `json:"autoReload,omitempty"`
}

func (m *Manager) subscribe() (chan CatalogEvent, func()) {
	ch := make(chan CatalogEvent, 16)
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		close(ch)
		return ch, func() {}
	}
	if m.subscribers == nil {
		m.subscribers = make(map[chan CatalogEvent]struct{})
	}
	m.subscribers[ch] = struct{}{}
	m.mu.Unlock()

	unsub := func() {
		m.mu.Lock()
		if _, ok := m.subscribers[ch]; ok {
			delete(m.subscribers, ch)
			close(ch)
		}
		m.mu.Unlock()
	}
	return ch, unsub
}

func (m *Manager) publish(ev CatalogEvent) {
	ev.StoreID = m.store.ID()
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return
	}
	for ch := range m.subscribers {
		select {
		case ch <- ev:
		default:
		}
	}
}

func (m *Manager) events(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, failure("app_unavailable", "Streaming updates are unavailable."))
		return
	}
	rc := http.NewResponseController(w)
	_ = rc.SetWriteDeadline(time.Time{})

	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)

	ch, unsub := m.subscribe()
	defer unsub()

	initial, _ := json.Marshal(CatalogEvent{
		StoreID: m.store.ID(),
		Action:  "connected",
	})
	_, _ = fmt.Fprintf(w, "event: connected\ndata: %s\n\n", initial)
	flusher.Flush()

	ticker := time.NewTicker(25 * time.Second)
	defer ticker.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case ev, open := <-ch:
			if !open {
				return
			}
			encoded, err := json.Marshal(ev)
			if err != nil {
				continue
			}
			_, _ = fmt.Fprintf(w, "event: catalog\ndata: %s\n\n", encoded)
			flusher.Flush()
		case <-ticker.C:
			_, _ = fmt.Fprint(w, ": keepalive\n\n")
			flusher.Flush()
		}
	}
}
