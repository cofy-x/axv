// Package agent defines provider-agnostic contracts for persistent coding-agent
// sessions so multiple agent CLIs (such as Codex and future Claude Code support)
// share uniform identity, activity, and capability semantics.
package agent

import (
	"slices"
	"sort"
	"sync"
)

// ProviderID uniquely identifies a coding-agent CLI backend.
type ProviderID string

const (
	ProviderCodex      ProviderID = "codex"
	ProviderClaudeCode ProviderID = "claude-code"
)

// ExecutionTarget indicates where the agent process executes.
type ExecutionTarget string

const (
	TargetHost ExecutionTarget = "host"
	TargetVM   ExecutionTarget = "vm"
)

// ActivityState normalizes agent lifecycle and attention signals across providers.
type ActivityState string

const (
	StateUnknown         ActivityState = "unknown"
	StateIdle            ActivityState = "idle"
	StateWorking         ActivityState = "working"
	StateWaitingApproval ActivityState = "waiting_approval"
	StateWaitingInput    ActivityState = "waiting_input"
	StateCompleted       ActivityState = "completed"
	StateFailed          ActivityState = "failed"
	StateInterrupted     ActivityState = "interrupted"
)

// NeedsAttention reports whether the user should inspect or respond to the session.
func (s ActivityState) NeedsAttention() bool {
	return s == StateWaitingApproval || s == StateWaitingInput || s == StateFailed || s == StateInterrupted
}

// Activity carries the latest observed state for a single agent run.
type Activity struct {
	State          ActivityState `json:"state"`
	Reason         string        `json:"reason,omitempty"`
	NeedsAttention bool          `json:"needsAttention"`
	UpdatedAt      string        `json:"updatedAt,omitempty"`
}

// SessionSummary captures the provider-neutral view of a persistent agent run.
type SessionSummary struct {
	Provider    ProviderID      `json:"provider"`
	SessionID   string          `json:"sessionId"`
	RunID       string          `json:"runId"`
	Target      ExecutionTarget `json:"target"`
	ProjectPath string          `json:"projectPath"`
	Title       string          `json:"title,omitempty"`
	Activity    Activity        `json:"activity"`
}

// Capabilities describes what a coding-agent provider supports.
type Capabilities struct {
	HostExecution  bool `json:"hostExecution"`
	VMExecution    bool `json:"vmExecution"`
	ZeroCredProxy  bool `json:"zeroCredProxy"`
	Continuation   bool `json:"continuation"`
	ActivityEvents bool `json:"activityEvents"`
}

// Provider describes a registered coding-agent backend.
type Provider interface {
	ID() ProviderID
	DisplayName() string
	Capabilities() Capabilities
}

// Descriptor is a static Provider implementation for metadata registration.
type Descriptor struct {
	ProviderID ProviderID
	Name       string
	Caps       Capabilities
}

func (d Descriptor) ID() ProviderID             { return d.ProviderID }
func (d Descriptor) DisplayName() string        { return d.Name }
func (d Descriptor) Capabilities() Capabilities { return d.Caps }

// Registry stores registered coding-agent providers deterministically.
type Registry struct {
	mu        sync.RWMutex
	providers map[ProviderID]Provider
}

func NewRegistry(initial ...Provider) *Registry {
	r := &Registry{providers: make(map[ProviderID]Provider, len(initial))}
	for _, p := range initial {
		r.Register(p)
	}
	return r
}

func (r *Registry) Register(p Provider) {
	if p == nil || p.ID() == "" {
		return
	}
	r.mu.Lock()
	r.providers[p.ID()] = p
	r.mu.Unlock()
}

func (r *Registry) Get(id ProviderID) (Provider, bool) {
	r.mu.RLock()
	p, ok := r.providers[id]
	r.mu.RUnlock()
	return p, ok
}

func (r *Registry) List() []Provider {
	r.mu.RLock()
	keys := make([]string, 0, len(r.providers))
	for id := range r.providers {
		keys = append(keys, string(id))
	}
	sort.Strings(keys)
	out := make([]Provider, 0, len(keys))
	for _, key := range keys {
		out = append(out, r.providers[ProviderID(key)])
	}
	r.mu.RUnlock()
	return slices.Clip(out)
}
