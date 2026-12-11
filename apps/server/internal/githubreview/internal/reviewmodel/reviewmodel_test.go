package reviewmodel

import (
	"strings"
	"testing"
)

func TestValidRepositoryAndPaths(t *testing.T) {
	if !ValidRepository("cofy-x/axv") {
		t.Fatal("expected valid repository")
	}
	for _, bad := range []string{"", "noslash", "a/.", "a/..", "-bad/repo", "a/b/c"} {
		if ValidRepository(bad) {
			t.Fatalf("expected invalid repository for %q", bad)
		}
	}
	if !ValidReviewPath("apps/server/main.go") {
		t.Fatal("expected valid review path")
	}
	for _, bad := range []string{"", ".", "..", "../secret", "/etc/passwd", "a/../b", "bad\npath"} {
		if ValidReviewPath(bad) {
			t.Fatalf("expected invalid review path for %q", bad)
		}
	}
	if !ValidTestPath("apps/server/internal") {
		t.Fatal("expected valid test path")
	}
	for _, bad := range []string{"", ".", "/abs", "../up", ".git/config", "a/*.go"} {
		if ValidTestPath(bad) {
			t.Fatalf("expected invalid test path for %q", bad)
		}
	}
}

func TestTargetAndRequestsValidation(t *testing.T) {
	shaA := strings.Repeat("a", 40)
	shaB := strings.Repeat("b", 40)
	target := Target{Repository: "Cofy-X/AXV", Number: 42, BaseSHA: shaA, HeadSHA: shaB}
	if !target.Valid() {
		t.Fatal("expected valid target")
	}
	if got := TargetKey(target); got != "cofy-x/axv#42" {
		t.Fatalf("TargetKey = %q", got)
	}
	if (Target{Repository: "cofy-x/axv", Number: 0, BaseSHA: shaA, HeadSHA: shaB}).Valid() {
		t.Fatal("zero PR number must fail validation")
	}
	if !(RetryRequest{Repository: "cofy-x/axv", Number: 1, BaseSHA: shaA, HeadSHA: shaB, Revision: 1}).Valid() {
		t.Fatal("expected valid RetryRequest")
	}
	if (RetryRequest{Repository: "cofy-x/axv", Number: 1, BaseSHA: shaA, HeadSHA: shaB, Revision: 0}).Valid() {
		t.Fatal("zero revision RetryRequest must fail")
	}
	if !(ReviewPRRequest{Repository: "cofy-x/axv", Number: 1, Revision: 2}).Valid() {
		t.Fatal("expected valid ReviewPRRequest")
	}
}

func TestReviewVMTargetValidation(t *testing.T) {
	valid := ReviewVMTarget{
		Name:      DefaultReviewVMName,
		HostID:    "host-" + strings.Repeat("a", 32),
		MachineID: "vm-" + strings.Repeat("b", 32),
		ProjectID: "project-" + strings.Repeat("c", 32),
	}
	if !valid.Valid() {
		t.Fatalf("expected valid ReviewVMTarget: %+v", valid)
	}
	invalidHost := valid
	invalidHost.HostID = "bad"
	if invalidHost.Valid() {
		t.Fatal("invalid host ID must fail")
	}
}

func TestDecodeFieldsStrictness(t *testing.T) {
	var a string
	var b int
	if err := DecodeFields([]byte(`{"a":"ok","b":1}`), map[string]any{"a": &a, "b": &b}, "b"); err != nil {
		t.Fatalf("valid payload failed: %v", err)
	}
	if a != "ok" || b != 1 {
		t.Fatalf("unexpected decoded values: %q %d", a, b)
	}
	for _, raw := range []string{
		`{}`,
		`{"a":null}`,
		`{"a":"ok","extra":true}`,
		`{"a":"ok"} trailing`,
	} {
		var x string
		if err := DecodeFields([]byte(raw), map[string]any{"a": &x}); err == nil {
			t.Fatalf("expected error for %s", raw)
		}
	}
}

func TestConfigNormalized(t *testing.T) {
	cfg := Config{
		Repositories:        []string{" cofy-x/axv ", "COFY-X/AXV"},
		PublishRepositories: []string{},
		IntervalMinutes:     5,
		DailyLimit:          10,
		Revision:            1,
	}
	norm, err := cfg.Normalized()
	if err != nil {
		t.Fatalf("Normalized failed: %v", err)
	}
	if len(norm.Repositories) != 1 || norm.Repositories[0] != "cofy-x/axv" {
		t.Fatalf("unexpected deduplicated repositories: %v", norm.Repositories)
	}
	badPublish := cfg
	badPublish.PublishRepositories = []string{"cofy-x/axv"}
	if _, err := badPublish.Normalized(); err == nil {
		t.Fatal("non-empty publishRepositories must fail")
	}
}
