package workflows

import (
	"errors"
	"fmt"
	"slices"
	"strings"
)

func templateNode(kind string) Node {
	n := Node{ID: kind, Kind: kind, Context: "fresh", Timeout: 300, Inputs: []string{}, Outputs: []string{}, Tools: []string{}, Command: []string{}}
	switch kind {
	case "select":
		n.Name = "Choose the next objective"
		n.Prompt = "Compare existing outcomes, open issues in the last handoff and available verification. Choose one valuable, bounded improvement."
		n.Criteria = "Explain why this is useful now, what must stay compatible and how success can be checked."
	case "work":
		n.Name, n.Timeout = "Produce the change", 900
		n.Prompt = "Implement only the selected improvement. Respect existing conventions, preserve public behavior and add appropriate regression coverage."
		n.Criteria = "List the affected deliverables and evidence that distinguishes the change from existing behavior."
	case "verify":
		n.Name, n.Context = "Verify the result", "verification"
		n.Prompt = "Inspect the actual outputs against the chosen objective and compatibility requirements. Trace representative success and failure cases."
		n.Criteria = "Cite specific evidence. Report any gaps or unsupported claims."
	case "review":
		n.Name, n.Context = "Review independently", "independent"
		n.Prompt = "Approach the result as a new consumer. Look for concrete regressions and overlooked edge cases."
		n.Criteria = "Report reproducible problems with affected outputs, evidence, uncertainty and a recommended correction."
	case "retrospective":
		n.Name, n.Context = "Evaluate the process", "independent"
		n.Prompt = "Review verification, recurring friction and duplication. Identify useful project improvements separately from workflow prompt changes."
		n.Criteria = "Justify improvements with evidence. Report no changes if the process is adequate."
	case "improve":
		n.Name = "Improve engineering practice"
		n.Prompt = "Resolve the most consequential authorized engineering finding. Keep the change small enough to validate independently."
		n.Criteria = "Reference the original finding and the reusable benefit."
	case "handoff":
		n.Name = "Prepare the next context"
		n.Prompt = "Summarize the actual outcome, protected behavior, limitations, lessons and relevant project documents. Recommend the next independent step."
		n.Criteria = "Give verifiable references, compatibility notes and a concrete next action."
	}
	return n
}

func template(name, description, goal string, kinds ...string) Definition {
	d := Definition{
		Name: name, Description: description, Objective: goal,
		Limits: Limits{Iterations: 1, Seconds: 3600, Failures: 4, Consecutive: 2, Rework: 1},
		Tasks:  []string{}, Engineering: []string{},
	}
	writer := ""
	for _, kind := range kinds {
		n := templateNode(kind)
		switch kind {
		case "work", "improve":
			writer = n.ID
		case "verify", "review":
			n.ReworkTo = writer
		case "retrospective":
			writer = ""
		}
		d.Nodes = append(d.Nodes, n)
	}
	return d
}

// Templates returns independent drafts. No project, executable command,
// prior run or Git authorization is embedded in a template.
func Templates() []Definition {
	development := template("Continuous development", "Select, produce and independently check one compatible improvement per iteration.",
		"Improve the project incrementally while protecting existing behavior.", "select", "work", "verify", "review", "retrospective", "handoff")
	docs := template("Documentation", "Produce and verify one worked example. Add a trusted build or example check where available.",
		"Make a difficult first task reproducible from the project documentation.", "select", "work", "verify", "retrospective", "handoff")
	docs.Nodes[1].Name = "Write a worked example"
	docs.Nodes[1].Prompt = "Write a minimal walkthrough using current public interfaces. Include prerequisites, expected results and troubleshooting. Change documentation only."
	docs.Nodes[2].Prompt = "Follow each documented step as a newcomer. Check all names, defaults, paths, outputs and cross-references against the project."
	audit := template("Quality audit", "Read-only assessment of one risk. Deliver actionable findings without changing the project.",
		"Find a concrete reliability risk and identify a maintainable regression check.", "select", "review", "retrospective", "handoff")
	audit.Nodes[1].Prompt = "Trace the selected risk to a user-visible consequence. Isolate the triggering condition and propose a test that would distinguish a fix."
	return []Definition{development, docs, audit, CycleTemplate()}
}

