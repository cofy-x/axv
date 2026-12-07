package reviewmodel

import (
	"bytes"
	"encoding/json"
	"io"
	"path"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/cofy-x/axv/apps/server/internal/compute"
)

const DefaultReviewVMName = "Default review VM"

var (
	TestProfileID     = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$`)
	ReviewVMHostID    = regexp.MustCompile(`^host-[a-f0-9]{32}$`)
	ReviewVMProjectID = regexp.MustCompile(`^project-[a-f0-9]{32}$`)
)

type TestProfile struct {
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	EntryPath string   `json:"entryPath"`
	Command   []string `json:"command"`
	AppliesTo []string `json:"appliesTo,omitempty"`
}

func (p *TestProfile) UnmarshalJSON(data []byte) error {
	return DecodeFields(data, map[string]any{"id": &p.ID, "name": &p.Name, "entryPath": &p.EntryPath, "command": &p.Command, "appliesTo": &p.AppliesTo}, "appliesTo")
}

// Command is a trusted operator-selected interpreter prefix. The confirmed
// assertion is a single final argument, without interpolation or tokenization.
type ComparisonRuntime struct {
	ID      string   `json:"id"`
	Name    string   `json:"name"`
	Command []string `json:"command"`
}

func (r *ComparisonRuntime) UnmarshalJSON(data []byte) error {
	return DecodeFields(data, map[string]any{"id": &r.ID, "name": &r.Name, "command": &r.Command})
}

type ComparisonScenario struct {
	ID                 string `json:"id"`
	Name               string `json:"name"`
	Path               string `json:"path"`
	Title              string `json:"title"`
	Side               string `json:"side"`
	SourceComparisonID string `json:"sourceComparisonId"`
}

type ApprovedScenario struct {
	ComparisonScenario
	MatchKey string
	Source   CandidateComparison
}

type ReviewVMTarget struct {
	Name      string `json:"name"`
	HostID    string `json:"hostId"`
	MachineID string `json:"machineId"`
	ProjectID string `json:"projectId"`
}

func (target *ReviewVMTarget) UnmarshalJSON(data []byte) error {
	return DecodeFields(data, map[string]any{
		"name": &target.Name, "hostId": &target.HostID, "machineId": &target.MachineID, "projectId": &target.ProjectID,
	})
}

func (target ReviewVMTarget) Valid() bool {
	return target.Name != "" && len(target.Name) <= 80 && strings.TrimSpace(target.Name) == target.Name &&
		strings.IndexFunc(target.Name, unicode.IsControl) < 0 &&
		ReviewVMHostID.MatchString(target.HostID) && compute.IsMachineID(target.MachineID) && ReviewVMProjectID.MatchString(target.ProjectID)
}

type ReviewVMEnvironment struct {
	Name       string `json:"name"`
	Configured bool   `json:"configured"`
	Source     string `json:"source,omitempty"`
	HostID     string `json:"hostId,omitempty"`
	MachineID  string `json:"machineId,omitempty"`
	ProjectID  string `json:"projectId,omitempty"`
}

type ReviewVMReadiness struct {
	Status  string `json:"status"`
	Message string `json:"message"`
}

// The policy is both user configuration and a durable execution recipe.
// A misspelled command field must not silently disable verification.
func (p *RepositoryPolicy) UnmarshalJSON(data []byte) error {
	return DecodeFields(data, map[string]any{"rules": &p.Rules, "testCommand": &p.TestCommand, "testProfiles": &p.TestProfiles,
		"comparisonRuntimes": &p.ComparisonRuntimes, "autoCandidateValidation": &p.AutoCandidateValidation,
		"comparisonScenarios": &p.ComparisonScenarios}, "testProfiles", "comparisonRuntimes", "autoCandidateValidation", "comparisonScenarios")
}

func DecodeFields(data []byte, fields map[string]any, optional ...string) error {
	decoder := json.NewDecoder(bytes.NewReader(data))
	if token, err := decoder.Token(); err != nil || token != json.Delim('{') {
		return ErrInvalid
	}
	for decoder.More() {
		key, err := decoder.Token()
		name, ok := key.(string)
		if err != nil || !ok || fields[name] == nil {
			return ErrInvalid
		}
		var value json.RawMessage
		if decoder.Decode(&value) != nil || string(value) == "null" || json.Unmarshal(value, fields[name]) != nil {
			return ErrInvalid
		}
		delete(fields, name)
	}
	for _, key := range optional {
		delete(fields, key)
	}
	if token, err := decoder.Token(); err != nil || token != json.Delim('}') || len(fields) != 0 {
		return ErrInvalid
	}
	if _, err := decoder.Token(); err != io.EOF {
		return ErrInvalid
	}
	return nil
}

func (r RetryRequest) Valid() bool {
	target := Target{Repository: r.Repository, Number: r.Number, BaseSHA: r.BaseSHA, HeadSHA: r.HeadSHA}
	return r.Revision > 0 && target.Valid()
}

func (r ReviewPRRequest) Valid() bool {
	return ValidRepository(r.Repository) && r.Number > 0 && r.Revision > 0
}

func (c Config) Normalized() (Config, error) {
	if c.Repositories == nil || c.PublishRepositories == nil || len(c.Repositories) > 100 || len(c.PublishRepositories) != 0 ||
		c.IntervalMinutes < 1 || c.IntervalMinutes > 1440 || c.DailyLimit < 1 || c.DailyLimit > 1000 {
		return Config{}, ErrInvalid
	}
	repositories := make([]string, 0, len(c.Repositories))
	watched := make(map[string]string, len(c.Repositories))
	for _, value := range c.Repositories {
		repo := strings.TrimSpace(value)
		if !ValidRepository(repo) {
			return Config{}, ErrInvalid
		}
		key := strings.ToLower(repo)
		if _, exists := watched[key]; !exists {
			repositories = append(repositories, repo)
			watched[key] = repo
		}
	}
	policies := make(map[string]RepositoryPolicy, len(c.RepositoryPolicies))
	for key, policy := range c.RepositoryPolicies {
		name, ok := watched[strings.ToLower(key)]
		if !ok || !policy.Valid() {
			return Config{}, ErrInvalid
		}
		if _, duplicate := policies[name]; duplicate {
			return Config{}, ErrInvalid
		}
		policy.Rules = strings.TrimSpace(policy.Rules)
		policy.TestProfiles = NormalizeTestProfiles(policy.TestProfiles)
		// Approved scenarios belong to the connected account and are managed by
		// their own admission path. Settings only accept the opt-in switch.
		policy.ComparisonScenarios = nil
		if policy.TestCommand == nil {
			policy.TestCommand = []string{}
		}
		policies[name] = policy
	}
	vmTargets := make(map[string]ReviewVMTarget, len(c.RepositoryVMTargets))
	for key, target := range c.RepositoryVMTargets {
		name, ok := watched[strings.ToLower(key)]
		if !ok || !target.Valid() {
			return Config{}, ErrInvalid
		}
		if _, duplicate := vmTargets[name]; duplicate {
			return Config{}, ErrInvalid
		}
		vmTargets[name] = target
	}
	c.RepositoryPolicies = policies
	if len(vmTargets) > 0 {
		c.RepositoryVMTargets = vmTargets
	} else {
		c.RepositoryVMTargets = nil
	}
	c.Repositories = repositories
	return c, nil
}

func (c Config) Watches(repository string) bool {
	return HasRepository(c.Repositories, repository)
}

func (c Config) HoldsOutsideReview(job Job) bool {
	return c.WatchOnly && job.Status == "queued" && !job.ManualReview && !c.Watches(job.Repository)
}

func DescribeReviewQueue(job *Job, config Config) {
	if config.HoldsOutsideReview(*job) {
		job.QueueReason = "Waiting: outside watched repositories"
	}
}

func HasRepository(repositories []string, repository string) bool {
	for _, watched := range repositories {
		if strings.EqualFold(watched, repository) {
			return true
		}
	}
	return false
}

func (p RepositoryPolicy) Valid() bool {
	if len(p.Rules) > 4096 || strings.IndexFunc(p.Rules, func(r rune) bool { return unicode.IsControl(r) && r != '\n' && r != '\t' && r != '\r' }) >= 0 || !ValidTestCommand(p.TestCommand) {
		return false
	}
	return ValidTestProfiles(p.TestProfiles) && ValidComparisonRuntimes(p.ComparisonRuntimes)
}

func (c Config) Policy(repository string) RepositoryPolicy {
	for name, policy := range c.RepositoryPolicies {
		if strings.EqualFold(name, repository) {
			return policy
		}
	}
	return RepositoryPolicy{TestCommand: []string{}}
}

func (j Job) CanRetryReview() bool {
	return j.Status == "failed" || j.Status == "stale" || (j.Evidence == nil && (j.Status == "analyzed" || j.Status == "clean"))
}

func ValidTestCommand(argv []string) bool {
	if len(argv) > 32 {
		return false
	}
	for _, arg := range argv {
		if strings.TrimSpace(arg) == "" || len(arg) > 512 || strings.IndexFunc(arg, unicode.IsControl) >= 0 {
			return false
		}
	}
	return true
}

func ValidTestProfiles(profiles []TestProfile) bool {
	if len(profiles) > 8 {
		return false
	}
	seen := map[string]bool{}
	for _, p := range profiles {
		name := strings.TrimSpace(p.Name)
		if !TestProfileID.MatchString(p.ID) || seen[p.ID] || name == "" || len(name) > 80 || strings.IndexFunc(p.Name, unicode.IsControl) >= 0 ||
			!ValidTestPath(p.EntryPath) || len(p.Command) == 0 || !ValidTestCommand(p.Command) || len(p.AppliesTo) > 16 {
			return false
		}
		seen[p.ID] = true
		for _, scope := range p.AppliesTo {
			if !ValidTestPath(strings.TrimSuffix(scope, "/")) {
				return false
			}
		}
	}
	return true
}

func NormalizeTestProfiles(profiles []TestProfile) []TestProfile {
	out := slices.Clone(profiles)
	for i, p := range out {
		out[i].Name = strings.TrimSpace(p.Name)
		out[i].AppliesTo = slices.Clone(p.AppliesTo)
		for j, scope := range p.AppliesTo {
			out[i].AppliesTo[j] = strings.TrimSuffix(scope, "/")
		}
	}
	return out
}

func UsesChangedPaths(policy RepositoryPolicy) bool {
	return slices.ContainsFunc(policy.TestProfiles, func(p TestProfile) bool { return len(p.AppliesTo) > 0 })
}

// LegacyTestEntry infers only a direct repository script invocation for unguarded commands.
func LegacyTestEntry(argv []string) string {
	if len(argv) == 0 {
		return ""
	}
	p := ""
	if strings.HasPrefix(argv[0], "./") {
		p = argv[0]
	} else if len(argv) >= 2 {
		switch argv[0] {
		case "python", "python3":
			if path.Ext(argv[1]) == ".py" {
				p = argv[1]
			}
		case "bash", "sh":
			if ext := path.Ext(argv[1]); ext == ".sh" || ext == ".bash" {
				p = argv[1]
			}
		case "node":
			if ext := path.Ext(argv[1]); ext == ".js" || ext == ".cjs" || ext == ".mjs" {
				p = argv[1]
			}
		}
		if strings.HasPrefix(p, "-") || !strings.Contains(p, "/") {
			return ""
		}
	}
	p = strings.TrimPrefix(p, "./")
	if ValidTestPath(p) {
		return p
	}
	return ""
}

func NewTestAttempt(policy RepositoryPolicy, testID, baseSHA string, number int, now time.Time) (VMTestAttempt, error) {
	a := VMTestAttempt{Attempt: number, Status: "queued", UpdatedAt: now.UTC(), Selection: "automatic"}
	if len(policy.TestProfiles) > 0 {
		a.SelectionBaseSHA = baseSHA
	}
	if testID != "" {
		for _, p := range policy.TestProfiles {
			if p.ID == testID {
				a.Selection = "manual"
				a.PlanHash = ReviewDigest(p)
				a.TestID, a.TestName, a.EntryPath, a.Command = p.ID, p.Name, p.EntryPath, p.Command
				return a, nil
			}
		}
		return a, ErrRetryStale
	}
	if len(policy.TestProfiles) > 0 {
		a.PlanHash = ReviewDigest(policy.TestProfiles)
		return a, nil
	}
	if len(policy.TestCommand) == 0 {
		return a, ErrRetryStale
	}
	a.Command = policy.TestCommand
	a.EntryPath = LegacyTestEntry(a.Command)
	return a, nil
}

func (a VMTestAttempt) MatchesPolicy(policy RepositoryPolicy, command []string) bool {
	if a.PlanHash == "" {
		return len(policy.TestProfiles) == 0 && slices.Equal(command, policy.TestCommand)
	}
	if a.Selection == "manual" {
		for _, p := range policy.TestProfiles {
			if p.ID == a.TestID {
				return a.PlanHash == ReviewDigest(p)
			}
		}
		return false
	}
	return a.PlanHash == ReviewDigest(policy.TestProfiles)
}

func MatchedTestScope(scopes, changes []string) string {
	for _, scope := range scopes {
		for _, changed := range changes {
			if changed == scope || strings.HasPrefix(changed, scope+"/") {
				return scope
			}
		}
	}
	return ""
}

func ValidComparisonRuntimes(runtimes []ComparisonRuntime) bool {
	if len(runtimes) > 8 {
		return false
	}
	seen := map[string]bool{}
	for _, runtime := range runtimes {
		if !TestProfileID.MatchString(runtime.ID) || seen[runtime.ID] || strings.TrimSpace(runtime.Name) == "" || len(runtime.Name) > 80 || strings.IndexFunc(runtime.Name, unicode.IsControl) >= 0 || len(runtime.Command) == 0 || !ValidTestCommand(runtime.Command) {
			return false
		}
		seen[runtime.ID] = true
	}
	return true
}

func (p RepositoryPolicy) ComparisonRuntime(id string) (ComparisonRuntime, bool) {
	if len(p.ComparisonRuntimes) == 0 && id == "shell" {
		return ComparisonRuntime{ID: "shell", Name: "POSIX shell", Command: []string{"/bin/sh", "-ec"}}, true
	}
	for _, v := range p.ComparisonRuntimes {
		if v.ID == id {
			return v, true
		}
	}
	return ComparisonRuntime{}, false
}
