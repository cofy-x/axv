package workflows

import (
	"context"
	"encoding/json/v2"
	"slices"
	"sync"

	"github.com/cofy-x/axv/apps/server/internal/workflows/internal/hostexec"
	"github.com/cofy-x/axv/apps/server/internal/workflows/internal/localgit"
)

type Invocation = hostexec.Invocation
type Receipt = hostexec.Receipt
type Activity = hostexec.Activity
type liveAttempts map[string]*hostexec.Progress

const maxCachedCheckOutputs = 32

type ephemeralOutputs struct {
	mu    sync.Mutex
	order []string
	items map[string]string
}

var processCheckOutputs ephemeralOutputs

func checkOutputKey(runID, attemptID string) string {
	return runID + ":" + attemptID
}

// recordCheckOutput keeps a scrubbed, bounded tail in memory for the local
// owner to inspect in Evidence. Raw command logs are never written to SQLite.
func (s *Service) recordCheckOutput(runID, attemptID, raw string) {
	if raw == "" || runID == "" || attemptID == "" {
		return
	}
	scrubbed := localgit.RedactCredentials(raw)
	if len(scrubbed) > 4<<10 {
		scrubbed = scrubbed[len(scrubbed)-(4<<10):]
	}
	key := checkOutputKey(runID, attemptID)
	processCheckOutputs.mu.Lock()
	defer processCheckOutputs.mu.Unlock()
	if processCheckOutputs.items == nil {
		processCheckOutputs.items = make(map[string]string)
	}
	if _, exists := processCheckOutputs.items[key]; !exists {
		if len(processCheckOutputs.order) >= maxCachedCheckOutputs {
			oldest := processCheckOutputs.order[0]
			processCheckOutputs.order = processCheckOutputs.order[1:]
			delete(processCheckOutputs.items, oldest)
		}
		processCheckOutputs.order = append(processCheckOutputs.order, key)
	}
	processCheckOutputs.items[key] = scrubbed
}

// CheckOutput returns the scrubbed, in-memory failure tail for a trusted check
// attempt when still available in the running desktop process.
func (s *Service) CheckOutput(runID, attemptID string) (string, bool, error) {
	if _, err := loadRun(s.db, runID); err != nil {
		return "", false, err
	}
	key := checkOutputKey(runID, attemptID)
	processCheckOutputs.mu.Lock()
	defer processCheckOutputs.mu.Unlock()
	out, ok := processCheckOutputs.items[key]
	return out, ok, nil
}

type Executor interface {
	Execute(context.Context, Invocation) (Receipt, error)
	Busy(id string) (bool, error)
}

var (
	ErrInterrupted = hostexec.ErrInterrupted
	ErrCheckFailed = hostexec.ErrCheckFailed
)

func NewExecutor(dir, proxy string) Executor {
	return hostexec.New(dir, proxy, validMaterial)
}

var processRunSubscribers = struct {
	mu    sync.Mutex
	items map[string]map[chan struct{}]struct{}
}{}

// Done is closed when the workflow service shuts down.
func (s *Service) Done() <-chan struct{} {
	return s.ctx.Done()
}

// SubscribeRun registers a non-blocking notification channel that is signaled
// whenever the run's durable state or live activity changes.
func (s *Service) SubscribeRun(id string) (<-chan struct{}, func(), error) {
	if _, err := loadRun(s.db, id); err != nil {
		return nil, nil, err
	}
	ch := make(chan struct{}, 1)
	processRunSubscribers.mu.Lock()
	if processRunSubscribers.items == nil {
		processRunSubscribers.items = make(map[string]map[chan struct{}]struct{})
	}
	subs := processRunSubscribers.items[id]
	if subs == nil {
		subs = make(map[chan struct{}]struct{})
		processRunSubscribers.items[id] = subs
	}
	subs[ch] = struct{}{}
	processRunSubscribers.mu.Unlock()
	unsub := func() {
		processRunSubscribers.mu.Lock()
		if current := processRunSubscribers.items[id]; current != nil {
			delete(current, ch)
			if len(current) == 0 {
				delete(processRunSubscribers.items, id)
			}
		}
		processRunSubscribers.mu.Unlock()
	}
	return ch, unsub, nil
}

func (s *Service) notifyRun(id string) {
	processRunSubscribers.mu.Lock()
	defer processRunSubscribers.mu.Unlock()
	for ch := range processRunSubscribers.items[id] {
		select {
		case ch <- struct{}{}:
		default:
		}
	}
}

// Workers run at most one attempt per run. Drop its observations as soon
// as the process exits, even if persisting the final receipt later fails.
func (s *Service) executeAttempt(ctx context.Context, id string, call Invocation) (Receipt, error) {
	call.Progress = hostexec.NewProgress(call.ID)
	call.Progress.SetOnChange(func() { s.notifyRun(id) })
	s.mu.Lock()
	s.live[id] = call.Progress
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.live, id)
		s.mu.Unlock()
		s.notifyRun(id)
	}()
	return s.executor.Execute(ctx, call)
}

func (s *Service) progress(id string) *hostexec.Progress {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.live[id]
}

type Model struct {
	ID      string   `json:"id"`
	Name    string   `json:"name"`
	Efforts []string `json:"efforts"`
}

// Models is an optional picker, separate from workflow admission. Never
// expose account metadata, provider instructions or hidden catalog entries.
func (s *Service) Models(ctx context.Context) []Model {
	var catalog struct {
		Models []struct {
			Slug       string `json:"slug"`
			Name       string `json:"display_name"`
			Visibility string `json:"visibility"`
			Levels     []struct {
				Effort string `json:"effort"`
			} `json:"supported_reasoning_levels"`
		} `json:"models"`
	}
	if json.Unmarshal(hostexec.ModelCatalog(ctx, s.dir), &catalog) != nil {
		return nil
	}
	seen := map[string]bool{}
	var models []Model
	for _, m := range catalog.Models {
		if m.Visibility != "list" || m.Slug == "" || seen[m.Slug] || validateModel(m.Slug, "") != nil {
			continue
		}
		seen[m.Slug] = true
		if !singleLine(m.Name, 128) {
			m.Name = m.Slug
		}
		model := Model{ID: m.Slug, Name: m.Name}
		for _, l := range m.Levels {
			if validEffort(l.Effort) && !slices.Contains(model.Efforts, l.Effort) {
				model.Efforts = append(model.Efforts, l.Effort)
			}
		}
		models = append(models, model)
	}
	return models
}
