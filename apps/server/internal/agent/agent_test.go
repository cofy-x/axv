package agent

import "testing"

func TestActivityStateNeedsAttention(t *testing.T) {
	for _, state := range []ActivityState{StateWaitingApproval, StateWaitingInput, StateFailed, StateInterrupted} {
		if !state.NeedsAttention() {
			t.Errorf("expected %q to need attention", state)
		}
	}
	for _, state := range []ActivityState{StateUnknown, StateIdle, StateWorking, StateCompleted} {
		if state.NeedsAttention() {
			t.Errorf("expected %q not to need attention", state)
		}
	}
}

func TestRegistryLookupAndDeterministicOrder(t *testing.T) {
	reg := NewRegistry(
		Descriptor{ProviderID: ProviderCodex, Name: "Codex", Caps: Capabilities{HostExecution: true, VMExecution: true}},
		Descriptor{ProviderID: ProviderClaudeCode, Name: "Claude Code", Caps: Capabilities{HostExecution: true}},
	)
	if _, ok := reg.Get(ProviderCodex); !ok {
		t.Fatal("expected Codex provider to be registered")
	}
	list := reg.List()
	if len(list) != 2 || list[0].ID() != ProviderClaudeCode || list[1].ID() != ProviderCodex {
		t.Fatalf("unexpected provider ordering: %+v", list)
	}
}
