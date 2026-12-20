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
		return 0
	}
	var problem *api.Error
	if cfg := config.FromCommand(cmd); cfg != nil && cfg.AsJSON && errors.As(err, &problem) {
		if writeErr := json.NewEncoder(root.ErrOrStderr()).Encode(problem); writeErr == nil {
			return 1
		}
	}
	fmt.Fprintln(root.ErrOrStderr(), "error:", err)
	return 1
}
