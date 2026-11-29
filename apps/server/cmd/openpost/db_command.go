package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"strings"

	"github.com/openpost/backend/internal/sqliteimport"
)

// importSQLiteCommand is `openpost db import-sqlite`.
type importSQLiteCommand struct {
	from   string
	to     string
	dryRun bool
}

func parseImportSQLiteCommand(args []string) (*importSQLiteCommand, error) {
	if len(args) == 0 || args[0] != "import-sqlite" {
		return nil, errors.New("db supports one subcommand: import-sqlite")
	}
	flags := flag.NewFlagSet("db import-sqlite", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	command := &importSQLiteCommand{}
	flags.StringVar(&command.from, "from", "", "v7 SQLite database file")
	flags.StringVar(&command.to, "to", "", "PostgreSQL database URL (default OPENPOST_DATABASE_URL)")
	flags.BoolVar(&command.dryRun, "dry-run", false, "copy and verify, then roll back")
	if err := flags.Parse(args[1:]); err != nil {
		return nil, fmt.Errorf("db import-sqlite: %w", err)
	}
	if flags.NArg() != 0 {
		return nil, fmt.Errorf("db import-sqlite: unexpected argument %q", flags.Arg(0))
	}
	if strings.TrimSpace(command.from) == "" {
		return nil, errors.New("db import-sqlite requires --from <file>")
	}
	return command, nil
}

// runImportSQLiteCommand imports a v7 SQLite file and prints one line per
// table with its row count.
func runImportSQLiteCommand(command *importSQLiteCommand, output io.Writer) error {
	target := command.to
	if strings.TrimSpace(target) == "" {
		target = os.Getenv("OPENPOST_DATABASE_URL")
	}
	if strings.TrimSpace(target) == "" {
		return errors.New("db import-sqlite requires --to <url> or OPENPOST_DATABASE_URL")
	}
	result, err := sqliteimport.Import(context.Background(), command.from, target, sqliteimport.Options{DryRun: command.dryRun})
	if err != nil {
		return err
	}
	for _, table := range result.Tables {
		if _, err := fmt.Fprintf(output, "%s\t%d\n", table.Table, table.Rows); err != nil {
			return err
		}
	}
	status := "imported"
	if command.dryRun {
		status = "dry run: verified, nothing committed"
	}
	_, err = fmt.Fprintf(output, "%s %d tables from v7 migration %d\n", status, len(result.Tables), result.SourceVersion)
	return err
}
