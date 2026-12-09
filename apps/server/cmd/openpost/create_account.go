package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"strings"
	"time"

	"github.com/openpost/backend/internal/services/accountprovisioning"
	"github.com/openpost/backend/internal/services/auth"
	"github.com/uptrace/bun"
)

type createAccountCommand struct {
	email        string
	passwordFile string
	plan         string
	workspace    string
	timezone     string
	displayName  string
}

func parseCreateAccountCommand(args []string) (*createAccountCommand, error) {
	flags := flag.NewFlagSet("create-account", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	command := &createAccountCommand{}
	flags.StringVar(&command.email, "email", "", "account email address")
	flags.StringVar(&command.passwordFile, "password-file", "", "file holding the initial password")
	flags.StringVar(&command.plan, "plan", "", "plan override: founder, team, or agency")
	flags.StringVar(&command.workspace, "workspace", "", "workspace name")
	flags.StringVar(&command.timezone, "timezone", "", "workspace timezone")
	flags.StringVar(&command.displayName, "name", "", "display name")
	if err := flags.Parse(args); err != nil {
		return nil, fmt.Errorf("create-account: %w", err)
	}
	if flags.NArg() != 0 {
		return nil, fmt.Errorf("create-account: unexpected argument %q", flags.Arg(0))
	}
	if strings.TrimSpace(command.email) == "" || strings.TrimSpace(command.passwordFile) == "" {
		return nil, errors.New("create-account requires --email <address> and --password-file <path>")
	}
	return command, nil
}

// createAccount provisions one verified account from the operator CLI. The
// password is read from a file so it never appears in argv or shell history.
func createAccount(ctx context.Context, db *bun.DB, hasher *auth.Service, command *createAccountCommand) (accountprovisioning.Result, error) {
	raw, err := os.ReadFile(command.passwordFile)
	if err != nil {
		return accountprovisioning.Result{}, fmt.Errorf("read password file: %w", err)
	}
	return accountprovisioning.Provision(ctx, db, hasher, accountprovisioning.Input{
		Email:         command.email,
		Password:      strings.TrimRight(string(raw), "\r\n"),
		DisplayName:   command.displayName,
		PlanID:        command.plan,
		WorkspaceName: command.workspace,
		Timezone:      command.timezone,
	}, time.Now())
}
