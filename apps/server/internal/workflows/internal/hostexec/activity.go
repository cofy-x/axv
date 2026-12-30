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
	mu           sync.Mutex
	last         Activity
	onChange     func()
	lastNotified time.Time
}

const notifyThrottle = 500 * time.Millisecond

func NewProgress(attempt string) *Progress {
	return &Progress{last: Activity{AttemptID: attempt}}
}

// SetOnChange registers a throttled callback invoked whenever live activity
// advances. The callback runs without holding Progress's lock.
func (p *Progress) SetOnChange(fn func()) {
	if p == nil {
		return
	}
	p.mu.Lock()
	p.onChange = fn
	p.mu.Unlock()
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
	var notify func()
	p.mu.Lock()
	// A chatty host check may write thousands of chunks per second.
	if kind == "check" && time.Since(p.last.LastAt) < time.Second {
		p.mu.Unlock()
		return
	}
	now := time.Now().UTC()
	p.last.LastAt = now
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
	if p.onChange != nil && (complete || now.Sub(p.lastNotified) >= notifyThrottle) {
		p.lastNotified = now
		notify = p.onChange
	}
	p.mu.Unlock()
	if notify != nil {
		notify()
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
