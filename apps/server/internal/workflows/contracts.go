package workflows

import (
	"encoding/json/v2"
	"errors"
	"maps"
	"slices"
	"strings"
)

// Use the same closed object contract for Codex and local validation.
// Decoding into a Go struct alone would accept missing fields and null
// strings, both of which are unsafe for a completion receipt.
type contract struct {
	Type       any                 `json:"type"`
	Properties map[string]contract `json:"properties,omitempty"`
	Required   []string            `json:"required,omitempty"`
	Additional *bool               `json:"additionalProperties,omitempty"`
	Items      *contract           `json:"items,omitempty"`
	Enum       []string            `json:"enum,omitempty"`
}

var (
	textField   = contract{Type: "string"}
	numberField = contract{Type: "integer"}
	stringList  = arrayOf(textField)
)

func oneOf(values ...string) contract {
	return contract{Type: "string", Enum: values}
}

func arrayOf(items contract) contract {
	return contract{Type: "array", Items: &items}
}

func object(fields map[string]contract) contract {
	return contract{Type: "object", Properties: fields, Required: slices.Sorted(maps.Keys(fields)), Additional: new(bool)}
}

func (s contract) schema() []byte {
	data, _ := json.Marshal(s, json.Deterministic(true))
	return data
}

func (s contract) matches(v any) bool {
	if v == nil {
		types, nullable := s.Type.([]string)
		return nullable && slices.Contains(types, "null")
	}
	if s.Properties != nil {
		fields, ok := v.(map[string]any)
		if !ok || len(fields) != len(s.Required) {
			return false
		}
		for key, field := range s.Properties {
			child, present := fields[key]
			if !present || !field.matches(child) {
				return false
			}
		}
	} else if s.Items != nil {
		list, ok := v.([]any)
		if !ok || slices.ContainsFunc(list, func(item any) bool { return !s.Items.matches(item) }) {
			return false
		}
	} else if len(s.Enum) > 0 {
		value, ok := v.(string)
		return ok && slices.Contains(s.Enum, value)
	}
	// Scalar types and integer ranges are checked by the typed decode.
	return true
}

func (s contract) decode(data []byte, out any) bool {
	var value any
	return len(data) <= 128<<10 && json.Unmarshal(data, &value) == nil && s.matches(value) &&
		json.Unmarshal(data, out, json.RejectUnknownMembers(true)) == nil
}

func tracksCases(n Node) bool {
	return n.ReworkTo != "" && (n.Kind == "verify" || n.Kind == "review")
}

func resultContract(n Node, budgeted bool) contract {
	proposal := object(map[string]contract{
		"nodeId": textField, "prompt": textField, "reason": textField, "evidence": textField,
	})
	proposal.Type = []string{"object", "null"}
	finding := map[string]contract{
		"severity": oneOf("high", "medium", "low", "P0", "P1", "P2", "Deferred"),
		"evidence": textField, "uncertainty": textField, "action": textField, "output": textField,
	}
	if budgeted && tracksCases(n) {
		finding["caseId"] = textField
	}
	outcome := oneOf("pass", "fail", "input", "stop")
	if budgeted && n.Kind == "next" {
		outcome.Enum = append(outcome.Enum, "defer")
	}
	return object(map[string]contract{
		"outcome": outcome, "summary": textField,
		"objective": textField, "rationale": textField, "next": textField,
		"artifacts": stringList, "findings": arrayOf(object(finding)), "proposal": proposal,
	})
}

func ResultSchema() []byte {
	return resultContract(Node{}, false).schema()
}

// ParseResult verifies the agent's claim only. Process exit, independent
// commands, baselines and artifact digests are enforced by the run engine.
func ParseResult(node Node, data []byte) (Result, error) {
	return parseResult(node, data, false)
}

func parseResult(node Node, data []byte, budgeted bool) (Result, error) {
	var r Result
	if !resultContract(node, budgeted).decode(data, &r) {
		return Result{}, errors.New("Codex returned a missing, malformed or incomplete workflow result")
	}
	switch {
	case !validText(r.Summary, 8192, true):
		return Result{}, errors.New("The result summary is missing, oversized or contains potential credentials")
	case !validText(r.Objective, 2048, false):
		return Result{}, errors.New("The result objective is oversized or contains potential credentials")
	case !validText(r.Rationale, 4096, false):
		return Result{}, errors.New("The result rationale is oversized or contains potential credentials")
	case !validText(r.Next, 16<<10, false):
		return Result{}, errors.New("The result next prompt is oversized or contains potential credentials")
	case !validList(r.Artifacts, 32, validMaterial):
		return Result{}, errors.New("The result artifacts list contains invalid, duplicate or sensitive paths")
	case len(r.Findings) > 16:
		return Result{}, errors.New("The result exceeds the 16 finding limit")
	}
	if r.Outcome == "stop" && node.Kind != "select" && node.Kind != "next" {
		return Result{}, errors.New("Only objective selection can conclude that no work remains")
	}
	if r.Outcome == "pass" || r.Outcome == "defer" {
		if (node.Kind == "select" || node.Kind == "next") && (strings.TrimSpace(r.Objective) == "" || strings.TrimSpace(r.Rationale) == "") {
			return Result{}, errors.New("Objective selection omitted the objective or rationale")
		}
		if node.Kind == "commit" && !singleLine(r.Summary, 512) {
			return Result{}, errors.New("Provide a single commit subject of at most 512 bytes")
		}
		if node.Kind == "handoff" && strings.TrimSpace(r.Next) == "" {
			return Result{}, errors.New("The handoff is missing next steps")
		}
	}
	if node.Context == "blind" && len(r.Artifacts) != 0 {
		return Result{}, errors.New("A blind review cannot claim project artifacts")
	}
	if (node.Kind == "review" || node.Kind == "verify") && r.Outcome == "fail" && len(r.Findings) == 0 {
		return Result{}, errors.New("A failed review or verification must identify a concrete finding")
	}
	for _, f := range r.Findings {
		if budgeted && tracksCases(node) && (!nodeIDPattern.MatchString(f.CaseID) || credentialPattern.MatchString(f.CaseID)) {
			return Result{}, errors.New("Each check finding needs a short stable case ID using letters, digits, underscores or dashes")
		}
		if !validText(f.Uncertainty, 1024, true) || !validText(f.Evidence, 2048, true) ||
			!validText(f.Action, 2048, true) || !validText(f.Output, 1024, true) {
			return Result{}, errors.New("Each finding needs specific evidence, uncertainty, action and affected output without credentials")
		}
		engineering := priority(f.Severity) || f.Severity == "Deferred"
		if (node.Kind == "retrospective") != engineering || ((r.Outcome == "pass" || r.Outcome == "defer") && f.Severity == "high") {
			return Result{}, errors.New("The severity conflicts with the node responsibility or review outcome")
		}
	}
	if p := r.Proposal; p != nil {
		if node.Kind != "retrospective" || r.Outcome != "pass" || !nodeIDPattern.MatchString(p.NodeID) ||
			!validText(p.Prompt, 16<<10, true) || !validText(p.Reason, 2047, true) || !validText(p.Evidence, 2048, true) {
			return Result{}, errors.New("Only a successful retrospective can propose an evidence-backed prompt change")
		}
	}
	return r, nil
}
