package vmcmd

import (
	"context"
	"fmt"
	"io"
	"os"
	"strings"
	"text/tabwriter"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/cli/internal/cliutil"
	"github.com/cofy-x/axv/apps/server/internal/compute"
	computeclient "github.com/cofy-x/axv/apps/server/internal/compute/client"
	"github.com/mattn/go-isatty"
	"github.com/spf13/cobra"
)

type mutationOptions struct {
	json, noWait bool
	timeout      time.Duration
}

func mutationFlags(cmd *cobra.Command, o *mutationOptions) {
	cmd.Flags().BoolVar(&o.json, "json", false, "write machine-readable JSON")
	cmd.Flags().BoolVar(&o.noWait, "no-wait", false, "return after acceptance; the operation continues in the host")
	cmd.Flags().DurationVar(&o.timeout, "timeout", 10*time.Minute, "maximum time to wait; timeout does not cancel the operation")
}

func confirmDelete(cmd *cobra.Command, yes bool) error {
	if yes {
		return nil
	}
	f, ok := cmd.InOrStdin().(*os.File)
	if !ok || !isatty.IsTerminal(f.Fd()) {
		return cliutil.UsageError(fmt.Errorf("review the deletion and rerun with --yes to confirm"))
	}
	fmt.Fprint(cmd.ErrOrStderr(), "Type yes to delete: ")
	line, err := cliutil.ConfirmationLine(cmd.Context(), f)
	if err != nil && err != io.EOF {
		return err
	}
	if strings.TrimSpace(line) != "yes" {
		return fmt.Errorf("deletion was not confirmed")
	}
	return nil
}

func finishMutation(cmd *cobra.Command, c *computeclient.Client, result compute.Result, o mutationOptions) error {
	fmt.Fprintf(cmd.ErrOrStderr(), "Machine: %s  Operation: %s\n", result.Machine.ID, result.Operation.ID)
	var waitErr error
	if !o.noWait {
		observed, err := cliutil.WaitOperation(cmd.Context(), c, result.Operation.ID, false, cmd.ErrOrStderr())
		waitErr = err
		if observed.ID != "" {
			result.Operation = observed
		}
		if cmd.Context().Err() == nil {
			if m, err := c.Machine(cmd.Context(), result.Machine.ID); err == nil {
				result.Machine = m
			}
		}
	}
	if o.json {
		if err := cliutil.JSONResult(cmd.OutOrStdout(), result); err != nil {
			return err
		}
	} else {
		fmt.Fprintf(cmd.OutOrStdout(), "%s\t%s\t%s\n", result.Machine.ID, result.Operation.ID, result.Operation.Status)
		if result.Machine.Status == "deleted" && result.Machine.Spec.RetainVolume {
			fmt.Fprintf(cmd.OutOrStdout(), "Retained project volume: %s\n", result.Machine.Spec.VolumeID)
		}
	}
	if waitErr != nil {
		return cliutil.MutationFailure(c, result.Operation.RequestID, waitErr)
	}
	return nil
}

func newOperations() *cobra.Command {
	parent := &cobra.Command{Use: "operation", Short: "Inspect or wait for durable VM operations", Args: cliutil.Arguments(cobra.NoArgs), RunE: func(cmd *cobra.Command, _ []string) error { return cmd.Help() }}
	var listJSON bool
	list := &cobra.Command{Use: "list", Short: "List active and recent operations", Args: cliutil.Arguments(cobra.NoArgs), RunE: func(cmd *cobra.Command, _ []string) error {
		c, err := cliutil.CommandClient(cmd)
		if err != nil {
			return err
		}
		defer c.Close()
		var result struct {
			Operations []compute.Operation `json:"operations"`
		}
		if err = c.DoJSON(cmd.Context(), "GET", "operations", nil, &result); err != nil {
			return err
		}
		if listJSON {
			return cliutil.JSONResult(cmd.OutOrStdout(), result)
		}
		w := tabwriter.NewWriter(cmd.OutOrStdout(), 0, 4, 2, ' ', 0)
		fmt.Fprintln(w, "ID\tREQUEST\tMACHINE\tACTION\tSTATE")
		for _, op := range result.Operations {
			fmt.Fprintf(w, "%s\t%s\t%s\t%s\t%s\n", op.ID, op.RequestID, op.MachineID, op.Action, op.Status)
		}
		return w.Flush()
	}}
	list.Flags().BoolVar(&listJSON, "json", false, "write machine-readable JSON")
	parent.AddCommand(list)
	for _, action := range []string{"get", "wait"} {
		var requestID string
		var hostID string
		var machineJSON bool
		var timeout time.Duration
		child := &cobra.Command{Use: action + " [operation-id]", Short: action + " for an operation ID or --request-id", Args: cliutil.Arguments(cobra.MaximumNArgs(1)), RunE: func(cmd *cobra.Command, args []string) error {
			if (len(args) == 1) == (requestID != "") {
				return cliutil.UsageError(fmt.Errorf("supply one operation ID or --request-id"))
			}
			if timeout <= 0 {
				return cliutil.UsageError(fmt.Errorf("--timeout must be positive"))
			}
			id := requestID
			if len(args) == 1 {
				id = args[0]
			}
			ctx, cancel := context.WithTimeout(cmd.Context(), timeout)
			defer cancel()
			cmd.SetContext(ctx)
			c, err := cliutil.CommandClientFor(cmd, computeclient.Binding{HostID: hostID})
			if err != nil {
				return err
			}
			defer c.Close()
			var op compute.Operation
			if action == "wait" {
				op, err = cliutil.WaitOperation(ctx, c, id, requestID != "", cmd.ErrOrStderr())
			} else {
				op, err = c.Operation(ctx, id, requestID != "")
			}
			if op.ID != "" {
				if outputErr := cliutil.JSONResult(cmd.OutOrStdout(), op); outputErr != nil {
					return outputErr
				}
			}
			return err
		}}
		child.Flags().StringVar(&requestID, "request-id", "", "original request ID, including after a lost response")
		child.Flags().StringVar(&hostID, "host-id", "", "require the host identity printed in the original request receipt")
		child.Flags().BoolVar(&machineJSON, "json", false, "write machine-readable JSON (also the default)")
		child.Flags().DurationVar(&timeout, "timeout", 10*time.Minute, "maximum time to wait; does not cancel an operation")
		parent.AddCommand(child)
	}
	return parent
}
