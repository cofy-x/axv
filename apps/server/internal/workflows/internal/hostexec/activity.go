package hostexec

import (
	"sync"
	"time"
)

// Activity describes observed events from one live process. An edit is a
// completed file-change item, which may encompass more than one file.
type Activity struct {
	AttemptID string    `json:"attemptId"`
	LastAt    time.Time `json:"lastAt"`
	Kind      string    `json:"kind"`
	Commands  int       `json:"commands"`
	Edits     int       `json:"edits"`
	Tools     int       `json:"tools"`
}

// Progress stores one fixed-size snapshot. Never retain event payloads,
// paths, arguments, agent text or command output.
type Progress struct {
	mu   sync.Mutex
	last Activity
}

func NewProgress(attempt string) *Progress {
	return &Progress{last: Activity{AttemptID: attempt}}
}

func (p *Progress) Snapshot() *Activity {
	if p == nil {
		return nil
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.last.LastAt.IsZero() {
		return nil
	}
	copy := p.last
	return &copy
}

func (p *Progress) observe(kind string, complete bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	// A chatty host check may write thousands of chunks per second.
	if kind == "check" && time.Since(p.last.LastAt) < time.Second {
		return
	}
	p.last.LastAt = time.Now().UTC()
	p.last.Kind = kind
	if complete {
		switch kind {
		case "command":
			p.last.Commands++
		case "edit":
			p.last.Edits++
		case "tool":
			p.last.Tools++
		}
	}
}

func (p *Progress) item(itemType string, complete bool) {
	switch itemType {
	case "command_execution":
		p.observe("command", complete)
	case "file_change":
		p.observe("edit", complete)
	case "mcp_tool_call", "collab_tool_call", "web_search", "image_generation":
		p.observe("tool", complete)
	case "agent_message", "todo_list":
		p.observe("turn", false)
	}
}

type checkOutput struct{ progress *Progress }

func (w checkOutput) Write(b []byte) (int, error) {
	if len(b) > 0 {
		w.progress.observe("check", false)
	}
	return len(b), nil
}
