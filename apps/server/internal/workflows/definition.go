package workflows

import (
	"errors"
	"fmt"
	"path"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/cofy-x/axv/apps/server/internal/workflows/internal/localgit"
)

var (
	nodeIDPattern = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,64}$`)
	toolPattern   = regexp.MustCompile(`^[a-zA-Z0-9_][a-zA-Z0-9_.+-]{0,127}$`)
	modelPattern  = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$`)
	// Reject recognizable credentials before retaining a prompt or model output.
	// Free-form text still needs the owner's review before use or export.
	credentialPattern = localgit.CredentialPattern
)

func validMaterial(name string) bool { return localgit.ValidMaterial(name) }

func singleLine(value string, limit int) bool {
	return strings.IndexFunc(value, unicode.IsControl) < 0 && validText(value, limit, true)
}

func validText(value string, limit int, required bool) bool {
	return len(value) <= limit && utf8.ValidString(value) && (!required || strings.TrimSpace(value) != "") &&
		strings.IndexFunc(value, func(r rune) bool {
			return unicode.IsControl(r) && r != '\t' && r != '\r' && r != '\n'
		}) < 0 && !credentialPattern.MatchString(value)
}

func validList(values []string, limit int, valid func(string) bool) bool {
	if len(values) > limit {
		return false
	}
	seen := make(map[string]bool, len(values))
	for _, v := range values {
		if !valid(v) || seen[v] {
			return false
		}
		seen[v] = true
	}
	return true
}

func priority(value string) bool {
	return value == "P0" || value == "P1" || value == "P2"
}

func validEffort(value string) bool {
	switch value {
	case "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent":
		return true
	}
	return false
}

// A local catalog is advisory. Older saved workflows and new provider models
// remain usable even when the catalog is missing or out of date.
func validateModel(model, effort string) error {
	if model != "" && (!modelPattern.MatchString(model) || credentialPattern.MatchString(model)) {
		return errors.New("Use a Codex model ID up to 128 characters starting with a letter or number, with only letters, numbers, periods, underscores or dashes")
	}
	if effort != "" && !validEffort(effort) {
		return errors.New("Choose a supported Codex reasoning effort or leave it at the default")
	}
	return nil
}

// Validate checks both manually edited and generated workflows. A review cannot
// stand in for the independent verification required after the final write.
func Validate(d Definition) error {
	if err := validateModel(d.Model, d.ReasoningEffort); err != nil {
		return err
	}
	if !singleLine(d.Name, 128) || !validText(d.Objective, 8192, true) || !validText(d.Scope, 8192, false) || !validText(d.Description, 8192, false) {
		return errors.New("Provide a workflow name and objective. Use up to 128 bytes for the name and 8 KiB for each text field. Remove credentials")
	}
	if len(d.Tasks) > 100 || slices.ContainsFunc(d.Tasks, func(v string) bool { return !validText(v, 1024, true) }) {
		return errors.New("Provide up to 100 nonempty tasks of at most 1 KiB each, without credentials")
	}
	if !validList(d.Engineering, 3, priority) {
		return errors.New("Engineering permissions must use distinct P0, P1 or P2 priorities")
	}
	l := d.Limits
	maxRework := 10
	if d.Cycle {
		maxRework = 100
	}
	if l.Iterations < 1 || l.Iterations > 100 || l.Seconds < 1 || l.Seconds > 2592000 ||
		l.Failures < 1 || l.Failures > 100 || l.Consecutive < 1 || l.Consecutive > 100 || l.Rework < 0 || l.Rework > maxRework {
		return fmt.Errorf("Use 1–100 iterations, 1–2592000 seconds, 1–100 failures and 0–%d rework cycles", maxRework)
	}
	if len(d.Nodes) == 0 || len(d.Nodes) > 24 {
		return errors.New("A workflow needs 1–24 nodes")
	}
	if d.Cycle {
		if err := validateCycle(d); err != nil {
			return err
		}
	} else if d.LocalCommit || slices.ContainsFunc(d.Nodes, func(n Node) bool { return n.Kind == "next" || n.Kind == "commit" }) {
		return errors.New("Local commits and next-topic selection require the complete project cycle")
	}
	earlier := map[string]string{}
	writers := map[string]bool{}
	retrospective, pending := false, false
	for i, n := range d.Nodes {
		if earlier[n.ID] != "" || !nodeIDPattern.MatchString(n.ID) || !singleLine(n.Name, 128) {
			return fmt.Errorf("Node %d needs a unique alphanumeric ID (up to 64 characters, dash and underscore allowed) and a name up to 128 bytes", i+1)
		}
		if err := validateNode(n, earlier, d.Cycle); err != nil {
			return fmt.Errorf("Node %d: %w", i+1, err)
		}
		if n.ReworkTo != "" && (!writers[n.ReworkTo] || (n.Kind != "verify" && n.Kind != "review" && n.Kind != "command")) {
			return fmt.Errorf("Node %d can only route failed verification, review or command checks to an earlier writer in this retrospective phase", i+1)
		}
		switch n.Kind {
		case "select":
			if i != 0 {
				return errors.New("Place objective selection first")
			}
		case "handoff":
			if i != len(d.Nodes)-1 {
				return errors.New("Place the handoff last")
			}
		case "retrospective":
			retrospective = true
			clear(writers)
		case "work", "improve":
			if n.Kind == "improve" && !retrospective {
				return errors.New("Place engineering improvement after a retrospective")
			}
			pending, writers[n.ID] = true, true
		case "verify", "command":
			pending = false
		}
		earlier[n.ID] = n.Kind
	}
	if pending {
		return errors.New("Add a verification or trusted command node after the final project change")
	}
	return nil
}

