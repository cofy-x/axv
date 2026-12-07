package cliutil

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/app"
	"github.com/cofy-x/axv/apps/server/internal/compute"
	computeclient "github.com/cofy-x/axv/apps/server/internal/compute/client"
	"github.com/cofy-x/axv/apps/server/internal/daemon"
	"github.com/cofy-x/axv/apps/server/internal/platform/jsonunicode"
	"github.com/cofy-x/axv/apps/server/internal/profile"
	"github.com/spf13/cobra"
)

type exitError struct {
	code int
	err  error
}

func (e *exitError) Error() string {
	if e.err == nil {
		return ""
	}
	return e.err.Error()
}

func (e *exitError) Unwrap() error { return e.err }

// NewExitError returns an error carrying an explicit process exit code.
func NewExitError(code int, err error) error {
	return &exitError{code: code, err: err}
}

// ExitCode returns the CLI exit status represented by err.
func ExitCode(err error) int {
	var status *exitError
	if errors.As(err, &status) {
		return status.code
	}
	if errors.Is(err, context.Canceled) {
		return 130
	}
	if err != nil {
		return 1
	}
	return 0
}

// UsageError wraps err with CLI exit code 2.
func UsageError(err error) error { return &exitError{code: 2, err: err} }

// Arguments wraps a positional argument validator so failures return exit code 2.
func Arguments(validate cobra.PositionalArgs) cobra.PositionalArgs {
	return func(cmd *cobra.Command, args []string) error {
		if err := validate(cmd, args); err != nil {
			return UsageError(err)
		}
		return nil
	}
}

// NonemptyFlags rejects changed flags whose values are blank or look like another flag.
func NonemptyFlags(cmd *cobra.Command, names ...string) error {
	for _, name := range names {
		flag := cmd.Flags().Lookup(name)
		if flag == nil || !flag.Changed {
			continue
		}
		value := flag.Value.String()
		if strings.TrimSpace(value) == "" || strings.HasPrefix(value, "-") {
			return UsageError(fmt.Errorf("--%s requires a non-empty value (prefix paths starting with '-' with './')", name))
		}
	}
	return nil
}

// ConfirmationLine reads one line from input while respecting context cancellation.
func ConfirmationLine(ctx context.Context, input io.ReadCloser) (string, error) {
	type result struct {
		line string
		err  error
	}
	read := make(chan result, 1)
	go func() {
		line, err := bufio.NewReader(input).ReadString('\n')
		read <- result{line, err}
	}()
	select {
	case <-ctx.Done():
		_ = input.Close()
		return "", ctx.Err()
	case r := <-read:
		if err := ctx.Err(); err != nil {
			return "", err
		}
		return r.line, r.err
	}
}

// ConnectVM connects to the configured compute host for a CLI profile.
func ConnectVM(ctx context.Context, home string, diagnostic io.Writer, expected computeclient.Binding) (*computeclient.Client, error) {
	settings, err := app.ResolveCompute(home)
	if err != nil {
		return nil, err
	}
	if settings.Compute.Mode == "disabled" || settings.Compute.Mode == "" {
		return nil, fmt.Errorf("VM hosting is not configured; run axv setup")
	}
	if settings.Compute.Mode == "managed" {
		if settings.Host == nil {
			return nil, fmt.Errorf("managed VM host configuration is unavailable; run axv setup")
		}
		if expected.ConfigFingerprint != "" && expected.ConfigFingerprint != settings.Host.Fingerprint() {
			return nil, fmt.Errorf("the saved SSH configuration belongs to different host settings")
		}
		expected.ConfigFingerprint = settings.Host.Fingerprint()
		if _, err = daemon.EnsureHost(ctx, settings, diagnostic); err != nil {
			return nil, err
		}
	}
	c, err := computeclient.Connect(ctx, settings.Compute.Socket, expected)
	if err != nil && settings.Compute.Mode == "external" {
		return nil, fmt.Errorf("%w; the independent host must be started by its administrator", err)
	}
	return c, err
}

// CommandClient connects to the compute host using the active profile.
func CommandClient(cmd *cobra.Command) (*computeclient.Client, error) {
	return CommandClientFor(cmd, computeclient.Binding{})
}

// CommandClientFor connects to the compute host asserting an expected binding.
func CommandClientFor(cmd *cobra.Command, binding computeclient.Binding) (*computeclient.Client, error) {
	home, err := profile.Home()
	if err != nil {
		return nil, err
	}
	return ConnectVM(cmd.Context(), home, cmd.ErrOrStderr(), binding)
}

