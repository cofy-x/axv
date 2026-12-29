package workflows

import (
	"slices"
	"strings"
	"testing"
)

func TestWorkflowMethodPortability(t *testing.T) {
	for _, d := range Templates() {
		if err := Validate(d); err != nil {
			t.Fatalf("template %q: %v", d.Name, err)
		}
	}
	d := Templates()[0]
	d.Limits.Iterations = 80
	d.Engineering = []string{"P1"}
	d.AutoImprove = true
	d.Name, d.Objective, d.Scope, d.Description = "private title", "private goal", "private scope", "private description"
	d.Tasks = []string{"private task"}
	n := &d.Nodes[1]
	n.Name, n.Prompt, n.Criteria = "private step", "private instructions", "private criteria"
	n.Inputs, n.Outputs, n.Tools = []string{"private.md"}, []string{"private.png"}, []string{"private-tool"}
	continued := Node{ID: "private-stage", Kind: "work", Name: "Continue", Context: "continue", From: n.ID, Timeout: 30, Prompt: "Refine the result"}
	command := Node{ID: "private-command", Kind: "command", Name: "Trusted check", Context: "fresh", Timeout: 15, Command: []string{"private-validator"}, ReworkTo: continued.ID}
	d.Nodes = slices.Insert(d.Nodes, 2, continued, command)
	d.Nodes[5].Context, d.Nodes[5].Inputs = "blind", []string{"private.png"}
	if err := Validate(d); err != nil {
		t.Fatal(err)
	}
	out := Portable(d)
	if err := Validate(out); err != nil {
		t.Fatal(err)
	}
	if out.AutoImprove || len(out.Engineering) > 0 || out.Limits.Iterations != 1 || strings.Contains(compact(out), "private") {
		t.Fatalf("portable method retained source data or authority: %s", compact(out))
	}
	if out.Nodes[2].From != out.Nodes[1].ID || out.Nodes[3].ReworkTo != out.Nodes[2].ID ||
		out.Nodes[3].Kind != "verify" || !out.Nodes[3].Approval || !out.Nodes[5].Approval {
		t.Fatal("lost continuation, rework or replacement review gate")
	}
	if compact(Portable(out)) != compact(out) {
		t.Fatal("export/import changed the portable method")
	}
}

func TestDefinitionGuards(t *testing.T) {
	for name, change := range map[string]func(*Definition){
		"model flag":                   func(d *Definition) { d.Model = "--config" },
		"model argument":               func(d *Definition) { d.Model = "test --oss" },
		"model path":                   func(d *Definition) { d.Model = "../model" },
		"model length":                 func(d *Definition) { d.Model = strings.Repeat("m", 129) },
		"model credential":             func(d *Definition) { d.Model = "sk-" + strings.Repeat("x", 30) },
		"invalid effort":               func(d *Definition) { d.ReasoningEffort = "arbitrary" },
		"effort config":                func(d *Definition) { d.ReasoningEffort = "high\nfoo=true" },
		"empty":                        func(d *Definition) { d.Nodes = nil },
		"duplicate identity":           func(d *Definition) { d.Nodes[2].ID = d.Nodes[1].ID },
		"bad limits":                   func(d *Definition) { d.Limits.Iterations = 0 },
		"unbounded rework":             func(d *Definition) { d.Limits.Rework = 99 },
		"unsupported privilege":        func(d *Definition) { d.Engineering = []string{"Deferred"} },
		"no work check":                func(d *Definition) { d.Nodes = d.Nodes[:2] },
		"writer runs arbitrary script": func(d *Definition) { d.Nodes[1].Command = []string{"sh", "script"} },
		"unknown capability":           func(d *Definition) { d.Nodes[1].Tools = []string{"./run.sh"} },
		"unknown role":                 func(d *Definition) { d.Nodes[1].Kind = "publish" },
		"invalid resume":               func(d *Definition) { d.Nodes[1].Context, d.Nodes[1].From = "continue", "select" },
		"reviewer shares thread":       func(d *Definition) { d.Nodes[3].Context, d.Nodes[3].From = "continue", "work" },
		"blind without materials":      func(d *Definition) { d.Nodes[3].Context = "blind" },
		"blind receives instructions": func(d *Definition) {
			d.Nodes[3].Context, d.Nodes[3].Inputs = "blind", []string{"sub/AGENTS.md"}
		},
		"path traversal":         func(d *Definition) { d.Nodes[3].Inputs = []string{"../private"} },
		"git metadata":           func(d *Definition) { d.Nodes[3].Inputs = []string{"repo/.git/HEAD"} },
		"credential file":        func(d *Definition) { d.Nodes[3].Inputs = []string{"private/.env.local"} },
		"literal credential":     func(d *Definition) { d.Nodes[1].Prompt = "Accept api_key=example-password" },
		"timeout":                func(d *Definition) { d.Nodes[1].Timeout = -1 },
		"extra handoff":          func(d *Definition) { d.Nodes[0].Kind = "handoff" },
		"improve without review": func(d *Definition) { d.Nodes[1].Kind = "improve" },
		"unchecked engineering": func(d *Definition) {
			d.Nodes = slices.Insert(d.Nodes, 5, templateNode("improve"))
		},
		"stale rework": func(d *Definition) {
			d.Nodes[3], d.Nodes[4] = d.Nodes[4], d.Nodes[3]
		},
	} {
		t.Run(name, func(t *testing.T) {
			d := Templates()[0]
			change(&d)
			if Validate(d) == nil {
				t.Fatal("unsafe or invalid workflow accepted")
			}
		})
	}
}
