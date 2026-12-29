package commands

import (
	"bytes"

	"github.com/spf13/cobra"
)

func newCompletionCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "completion <bash|zsh|fish|powershell>",
		Short: "Generate shell completion script",
		Long: `Output a shell completion script for the given shell.

To load completions:

Bash:
  $ source <(openpost completion bash)

  # To load completions for each session, execute once:
  # Linux:
  $ openpost completion bash > /etc/bash_completion.d/openpost
  # macOS:
  $ openpost completion bash > $(brew --prefix)/etc/bash_completion.d/openpost

Zsh:
  # If shell completion is not already enabled in your environment,
  # you will need to enable it. You can execute the following once:
  $ echo "autoload -U compinit; compinit" >> ~/.zshrc

  # To load completions for each session, execute once:
  $ openpost completion zsh > "${fpath[1]}/_openpost"

  # You will need to start a new shell for this setup to take effect.

Fish:
  $ openpost completion fish | source

  # To load completions for each session, execute once:
  $ openpost completion fish > ~/.config/fish/completions/openpost.fish

PowerShell:
  PS> openpost completion powershell | Out-String | Invoke-Expression

  # To load completions for every new session, run:
  PS> openpost completion powershell > openpost.ps1
  # and source this file from your PowerShell profile.
`,
		DisableFlagsInUseLine: true,
		Args:                  cobra.MatchAll(cobra.ExactArgs(1), cobra.OnlyValidArgs),
		ValidArgs:             []string{"bash", "zsh", "fish", "powershell"},
		RunE: func(cmd *cobra.Command, args []string) error {
			cfg, err := runtimeFrom(cmd)
			if err != nil {
				return err
			}
			var script bytes.Buffer
			out := cmd.OutOrStdout()
			if cfg.AsJSON {
				out = &script
			}
			switch args[0] {
			case "bash":
				err = cmd.Root().GenBashCompletion(out)
			case "zsh":
				err = cmd.Root().GenZshCompletion(out)
			case "fish":
				err = cmd.Root().GenFishCompletion(out, true)
			case "powershell":
				err = cmd.Root().GenPowerShellCompletionWithDesc(out)
			}
			if err != nil || !cfg.AsJSON {
				return err
			}
			return printerFrom(cfg).PrintJSON(map[string]string{"shell": args[0], "script": script.String()})
		},
	}
	return cmd
}
