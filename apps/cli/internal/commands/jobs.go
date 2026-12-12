package commands

import (
	"strconv"

	"github.com/spf13/cobra"

	"github.com/openpost/cli/internal/api"
)

func newJobsCmd() *cobra.Command {
	cmd := &cobra.Command{Use: "jobs", Short: "List background jobs"}
	cmd.AddCommand(newJobsListCmd())
	return cmd
}

func newJobsListCmd() *cobra.Command {
	var input api.ListJobsInput
	cmd := &cobra.Command{
		Use:   "list",
		Short: "List background jobs",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			cfg, client, err := authenticatedRuntime(cmd)
			if err != nil {
				return err
			}
			input.WorkspaceID = ""
			if cfg.Workspace != "" {
				input.WorkspaceID, err = activeWorkspaceID(cmd.Context(), cfg, client)
				if err != nil {
					return err
				}
			}
			jobs, err := client.ListJobs(cmd.Context(), input)
			if err != nil {
				return err
			}
			return printList(cfg, jobs, []string{"ID", "TYPE", "STATUS", "RUN_AT", "ATTEMPTS"}, "", func(job api.Job) []string {
				return []string{job.ID, job.Type, job.Status, emptyDash(job.RunAt), strconv.Itoa(job.Attempts)}
			})
		},
	}
	cmd.Flags().StringVar(&input.Status, "status", "", "filter by status: pending, failed, completed")
	cmd.Flags().IntVar(&input.Limit, "limit", 0, "maximum number of jobs to return")
	cmd.Flags().IntVar(&input.Offset, "offset", 0, "number of jobs to skip")
	return cmd
}
