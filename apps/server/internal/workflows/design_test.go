package workflows

import (
	"context"
	"encoding/json/v2"
	"errors"
	"reflect"
	"strings"
	"testing"
)

type designFixture struct {
	calls   []Invocation
	replies []string
	err     error
}

func (d *designFixture) Busy(id string) (bool, error) { return false, nil }
func (d *designFixture) Execute(ctx context.Context, in Invocation) (Receipt, error) {
	d.calls = append(d.calls, in)
	if d.err != nil {
		return Receipt{}, d.err
	}
	if len(d.replies) == 0 {
		return Receipt{}, errors.New("unexpected extra invocation")
	}
	raw := d.replies[0]
	d.replies = d.replies[1:]
	return Receipt{Thread: "designer", Output: []byte(raw)}, nil
}

// Only the subset of a Definition requested from the model is allowed.
func generatedDesign(t *testing.T, method Definition) string {
	t.Helper()
	var d map[string]any
	if err := json.Unmarshal([]byte(compact(method)), &d); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"autoImprove", "engineering", "tasks"} {
		delete(d, key)
	}
	for _, node := range d["nodes"].([]any) {
		delete(node.(map[string]any), "from")
		delete(node.(map[string]any), "command")
	}
	return compact(d)
}

func TestReadOnlyDesign(t *testing.T) {
	root := t.TempDir()
	seed := Templates()[0]
	seed.Nodes[1].Prompt = "private project notes"
	seed.AutoImprove, seed.Engineering = true, []string{"P1"}
	ex := &designFixture{replies: []string{"incomplete", generatedDesign(t, Templates()[0])}}
	const goal = "Improve rounding coverage"
	request := DesignRequest{Goal: goal, Definition: &seed, Model: new("test-model"), ReasoningEffort: new("ultra")}
	d, err := Design(t.Context(), ex, root, request, "prior-failure-reference")
	if err != nil || len(ex.calls) != 2 {
		t.Fatalf("corrected generation failed: %v", err)
	}
	if d.Objective != goal || d.AutoImprove || len(d.Engineering) != 0 || ex.calls[0].ID == ex.calls[1].ID {
		t.Fatalf("unexpected transferred authority or identity: %+v", d)
	}
	for _, in := range ex.calls {
		if in.Model != *request.Model || in.ReasoningEffort != *request.ReasoningEffort || d.Model != in.Model || d.ReasoningEffort != in.ReasoningEffort {
			t.Fatal("model selection lost during generation or retry")
		}
		if in.Write || in.Retain || in.Blind || in.Resume != "" || len(in.Command) != 0 || in.ID == "" || in.Root != root {
			t.Fatalf("unexpected invocation: %+v", in)
		}
		if !strings.Contains(in.Prompt, "prior-failure-reference") || !strings.Contains(in.Prompt, goal) || strings.Contains(in.Prompt, "private project notes") {
			t.Fatal("incorrect evidence or template scope")
		}
		if !strings.Contains(string(in.Schema), `"additionalProperties":false`) || strings.Contains(string(in.Schema), "command") {
			t.Fatal("draft schema allowed commands or unknown properties")
		}
	}
}

func TestBuiltinDesignAdaptation(t *testing.T) {
	templates := Templates()
	defaultDesign := generatedDesign(t, templates[0])
	docs := templates[1]
	docs.Model, docs.ReasoningEffort = "codex-fixture", "high"
	ex := &designFixture{replies: []string{defaultDesign}}
	request := DesignRequest{Goal: docs.Objective, Definition: &docs, Model: new("")}
	reset, err := Design(t.Context(), ex, t.TempDir(), request, "")
	if err != nil || reset.Model != "" || reset.ReasoningEffort != "" || ex.calls[0].Model != "" || ex.calls[0].ReasoningEffort != "" {
		t.Fatal("did not reset template to CLI defaults", err)
	}
	if !strings.Contains(ex.calls[0].Prompt, docs.Nodes[1].Prompt) {
		t.Fatal("lost the built-in worked example instructions")
	}
	audit := templates[2]
	readonly := template("Inspect quality", "Report issues", audit.Objective, "select", "verify", "review", "retrospective", "handoff")
	ex = &designFixture{replies: []string{defaultDesign, generatedDesign(t, readonly)}}
	out, err := Design(t.Context(), ex, t.TempDir(), DesignRequest{Goal: audit.Objective, Definition: &audit}, "")
	if err != nil || len(ex.calls) != 2 || !readOnlySeed(&out) {
		t.Fatalf("read-only seed gained a writer: %v", err)
	}
}

