// Package commands wires the Cobra command tree for the OpenPost CLI.
package commands

import (
	"bytes"
	"encoding/json"

	"github.com/spf13/cobra"

	"github.com/openpost/cli/internal/api"
	"github.com/openpost/cli/internal/config"
)

// NewRoot exposes version in `openpost version` and `--help`.
func NewRoot(version string) *cobra.Command {
	api.SetVersion(version)

	var flags config.FlagOverrides

	root := &cobra.Command{
		Use:           "openpost",
		Short:         "OpenPost CLI — control an OpenPost workspace from the terminal",
		Long:          "openpost is a command-line client for the OpenPost social media scheduler.\n\nIt talks to a running OpenPost instance over HTTPS, authenticates with a revocable API token, and exposes the most common posting, scheduling, account, and media workflows for use from scripts, CI, and power-user shells.",
		SilenceUsage:  true,
		SilenceErrors: true,
		Version:       version,
		PersistentPreRunE: func(cmd *cobra.Command, _ []string) error {
			cfg, err := config.Load(flags)
			if err != nil {
				return err
			}
			config.AttachTo(cmd, cfg)
			return nil
		},
	}
	// Cobra renders --version and help before PersistentPreRunE loads config.
	root.SetVersionTemplate(`{{if .Flags.GetBool "json"}}{"version":"{{js .Version}}"}{{else}}openpost {{.Version}}{{end}}` + "\n")
	help := root.HelpFunc()
	root.SetHelpFunc(func(cmd *cobra.Command, args []string) {
		cfg := config.FromCommand(cmd)
		if !flags.AsJSON && (cfg == nil || !cfg.AsJSON) {
			help(cmd, args)
			return
		}
		var buf bytes.Buffer
		out := cmd.OutOrStdout()
		cmd.SetOut(&buf)
		help(cmd, args)
		cmd.SetOut(out)
		if err := json.NewEncoder(out).Encode(map[string]string{"help": buf.String()}); err != nil {
			cmd.PrintErrln(err)
		}
	})
	root.SetFlagErrorFunc(func(_ *cobra.Command, err error) error {
		return api.NewCLIError(api.ExitUsage, "invalid_flag", err.Error(), "")
	})

	pf := root.PersistentFlags()
	pf.StringVar(&flags.Profile, "profile", "", "profile name from config (default: $OPENPOST_PROFILE or 'default')")
	pf.StringVar(&flags.Instance, "instance", "", "OpenPost instance URL (default: profile or $OPENPOST_INSTANCE)")
	pf.StringVar(&flags.Workspace, "workspace", "", "workspace name or ID (default: profile or $OPENPOST_WORKSPACE)")
	pf.StringVar(&flags.Token, "token", "", "API token override (default: keyring or $OPENPOST_TOKEN)")
	pf.BoolVar(&flags.AsJSON, "json", false, "emit machine-readable JSON instead of tables/prose")
	pf.BoolVar(&flags.Quiet, "quiet", false, "suppress non-error output")
	pf.BoolVar(&flags.Yes, "yes", false, "skip interactive confirmations")
	pf.BoolVar(&flags.NoColor, "no-color", false, "disable ANSI colors")

	root.AddCommand(newAuthCmd())
	root.AddCommand(newInstanceCmd())
	root.AddCommand(newWorkspaceCmd())
	root.AddCommand(newAccountCmd())
	root.AddCommand(newProviderCmd())
	root.AddCommand(newMediaCmd())
	root.AddCommand(newScheduleCmd())
	root.AddCommand(newPostCmd())
	root.AddCommand(newThreadCmd())
	root.AddCommand(newJobsCmd())
	root.AddCommand(newInboxCmd())
	root.AddCommand(newSearchCmd())
	root.AddCommand(newLinkCmd())
	root.AddCommand(newBillingCmd())
	root.AddCommand(newEditorCmd())
	root.AddCommand(newCompletionCmd())
	root.AddCommand(newDoctorCmd())
	root.AddCommand(newVersionCmd(version))

	return root
}