// JSONResult writes value as indented JSON to out.
func JSONResult(out io.Writer, value any) error {
	encoder := json.NewEncoder(out)
	encoder.SetIndent("", "  ")
	return encoder.Encode(value)
}

// ReadProjectBinding loads and validates an explicit project binding JSON file.
func ReadProjectBinding(filename, projectID string) (compute.ProjectBinding, error) {
	if strings.TrimSpace(filename) == "" {
		return compute.ProjectBinding{}, UsageError(fmt.Errorf("--binding-file is required; capture it explicitly with axv vm project binding %s", projectID))
	}
	f, err := os.Open(filename)
	if err != nil {
		return compute.ProjectBinding{}, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, 64*1024+1))
	if err != nil {
		return compute.ProjectBinding{}, err
	}
	if len(data) > 64*1024 {
		return compute.ProjectBinding{}, UsageError(fmt.Errorf("binding file exceeds 64 KiB"))
	}
	if !jsonunicode.Valid(data) {
		return compute.ProjectBinding{}, UsageError(fmt.Errorf("binding file requires valid UTF-8 and complete Unicode surrogate pairs"))
	}
	var result computeclient.ProjectBindingResult
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err = decoder.Decode(&result); err != nil {
		return compute.ProjectBinding{}, UsageError(fmt.Errorf("invalid binding file: %w", err))
	}
	if err = decoder.Decode(new(any)); err != io.EOF {
		return compute.ProjectBinding{}, UsageError(fmt.Errorf("binding file must contain one JSON object"))
	}
	b := result.Binding
	if result.Project.ID != projectID || b.ProjectID != projectID || b.HostID == "" || b.VolumeID == "" || b.MachineID == "" || b.BootID == "" || b.InstanceID == "" || b.ProjectRevision < 1 || b.VolumeRevision < 1 {
		return compute.ProjectBinding{}, UsageError(fmt.Errorf("binding file must contain the complete original binding for project %s", projectID))
	}
	return b, nil
}

// MutationReceipt writes the recovery identity receipt before a compute mutation.
func MutationReceipt(cmd *cobra.Command, c *computeclient.Client, id, target string) {
	home, _ := profile.Home()
	fmt.Fprintf(cmd.ErrOrStderr(), "Profile: %s\nHost: %s  Target: %s\nRequest: %s\n", home, c.Binding.HostID, target, id)
}

// MutationFailure formats an uncertain or failed compute mutation error with recovery guidance.
func MutationFailure(c *computeclient.Client, id string, err error) error {
	failure := fmt.Errorf("request %s: %w; use this profile with axv vm operation wait --host-id %s --request-id %s before submitting another mutation", id, err, c.Binding.HostID, id)
	if compute.ErrorCode(err) == "invalid_request" {
		return UsageError(failure)
	}
	return failure
}

// SubmissionFailure distinguishes 4xx rejected submissions from uncertain outcomes.
func SubmissionFailure(c *computeclient.Client, id string, err error) error {
	var response *computeclient.ResponseError
	if errors.As(err, &response) && response.StatusCode >= 400 && response.StatusCode < 500 {
		failure := fmt.Errorf("request %s was rejected: %w", id, err)
		if compute.ErrorCode(err) == "invalid_request" {
			return UsageError(failure)
		}
		return failure
	}
	return MutationFailure(c, id, err)
}

// WaitOperation polls an operation or request ID until completion or cancellation.
func WaitOperation(ctx context.Context, c *computeclient.Client, id string, requestID bool, diagnostic io.Writer) (compute.Operation, error) {
	var last compute.Operation
	status := ""
	for {
		op, err := c.Operation(ctx, id, requestID)
		if err != nil {
			if !requestID || compute.ErrorCode(err) != "not_found" {
				return last, fmt.Errorf("operation outcome is not confirmed: %w", err)
			}
		} else {
			last = op
			if op.Status != status {
				fmt.Fprintf(diagnostic, "%s: %s\n", op.ID, op.Status)
				status = op.Status
			}
			switch op.Status {
			case "succeeded":
				return op, nil
			case "failed":
				return op, fmt.Errorf("operation %s failed: %s", op.ID, op.Error)
			}
		}
		timer := time.NewTimer(500 * time.Millisecond)
		select {
		case <-ctx.Done():
			timer.Stop()
			return last, fmt.Errorf("stopped waiting; the operation was not cancelled and its outcome may still be unknown: %w", ctx.Err())
		case <-timer.C:
		}
	}
}