func validateNode(n Node, earlier map[string]string, cycle bool) error {
	if n.Timeout < 1 || n.Timeout > 86400 || n.Retries < 0 || n.Retries > 10 {
		return errors.New("use 1–86400 seconds and 0–10 retries")
	}
	if !validText(n.Prompt, 16<<10, n.Kind != "command") || !validText(n.Criteria, 4<<10, false) {
		return errors.New("supply a prompt up to 16 KiB and criteria up to 4 KiB without credentials")
	}
	if !validList(n.Inputs, 32, validMaterial) || !validList(n.Outputs, 32, validMaterial) {
		return errors.New("use up to 32 distinct project-relative files per list, excluding credentials and Git metadata")
	}
	if !validList(n.Tools, 16, toolPattern.MatchString) {
		return errors.New("use up to 16 distinct executable names without paths")
	}
	if (n.Kind == "command") != (len(n.Command) > 0) || len(n.Command) > 32 ||
		slices.ContainsFunc(n.Command, func(v string) bool { return !singleLine(v, 1024) }) {
		return errors.New("only command nodes take a command, with 1–32 nonempty arguments up to 1 KiB each and no credentials")
	}
	if n.Context != "continue" && n.From != "" {
		return errors.New("only a continuation can reference a previous context")
	}
	switch n.Kind {
	case "commit", "next", "improve", "handoff":
		if cycle {
			if n.Context != "continue" || n.From != "work" || earlier[n.From] != "work" {
				return errors.New("continue the current implementation context")
			}
			break
		}
		fallthrough
	case "select", "command":
		if n.Context != "fresh" {
			return errors.New("this stage requires a fresh context")
		}
	case "work":
		if n.Context != "fresh" && !(n.Context == "continue" && earlier[n.From] == "work") {
			return errors.New("start fresh or continue an earlier work node")
		}
	case "verify":
		if n.Context != "verification" {
			return errors.New("use a verification context")
		}
	case "review":
		if n.Context != "independent" && n.Context != "blind" {
			return errors.New("use independent or blind review")
		}
		if n.Context == "blind" && (len(n.Inputs) == 0 || len(n.Outputs) != 0 || len(n.Tools) != 0) {
			return errors.New("blind review needs selected input files and cannot request tools or project outputs")
		}
		if n.Context == "blind" && slices.ContainsFunc(n.Inputs, func(file string) bool {
			return strings.EqualFold(path.Base(file), "AGENTS.md") || strings.EqualFold(path.Base(file), "AGENTS.override.md")
		}) {
			return errors.New("exclude project instructions from blind review materials")
		}
	case "retrospective":
		if n.Context != "independent" && n.Context != "fresh" {
			return errors.New("use an independent or fresh context")
		}
	default:
		return errors.New("unsupported responsibility")
	}
	return nil
}
