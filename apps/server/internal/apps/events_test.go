package apps

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func readNextSSEEvent(t *testing.T, r *bufio.Reader) (eventName string, data string) {
	t.Helper()
	for {
		line, err := r.ReadString('\n')
		if err != nil {
			t.Fatalf("read SSE line: %v", err)
		}
		line = strings.TrimRight(line, "\r\n")
		if line == "" {
			if eventName != "" || data != "" {
				return eventName, data
			}
			continue
		}
		if strings.HasPrefix(line, ":") {
			continue
		}
		if v, ok := strings.CutPrefix(line, "event: "); ok {
			eventName = v
		} else if v, ok := strings.CutPrefix(line, "data: "); ok {
			data = v
		}
	}
}

func TestCatalogEventsStreamAndDevAutoReload(t *testing.T) {
	store, err := Open(filepath.Join(t.TempDir(), "apps.sqlite"), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	manager := New(store)
	defer manager.Close()
	mux := http.NewServeMux()
	manager.Register(mux)
	server := httptest.NewServer(mux)
	defer server.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, server.URL+"/api/apps/events", nil)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("events status = %d, want 200", resp.StatusCode)
	}
	if ct := resp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "text/event-stream") {
		t.Fatalf("content-type = %q, want text/event-stream", ct)
	}

	reader := bufio.NewReader(resp.Body)
	evName, raw := readNextSSEEvent(t, reader)
	if evName != "connected" {
		t.Fatalf("first event = %q, want connected", evName)
	}
	var connected CatalogEvent
	if err := json.Unmarshal([]byte(raw), &connected); err != nil || connected.StoreID != store.ID() {
		t.Fatalf("connected payload = %s (%v), want storeId=%s", raw, err, store.ID())
	}

	// Install with DevReloadHeader -> expect catalog event with autoReload=true.
	zipBytes := buildTestZip(t, map[string]string{
		"axv-app.json": `{"schemaVersion":2,"apiVersion":2,"id":"local.sse-demo","title":"SSE Demo","version":"1.0.0"}`,
		"index.html":   `<!doctype html><title>v1</title>`,
	})
	installReq, err := http.NewRequestWithContext(ctx, http.MethodPost, server.URL+"/api/apps/install", bytes.NewReader(zipBytes))
	if err != nil {
		t.Fatal(err)
	}
	installReq.Header.Set("Origin", server.URL)
	installReq.Header.Set("Content-Type", "application/zip")
	installReq.Header.Set(StoreHeader, store.ID())
	installReq.Header.Set(DevReloadHeader, "1")
	installResp, err := server.Client().Do(installReq)
	if err != nil {
		t.Fatal(err)
	}
	_ = installResp.Body.Close()
	if installResp.StatusCode != http.StatusCreated {
		t.Fatalf("install status = %d, want 201", installResp.StatusCode)
	}

	evName, raw = readNextSSEEvent(t, reader)
	if evName != "catalog" {
		t.Fatalf("second event = %q, want catalog", evName)
	}
	var ev CatalogEvent
	if err := json.Unmarshal([]byte(raw), &ev); err != nil {
		t.Fatal(err)
	}
	if ev.AppID != "local.sse-demo" || ev.Generation != 1 || ev.Action != "install" || !ev.AutoReload {
		t.Fatalf("unexpected dev event: %+v", ev)
	}

	// Closing manager should terminate open SSE streams promptly.
	manager.Close()
	_, err = reader.ReadString('\n')
	if err == nil {
		t.Fatalf("expected EOF after manager.Close()")
	}
}