// Portable keeps the method of a validated definition. Even custom labels,
// paths, IDs and free-form instructions may identify the source project.
// Replace a privileged command with an explicit, gated verification reminder.
func Portable(d Definition) Definition {
	if d.Cycle {
		out := CycleTemplate()
		out.Model, out.ReasoningEffort = d.Model, d.ReasoningEffort
		out.Engineering = []string{}
		out.Limits.Iterations = 1
		out.Description = "Review project scope and engineering permissions. Supply trusted checks for this project."
		for i := range out.Nodes {
			for _, n := range d.Nodes {
				if n.ID == out.Nodes[i].ID || n.ID == "test" && out.Nodes[i].ID == "verify" || n.ID == "retest" && out.Nodes[i].ID == "recheck" {
					out.Nodes[i].Approval = out.Nodes[i].Approval || n.Approval || n.Kind == "command"
				}
			}
		}
		return out
	}
	out := template("Reusable workflow", "Adapt these stages and add trusted commands for the target project. Any original command is now a verification stage requiring approval.",
		"Choose a useful improvement and verify the result.")
	out.Model, out.ReasoningEffort = d.Model, d.ReasoningEffort
	ids := make(map[string]string)
	kinds := make([]string, 0, len(d.Nodes))
	for i, src := range d.Nodes {
		kind := src.Kind
		if kind == "command" {
			kind = "verify"
		}
		n := templateNode(kind)
		n.ID = fmt.Sprintf("stage-%d", i+1)
		n.From, n.ReworkTo = ids[src.From], ids[src.ReworkTo]
		n.Approval = src.Approval
		n.Context = src.Context
		switch {
		case src.Kind == "command":
			n.Approval, n.Context = true, "verification"
		case src.Context == "blind":
			n.Approval, n.Inputs = true, []string{"REPLACE-WITH-REVIEW-MATERIAL"}
			n.Prompt = "Describe what you observe, its likely purpose and any ambiguity."
		}
		ids[src.ID] = n.ID
		out.Nodes = append(out.Nodes, n)
		kinds = append(kinds, kind)
	}
	out.Description += " " + strings.Join(kinds, " → ")
	return out
}

// CycleTemplate is a fixed sequence. The first selection bootstraps the
// loop. Later rounds start with the topic chosen by the previous writer.
func CycleTemplate() Definition {
	d := template("Project cycle", "Choose a topic, implement it, check the outcome and consolidate project rules. Pass a complete prompt to a fresh context.",
		"Choose the most useful bounded improvement, preserve existing behavior and build on verified lessons.",
		"select", "work", "verify", "review", "retrospective", "improve", "verify", "commit", "next", "handoff")
	d.Cycle = true
	d.Engineering = []string{"P0", "P1"}
	// The launch dialog uses these as defaults for one shared budget.
	d.Limits = Limits{Iterations: 2, Seconds: 14400, Failures: 7, Consecutive: 2, Rework: 8}
	for i := range d.Nodes {
		n := &d.Nodes[i]
		n.Timeout = 600
		if i >= 5 && n.Kind != "verify" {
			n.Context, n.From = "continue", "work"
		}
		switch n.Kind {
		case "work":
			n.Timeout = 3600
		case "retrospective":
			n.Prompt = "Compare this round with prior lessons and existing project instructions. Identify durable rules worth consolidating, contradictions and obsolete guidance. Only report improvements justified by concrete evidence."
		case "improve":
			n.Timeout = 1200
			n.Name = "Refine rules"
			n.Prompt = "Integrate supported lessons into existing project documentation or tests. Reconcile earlier rules, remove duplication and keep one maintainable source of truth. Avoid a chronological activity log."
		case "verify":
			if n.ReworkTo == "improve" {
				n.ID, n.Name = "recheck", "Recheck the final state"
				n.Prompt = "Verify that the integrated guidance matches the implementation and all acceptance checks still hold. Inspect compatibility and concrete outputs after refinement."
			}
		case "commit":
			n.Name = "Local commit"
			n.Prompt = "Review the verified changes and return a concise, factual English commit subject in summary. AXV manages the local checkpoint."
			n.Criteria = "Summarize the actual change in one short line. Do not run Git writes."
		case "next":
			n.Name = "Next topic"
			n.Prompt = "Use this round's evidence and project priorities to choose the most valuable next improvement. Explain the expected benefit, why it is feasible now and what would demonstrate success."
			n.Criteria = "A distinct bounded objective with a concrete rationale, or a clear reason to stop."
		case "handoff":
			n.Name = "Write prompt"
			n.Prompt = "Write a complete stand-alone implementation prompt for the chosen next topic. Include relevant files, durable project rules, compatibility constraints, a suggested approach, required tests and acceptance criteria. Assume no access to this conversation."
			n.Criteria = "A new agent can start work immediately without choosing a topic again."
		}
	}
	return d
}

func validateCycle(d Definition) error {
	expected := CycleTemplate().Nodes
	if len(d.Nodes) == len(expected)+2 {
		test, retest := d.Nodes[2], d.Nodes[7]
		if test.Kind != "command" || test.ID != "test" || retest.Kind != "command" || retest.ID != "retest" || !slices.Equal(test.Command, retest.Command) {
			return errors.New("Use the same trusted check after implementation and refinement")
		}
		expected = slices.Insert(expected, 2, test)
		expected = slices.Insert(expected, 7, retest)
	}
	if len(d.Nodes) != len(expected) {
		return errors.New("Keep all stages in the fixed project cycle")
	}
	for i, n := range expected {
		got := d.Nodes[i]
		if got.ID != n.ID || got.Kind != n.Kind || got.Context != n.Context || got.From != n.From {
			return errors.New("Keep the project cycle order, responsibilities and context boundaries")
		}
	}
	return nil
}
