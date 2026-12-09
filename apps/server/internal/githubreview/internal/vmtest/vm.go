package vmtest

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/cofy-x/axv/apps/server/internal/compute"
	computeclient "github.com/cofy-x/axv/apps/server/internal/compute/client"
	"github.com/cofy-x/axv/apps/server/internal/compute/gateway"
	"github.com/cofy-x/axv/apps/server/internal/githubreview/internal/reviewmodel"
)

const ReviewLogLimit = 16 << 10

var ReviewTaskLimits = compute.TaskLimits{
	TimeoutSeconds: 600,
	CPUs:           1,
	MemoryMiB:      768,
	MaxProcesses:   128,
	MaxLogBytes:    1 << 20,
}

type VMTestRunner interface {
	Poll(context.Context, reviewmodel.Target, []string, string, reviewmodel.VMTestAttempt) (reviewmodel.VMTestAttempt, error)
}

type ScenarioBindingProvider interface {
	CurrentReviewBinding(context.Context) (compute.ProjectBinding, error)
}

type ComputeVMTests struct {
	Gateway           *gateway.Gateway
	HostID            string
	MachineID         string
	ProjectID         string
	RepositoryTargets map[string]reviewmodel.ReviewVMTarget
}

func (v ComputeVMTests) ComparisonReady() bool {
	return v.Gateway != nil && v.HostID != "" && v.MachineID != "" && v.ProjectID != ""
}

func (v ComputeVMTests) CurrentReviewBinding(ctx context.Context) (compute.ProjectBinding, error) {
	if !v.ComparisonReady() {
		return compute.ProjectBinding{}, reviewmodel.ErrComparisonVM
	}
	client, err := v.Gateway.ConnectHost(ctx, v.HostID)
	if err != nil {
		return compute.ProjectBinding{}, err
	}
	defer client.Close()
	return v.ReadProjectBinding(ctx, client)
}

// FailedAssertionExit extracts the single assertion exit status from an intact wrapper log.
// The outer helper maps any nonzero command status to 10; duplicate markers or truncated logs return nil.
func FailedAssertionExit(log []byte) *int {
	const marker = "Test command exited with status "
	if strings.Count(string(log), marker) != 1 || len(log) == 0 || log[len(log)-1] != '\n' {
		return nil
	}
	lines := log[:len(log)-1]
	last := lines[strings.LastIndexByte(string(lines), '\n')+1:]
	raw, ok := strings.CutPrefix(string(last), marker)
	if !ok {
		return nil
	}
	code, err := strconv.Atoi(raw)
	if err != nil || code == 0 || code < -127 || code > 255 || strconv.Itoa(code) != raw {
		return nil
	}
	return &code
}

func ReviewTaskSpec(t reviewmodel.Target, argv []string) compute.TaskSpec {
	return compute.TaskSpec{
		Argv:   append([]string{"/usr/bin/sudo", "-n", "--", "/usr/local/lib/axv/review-test", t.Repository, t.HeadSHA}, argv...),
		Limits: ReviewTaskLimits,
	}
}

func BoundReviewRequestID(key string, binding compute.ProjectBinding) string {
	return "review-" + reviewmodel.ReviewDigest("review-vm-request-v2", key, binding)[:48]
}

func BindVMTestAttempt(a *reviewmodel.VMTestAttempt, binding compute.ProjectBinding, key string) {
	a.Binding, a.VMID, a.ProjectID = &binding, binding.MachineID, binding.ProjectID
	a.RequestID = BoundReviewRequestID(key, binding)
}

func vmError(a reviewmodel.VMTestAttempt, message string) (reviewmodel.VMTestAttempt, error) {
	a.Status, a.Error = "error", message
	return a, nil
}