func TestDesignRejectsAuthorityAndMalformedResults(t *testing.T) {
	valid := generatedDesign(t, Templates()[0])
	for name, invalid := range map[string]string{
		"execute":           `{"authorize":true,` + valid[1:],
		"enable automation": `{"autoImprove":true,` + valid[1:],
		"grant categories":  `{"engineering":["P0"],` + valid[1:],
		"change model":      `{"model":"different",` + valid[1:],
		"change effort":     `{"reasoningEffort":"low",` + valid[1:],
		"arbitrary command": strings.Replace(valid, `"kind":"work"`, `"kind":"work","command":["sh"]`, 1),
		"unbounded":         strings.Replace(valid, `"iterations":1`, `"iterations":9999`, 1),
		"incorrect context": strings.Replace(valid, `"context":"verification"`, `"context":"fresh"`, 1),
		"duplicate":         `{"name":"extra",` + valid[1:],
		"missing field":     strings.Replace(valid, `"approval":false,`, "", 1),
		"wrong type":        strings.Replace(valid, `"approval":false`, `"approval":"false"`, 1),
		"null":              strings.Replace(valid, `"approval":false`, `"approval":null`, 1),
	} {
		t.Run(name, func(t *testing.T) {
			ex := &designFixture{replies: []string{invalid, invalid, valid}}
			out, err := Design(t.Context(), ex, t.TempDir(), DesignRequest{Goal: "Improve coverage"}, "")
			if err == nil || len(ex.calls) != 2 || len(out.Nodes) > 0 {
				t.Fatalf("generation was not bounded and fail-closed: %v", err)
			}
		})
	}
	ex := &designFixture{err: context.Canceled}
	_, err := Design(t.Context(), ex, t.TempDir(), DesignRequest{Goal: "Improve coverage"}, "")
	if !errors.Is(err, context.Canceled) || len(ex.calls) != 1 {
		t.Fatal("unexpected retry of an interrupted design")
	}
}

func TestFocusedPromptAssistance(t *testing.T) {
	d := Templates()[0]
	d.Model, d.ReasoningEffort = "test-model", "high"
	n := &d.Nodes[1]
	n.Approval, n.Timeout, n.Tools = true, 75, []string{"python3"}
	ex := &designFixture{replies: []string{`{"name":"Regression cases","prompt":"Add a negative case.","inputs":["cases.py"],"outputs":["cases.py"],"criteria":"Include zero."}`}}
	before := compact(d)
	request := DesignRequest{Goal: d.Objective, Definition: &d, NodeID: n.ID, Feedback: "Protect the zero case"}
	out, err := Design(t.Context(), ex, t.TempDir(), request, "Failed twice")
	if err != nil || before != compact(d) || !strings.Contains(ex.calls[0].Prompt, "Failed twice") || ex.calls[0].Model != d.Model || ex.calls[0].ReasoningEffort != d.ReasoningEffort {
		t.Fatalf("invalid assistance: %v", err)
	}
	n.Name, n.Prompt, n.Criteria = "Regression cases", "Add a negative case.", "Include zero."
	n.Inputs, n.Outputs = []string{"cases.py"}, []string{"cases.py"}
	if !reflect.DeepEqual(out, d) {
		t.Fatal("assistance modified an unrelated field or stage")
	}
}

func TestModelSelectionBeforeDesign(t *testing.T) {
	d := CycleTemplate()
	d.Model = "--config"
	ex := new(designFixture)
	for _, in := range []DesignRequest{
		{Goal: d.Objective, Model: new("--config")},
		{Goal: d.Objective, Cycle: true, ReasoningEffort: new("invalid")},
		{Goal: d.Objective, Definition: &d, NodeID: d.Nodes[0].ID},
	} {
		if _, err := Design(t.Context(), ex, t.TempDir(), in, ""); err == nil || len(ex.calls) != 0 {
			t.Fatal("invalid selection reached the provider")
		}
	}
}
