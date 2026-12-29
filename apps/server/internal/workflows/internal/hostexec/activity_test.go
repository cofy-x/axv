package hostexec

import (
	"encoding/json"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"
)

func TestActivityUsesOnlyRecognizedItemsFromTheCurrentTurn(t *testing.T) {
	progress := NewProgress("attempt")
	stream := codexEvents{in: Invocation{Progress: progress}, cancel: func() { t.Fatal("unexpected cancellation") }}
	write := func(line string) {
		t.Helper()
		// Reads from the CLI may split a JSONL event across several writes.
		_, _ = stream.Write([]byte(line[:len(line)/2]))
		_, _ = stream.Write([]byte(line[len(line)/2:] + "\n"))
	}
	write(`{"type":"thread.started","thread_id":"9af613b2-1a4c-41f5-82df-9ec374b42c35"}`)
	write(`{"type":"item.completed","item":{"type":"command_execution"}}`)
	if progress.Snapshot() != nil {
		t.Fatal("no live turn yet")
	}
	write(`{"type":"turn.started"}`)
	if a := progress.Snapshot(); a == nil || a.Kind != "turn" || a.LastAt.IsZero() || a.AttemptID != "attempt" {
		t.Fatal(a)
	}
	write(`{"type":"item.started","item":{"type":"command_execution","command":"private-command"}}`)
	write(`{"type":"item.updated","item":{"type":"command_execution","aggregated_output":"private-output"}}`)
	before := progress.Snapshot()
	if before.Kind != "command" || before.Commands != 0 {
		t.Fatal("counted incomplete commands", before)
	}
	write(`{"type":"item.completed","item":{"type":"command_execution","aggregated_output":"private-output"}}`)
	write(`{"type":"item.completed","item":{"type":"file_change","changes":[{"path":"private-file"},{"path":"private-other"}]}}`)
	if a := progress.Snapshot(); a.Kind != "edit" || a.Edits != 1 || a.Commands != 1 || before.Commands != 0 {
		t.Fatal("unexpected edit count or mutation of a prior snapshot", a)
	}
	write(`{"type":"item.completed","item":{"type":"mcp_tool_call","tool":"private-tool"}}`)
	last := progress.Snapshot()
	if last.Kind != "tool" || last.Tools != 1 || last.Edits != 1 || last.Commands != 1 {
		t.Fatal(last)
	}
	write(`{"type":"item.completed","item":{"type":"reasoning","text":"private-thoughts"}}`)
	write(`{"type":"item.completed","item":{"type":"private-future-item"}}`)
	write(`{"type":"item.completed","item":"unrecognized schema"}`)
	if *progress.Snapshot() != *last {
		t.Fatal("unknown or private items changed visible activity")
	}
	write(`{"type":"item.completed","item":{"type":"agent_message","text":"private-response"}}`)
	write(`{"type":"turn.completed","usage":{"input_tokens":2,"output_tokens":3}}`)
	data, err := json.Marshal(progress.Snapshot())
	if err != nil || strings.Contains(string(data), "private") || !stream.done || stream.receipt.Tokens != 5 {
		t.Fatalf("unexpected snapshot or receipt: %s, %v", data, err)
	}
}

func TestCheckActivityRequiresOutputAndCoalescesBursts(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		progress := NewProgress("check")
		out := checkOutput{progress}
		_, _ = out.Write(nil)
		if progress.Snapshot() != nil {
			t.Fatal("invented output")
		}
		_, _ = out.Write([]byte("one"))
		first := progress.Snapshot()
		time.Sleep(time.Millisecond)
		_, _ = out.Write([]byte("two"))
		if first.Kind != "check" || first.LastAt.IsZero() || *first != *progress.Snapshot() {
			t.Fatal("burst was not coalesced", first)
		}
		time.Sleep(time.Second)
		_, _ = out.Write([]byte("three"))
		if !progress.Snapshot().LastAt.After(first.LastAt) {
			t.Fatal("output was never refreshed")
		}
	})
}

func TestProgressReadersSeeIndependentSnapshots(t *testing.T) {
	progress := NewProgress("one")
	var wg sync.WaitGroup
	for range 4 {
		wg.Go(func() {
			for range 100 {
				progress.item("command_execution", true)
				progress.Snapshot().Commands = 0
			}
		})
	}
	wg.Wait()
	if got := progress.Snapshot().Commands; got != 400 {
		t.Fatal(got)
	}
}
