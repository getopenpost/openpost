// Package main is the entrypoint for the OpenPost CLI.
//
// The CLI is an HTTP client for a running OpenPost instance. It does
// not embed or run the server, does not open SQLite, and does not
// touch the filesystem beyond the user's config dir and optional
// keyring entry.
//
// Authentication uses a long-lived opaque token (op_cli_*) that the
// user mints in the web UI (or via the device-code flow in
// `openpost auth login`). The token secret lives in the OS keychain
// when available, with a documented --insecure-storage fallback.
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"

	"github.com/spf13/cobra"

	"github.com/openpost/cli/internal/api"
	"github.com/openpost/cli/internal/commands"
	"github.com/openpost/cli/internal/config"
)

var version = "dev"

func main() {
	os.Exit(run(commands.NewRoot(version)))
}

func run(root *cobra.Command) int {
	cmd, err := root.ExecuteC()
	if err == nil {
		return api.ExitOK
	}
	code := api.ExitCodeFor(err)
	cfg := config.FromCommand(cmd)
	if cfg != nil && cfg.AsJSON {
		var problem *api.Error
		if errors.As(err, &problem) {
			if writeErr := json.NewEncoder(root.ErrOrStderr()).Encode(problem); writeErr == nil {
				return code
			}
		}
		var cliErr *api.CLIError
		if errors.As(err, &cliErr) {
			if writeErr := json.NewEncoder(root.ErrOrStderr()).Encode(cliErr); writeErr == nil {
				return code
			}
		}
	}
	fmt.Fprintln(root.ErrOrStderr(), "error:", err)
	var cliErr *api.CLIError
	if errors.As(err, &cliErr) && cliErr.Hint != "" {
		fmt.Fprintln(root.ErrOrStderr(), "hint:", cliErr.Hint)
	}
	return code
}
