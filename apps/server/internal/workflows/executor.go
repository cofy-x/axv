package workflows

import (
	"context"
	"encoding/json/v2"
	"slices"

	"github.com/cofy-x/axv/apps/server/internal/workflows/internal/hostexec"
)

type Invocation = hostexec.Invocation
type Receipt = hostexec.Receipt
type Activity = hostexec.Activity
type liveAttempts map[string]*hostexec.Progress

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

// Workers run at most one attempt per run. Drop its observations as soon
// as the process exits, even if persisting the final receipt later fails.
func (s *Service) executeAttempt(ctx context.Context, id string, call Invocation) (Receipt, error) {
	call.Progress = hostexec.NewProgress(call.ID)
	s.mu.Lock()
	s.live[id] = call.Progress
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.live, id)
		s.mu.Unlock()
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
