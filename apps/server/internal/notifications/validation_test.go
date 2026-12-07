package notifications

import (
	"strings"
	"testing"

	notificationevent "github.com/cofy-x/axv/apps/server/internal/notifications/event"
)

func TestValidTargetAcceptsHostAndVMCodexTargets(t *testing.T) {
	host := notificationevent.Target{
		Kind:      "codex",
		StoreID:   "db-host-1",
		SessionID: "sess-1",
		RunID:     "run-1",
		ThreadID:  "thread-1",
		EventID:   "evt-1",
	}
	if !validTarget(host) {
		t.Fatal("expected valid host codex target")
	}
	vm := notificationevent.Target{
		Kind:        "codex",
		StoreID:     "db-vm-1",
		SessionID:   "sess-vm-1",
		RunID:       "run-vm-1",
		ThreadID:    "thread-vm-1",
		EventID:     "evt-vm-1",
		HostID:      "host-1",
		MachineID:   "vm-dev",
		MachineName: "Dev VM",
	}
	if !validTarget(vm) {
		t.Fatal("expected valid VM codex target")
	}
	missingHost := vm
	missingHost.HostID = ""
	if validTarget(missingHost) {
		t.Fatal("expected VM codex target without HostID to be rejected")
	}
	review := notificationevent.Target{
		Kind:        "github_review",
		StoreID:     "review-store-1",
		EventID:     "evt-review-1",
		Repository:  "owner/repo",
		PullRequest: 42,
	}
	if !validTarget(review) {
		t.Fatal("expected valid github_review target")
	}
	invalidReview := review
	invalidReview.Repository = "owner/.."
	if validTarget(invalidReview) {
		t.Fatal("expected invalid github_review repository to be rejected")
	}
}

func TestSchemaKeysCannotAliasThroughUnicodeCaseFolding(t *testing.T) {
	for _, data := range []string{
		"{\"storeId\":\"original\",\"ſtoreId\":\"replacement\"}",
		"{\"storeId\":\"original\",\"\\u017ftoreId\":\"replacement\"}",
		"{\"ſtoreId\":\"replacement\"}",
	} {
		var input Update
		if uniqueJSON([]byte(data)) || DecodeStrict(strings.NewReader(data), &input) == nil {
			t.Fatal("ambiguous non-ASCII schema key was accepted")
		}
	}
	var value struct {
		Token string `json:"token"`
	}
	if DecodeStrict(strings.NewReader("{\"token\":\"α\"}"), &value) != nil || value.Token != "α" {
		t.Fatal("valid Unicode field content was changed")
	}
}
