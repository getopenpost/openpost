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
	var page bool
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
			if page {
				return printerFrom(cfg).PrintJSON(jobs)
			}
			return printList(cfg, jobs.Items, []string{"ID", "TYPE", "STATUS", "RUN_AT", "ATTEMPTS", "PLATFORM"}, "", func(job api.Job) []string {
				return []string{job.ID, job.Type, job.Status, emptyDash(job.RunAt), strconv.Itoa(job.Attempts), emptyDash(job.Platform)}
			})
		},
	}
	cmd.Flags().StringVar(&input.Status, "status", "", "filter by status: pending, processing, failed, completed")
	cmd.Flags().StringVar(&input.Category, "category", "", "use publishing for post delivery jobs")
	cmd.Flags().StringVar(&input.RunFrom, "run-from", "", "scheduled at or after this RFC3339 time")
	cmd.Flags().StringVar(&input.RunBefore, "run-before", "", "scheduled before this RFC3339 time")
	addListPaging(cmd, &page, &input.Limit, &input.Offset, &input.Cursor)
	return cmd
}