// Poll captures the VM identity before the first write. After a lost response
// the original request receipt, even after a Compute Task retry, owns this result.
func (v ComputeVMTests) Poll(ctx context.Context, t reviewmodel.Target, argv []string, key string, a reviewmodel.VMTestAttempt) (reviewmodel.VMTestAttempt, error) {
	a.UpdatedAt = time.Now().UTC()
	if !t.Valid() || key == "" || len(argv) == 0 || argv[0] == "" {
		return vmError(a, "Invalid review target or test command.")
	}
	hostID, projectID := v.HostID, v.ProjectID
	if a.Binding != nil {
		hostID, projectID = a.Binding.HostID, a.Binding.ProjectID
	}
	if v.Gateway == nil || hostID == "" || projectID == "" || (a.Binding == nil && v.MachineID == "") {
		return vmError(a, "Configure a dedicated review VM host, machine and project on this workstation.")
	}
	client, err := v.Gateway.ConnectHost(ctx, hostID)
	if err != nil {
		if a.Binding == nil {
			return vmError(a, "The configured review VM host is unavailable.")
		}
		a.Status, a.Error = "running", "Waiting to reconnect to the original VM host."
		return a, nil
	}
	defer client.Close()
	if a.Binding == nil {
		if a.ObserveOnly {
			a.Status, a.Error = "canceled", "The review changed before the test was submitted."
			return a, nil
		}
		p, err := client.ProjectBinding(ctx, projectID)
		if err != nil || p.Binding.HostID != hostID || p.Binding.ProjectID != projectID || p.Binding.MachineID != v.MachineID {
			return vmError(a, "The dedicated review project is unavailable on its configured VM.")
		}
		BindVMTestAttempt(&a, p.Binding, key)
		a.Status, a.Error = "running", ""
		return a, nil
	}
	requestID := a.RequestID
	if requestID == "" {
		return vmError(a, "The bound VM test attempt is missing its request identity.")
	}
	result, err := client.ProjectTaskByRequest(ctx, projectID, requestID)
	if missingReceipt(err) {
		if a.ObserveOnly && a.TaskID == "" {
			a.Status, a.Error = "canceled", "The review changed before Compute accepted this test."
			return a, nil
		}
		if a.TaskID != "" || hostID != v.HostID || projectID != v.ProjectID || a.Binding.MachineID != v.MachineID {
			return vmError(a, "The original task receipt or its dedicated VM selection changed.")
		}
		result, err = client.SubmitProjectTask(ctx, projectID, compute.SubmitProjectTaskRequest{
			RequestID: requestID, Binding: *a.Binding, Spec: ReviewTaskSpec(t, argv),
		})
	}
	if err != nil {
		if terminalVMRequestError(err) {
			return vmError(a, "Compute declined this VM test: "+err.Error())
		}
		a.Status, a.Error = "running", "Waiting for the original Compute task receipt: "+err.Error()
		return a, nil
	}
	attempt := result.Attempt
	expected := ReviewTaskSpec(t, argv)
	if result.Task.HostID != hostID || result.Task.ProjectID != projectID || result.Task.RequestID != requestID ||
		attempt.RequestID != requestID || attempt.Binding != *a.Binding || result.Task.ID == "" || attempt.ID == "" ||
		attempt.TaskID != result.Task.ID || !slices.Equal(result.Task.Spec.Argv, expected.Argv) ||
		result.Task.Spec.Directory != expected.Directory || result.Task.Spec.Initialization != nil || result.Task.Spec.Limits != expected.Limits ||
		(a.TaskID != "" && (a.TaskID != result.Task.ID || a.AttemptID != attempt.ID)) {
		return vmError(a, "The Compute task receipt does not match the original review attempt.")
	}
	a.RequestID, a.TaskID, a.AttemptID, a.ExitCode = requestID, result.Task.ID, attempt.ID, attempt.ExitCode
	a.Status, a.Error = "running", attempt.SyncError
	var completeLog []byte
	// The cached log can remain available after its guest is stopped or replaced.
	if attempt.CachedBytes > 0 {
		offset := max(int64(0), attempt.CachedBytes-ReviewLogLimit)
		log, err := client.ProjectTaskLogs(ctx, projectID, a.TaskID, a.AttemptID, offset, ReviewLogLimit)
		if err != nil || !matchesVMLog(log, a, offset, ReviewLogLimit) {
			a.Error = "The test log could not be read from the original attempt."
		} else {
			if offset == 0 {
				a.CheckoutSHA = reviewmodel.VerifiedVMCheckout(log.Data, t)
				if !attempt.LogLimited && attempt.CachedBytes == attempt.LogBytes && int64(len(log.Data)) == attempt.LogBytes {
					completeLog = log.Data
				}
			} else if a.CheckoutSHA == "" {
				const prefixLimit = 4096
				prefix, readErr := client.ProjectTaskLogs(ctx, projectID, a.TaskID, a.AttemptID, 0, prefixLimit)
				if readErr == nil && matchesVMLog(prefix, a, 0, prefixLimit) {
					a.CheckoutSHA = reviewmodel.VerifiedVMCheckout(prefix.Data, t)
				}
			}
			a.Log = strings.Map(func(r rune) rune {
				if unicode.IsControl(r) && r != '\n' && r != '\t' {
					return -1
				}
				return r
			}, strings.ToValidUTF8(string(log.Data), "\ufffd"))
		}
	}
	a.Truncated = attempt.LogLimited || attempt.CachedBytes < attempt.LogBytes || attempt.CachedBytes > ReviewLogLimit
	switch attempt.Status {
	case "succeeded":
		if !attempt.GuestFinal || attempt.ExitCode == nil || *attempt.ExitCode != 0 {
			return vmError(a, "The original guest did not confirm a successful test exit.")
		}
		a.Status = "passed"
		code := 0
		a.AssertionExitCode = &code
	case "failed":
		// Only the guest wrapper returns 10 for a command that actually ran and failed.
		if attempt.GuestFinal && attempt.ExitCode != nil && *attempt.ExitCode == 10 && (attempt.Reason == "" || attempt.Reason == "exit status 10") {
			a.Status = "failed"
			a.AssertionExitCode = FailedAssertionExit(completeLog)
		} else {
			a.Status = "error"
			a.Error = VMSetupFailure(a, attempt)
		}
	case "cancelled":
		a.Status, a.Error = "canceled", attempt.Reason
	case "interrupted":
		a.Status, a.Error = "error", "The original VM execution was interrupted. "+attempt.Reason
	case "unknown":
		a.Error = "The original task outcome is unknown. " + attempt.Reason
	}
	return a, nil
}

