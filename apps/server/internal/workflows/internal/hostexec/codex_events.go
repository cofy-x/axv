package hostexec

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
)

var threadID = regexp.MustCompile(`^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$`)

// Parse the live JSONL stream without persisting agent messages, commands,
// tool output or diagnostics. A transient error can precede a successful turn.
type codexEvents struct {
	in      Invocation
	cancel  context.CancelFunc
	line    []byte
	receipt Receipt
	done    bool
	started bool
	err     error
}

func (s *codexEvents) Write(p []byte) (int, error) {
	n := len(p)
	for len(p) > 0 && s.err == nil {
		line, rest, newline := bytes.Cut(p, []byte{'\n'})
		if len(s.line)+len(line) > 2<<20 {
			s.err = fmt.Errorf("%w: Codex event exceeds the workflow size limit", ErrInterrupted)
			break
		}
		s.line = append(s.line, line...)
		if newline {
			s.err = s.consume(bytes.TrimSpace(s.line))
			s.line = s.line[:0]
		}
		p = rest
	}
	if s.err != nil {
		s.cancel()
	}
	return n, nil
}

func (s *codexEvents) consume(line []byte) error {
	if len(line) == 0 {
		return nil
	}
	var event struct {
		Type   string `json:"type"`
		Thread string `json:"thread_id"`
		Usage  struct {
			In  int64 `json:"input_tokens"`
			Out int64 `json:"output_tokens"`
		} `json:"usage"`
	}
	if json.Unmarshal(line, &event) != nil || event.Type == "" || s.done {
		return fmt.Errorf("%w: Unexpected Codex event stream", ErrInterrupted)
	}
	switch event.Type {
	case "thread.started":
		if s.receipt.Thread != "" || !threadID.MatchString(event.Thread) ||
			(s.in.Resume != "" && event.Thread != s.in.Resume) {
			return fmt.Errorf("%w: Codex returned an unexpected thread identity", ErrInterrupted)
		}
		s.receipt.Thread = event.Thread
		if s.in.Started != nil && s.in.Started(event.Thread) != nil {
			return fmt.Errorf("%w: Could not persist the Codex thread identity", ErrInterrupted)
		}
	case "turn.started":
		if s.receipt.Thread == "" || s.started {
			return fmt.Errorf("%w: Unexpected Codex turn start", ErrInterrupted)
		}
		s.started = true
		if s.in.Progress != nil {
			s.in.Progress.observe("turn", false)
		}
	case "item.started", "item.updated", "item.completed":
		if s.started && s.in.Progress != nil {
			// Activity is optional. A future item schema must not invalidate
			// an otherwise valid receipt.
			var detail struct {
				Item struct {
					Type string `json:"type"`
				} `json:"item"`
			}
			if json.Unmarshal(line, &detail) == nil {
				s.in.Progress.item(detail.Item.Type, event.Type == "item.completed")
			}
		}
	case "turn.interrupted":
		return ErrInterrupted
	case "turn.failed":
		return codexFailure(line)
	case "turn.completed":
		if !s.started {
			return fmt.Errorf("%w: Codex turn completion without a matching start", ErrInterrupted)
		}
		s.done = true
		s.receipt.Tokens = event.Usage.In + event.Usage.Out
	}
	return nil
}

func codexFailure(data []byte) error {
	diagnostic := strings.ToLower(string(data))
	if strings.Contains(diagnostic, "invalid prompt") || strings.Contains(diagnostic, "invalid_prompt") {
		return errors.New("Codex rejected the request. Inspect the prompt and project material before submitting new work")
	}
	for _, word := range []string{"usage limit", "rate limit", "429 too many requests"} {
		if strings.Contains(diagnostic, word) {
			return errors.New("Codex usage limit reached. Check the provider account before retrying")
		}
	}
	for _, word := range []string{"unexpected argument", "schema", "unsupported", "configuration", "invalid type", "permission profile"} {
		if strings.Contains(diagnostic, word) {
			return errors.New("Check Codex CLI support for structured output, permission profiles and workflow settings")
		}
	}
	return errors.New("Codex did not complete. Check the host login, network and sandbox capabilities")
}