func VMSetupFailure(a reviewmodel.VMTestAttempt, attempt compute.TaskAttempt) string {
	if attempt.GuestFinal && attempt.ExitCode != nil && *attempt.ExitCode == 1 && a.Error == "" &&
		(attempt.Reason == "" || attempt.Reason == "exit status 1") {
		if a.CheckoutSHA != "" {
			return "The VM checked out the commit, but the test command could not start. Check the executable and its dependencies."
		}
		if a.Log != "" && !a.Truncated {
			return "The VM could not prepare the checkout. Check the review VM helper, GitHub access or the pinned source mirror."
		}
	}
	return strings.TrimSpace("The VM could not complete test setup or execution. " + attempt.Reason)
}

func matchesVMLog(log compute.ProjectTaskLog, a reviewmodel.VMTestAttempt, offset int64, limit int) bool {
	return log.TaskID == a.TaskID && log.AttemptID == a.AttemptID && log.Offset == offset &&
		len(log.Data) <= limit && log.NextOffset == offset+int64(len(log.Data))
}

func missingReceipt(err error) bool {
	var problem *compute.Error
	return errors.As(err, &problem) && problem.Code == "not_found"
}

func terminalVMRequestError(err error) bool {
	var response *computeclient.ResponseError
	return errors.As(err, &response) && ((response.StatusCode < 500 &&
		response.StatusCode != http.StatusRequestTimeout && response.StatusCode != http.StatusTooManyRequests) ||
		compute.ErrorCode(err) == "unsupported" || response.StatusCode == http.StatusInsufficientStorage)
}
