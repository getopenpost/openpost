package commands

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"strings"

	"github.com/spf13/cobra"

	"github.com/openpost/cli/internal/api"
	"github.com/openpost/cli/internal/auth"
	"github.com/openpost/cli/internal/config"
	"github.com/openpost/cli/internal/output"
)

func readFileOrStdin(cmd *cobra.Command, path string) ([]byte, error) {
	if path == "-" {
		return io.ReadAll(cmd.InOrStdin())
	}
	return os.ReadFile(path)
}

func decodeStrictJSON(data []byte, out any) error {
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(out); err != nil {
		return err
	}
	if err := decoder.Decode(new(json.RawMessage)); err != io.EOF {
		return fmt.Errorf("expected a single JSON value")
	}
	return nil
}

func runtimeFrom(cmd *cobra.Command) (*config.Runtime, error) {
	cfg := config.FromCommand(cmd)
	if cfg == nil {
		return nil, fmt.Errorf("runtime config was not loaded")
	}
	return cfg, nil
}

// Only explicit flags can clear a stored value or set it to zero.
func changedFlag[T any](cmd *cobra.Command, name string, value T) *T {
	if !cmd.Flags().Changed(name) {
		return nil
	}
	return &value
}

func printerFrom(cfg *config.Runtime) *output.Printer {
	return &output.Printer{JSON: cfg.AsJSON, Quiet: cfg.Quiet, Out: cfg.Stdout}
}

func clientFrom(cfg *config.Runtime) (*api.Client, error) {
	if cfg.Instance == "" {
		return nil, fmt.Errorf("instance is required: run `openpost instance add <name> <url>` or pass --instance")
	}
	token := cfg.Token
	if token == "" {
		stored, err := auth.NewStore(cfg).Get(cfg.ProfileName)
		if err != nil {
			return nil, api.ErrAuthRequired
		}
		token = stored
	}
	c := api.New(cfg.Instance, token)
	return c, c.CheckToken()
}

func updateProfile(profileName string, mutate func(*config.Profile)) error {
	file, err := config.LoadConfig()
	if err != nil {
		return err
	}
	prof := file.Profiles[profileName]
	mutate(&prof)
	file.Profiles[profileName] = prof
	if file.CurrentProfile == "" {
		file.CurrentProfile = profileName
	}
	return config.Save(file)
}

func yesNo(ok bool) string {
	if ok {
		return "yes"
	}
	return "no"
}

func normalizeInstanceURL(raw string) string {
	return strings.TrimRight(strings.TrimSpace(raw), "/")
}

func emptyDash(s string) string {
	if strings.TrimSpace(s) == "" {
		return "-"
	}
	return s
}

func authenticatedRuntime(cmd *cobra.Command) (*config.Runtime, *api.Client, error) {
	cfg, err := runtimeFrom(cmd)
	if err != nil {
		return nil, nil, err
	}
	client, err := clientFrom(cfg)
	return cfg, client, err
}

func workspaceRuntime(cmd *cobra.Command) (*config.Runtime, *api.Client, string, error) {
	cfg, client, err := authenticatedRuntime(cmd)
	if err != nil {
		return nil, nil, "", err
	}
	id, err := activeWorkspaceID(cmd.Context(), cfg, client)
	return cfg, client, id, err
}

func activeWorkspaceID(ctx context.Context, cfg *config.Runtime, client *api.Client) (string, error) {
	if cfg.Workspace == "" {
		return "", fmt.Errorf("workspace is required: run `openpost workspace use <name-or-id>` or pass --workspace")
	}
	if cfg.Profile.WorkspaceID != "" && (cfg.Workspace == cfg.Profile.WorkspaceID || cfg.Workspace == cfg.Profile.WorkspaceName) {
		return cfg.Profile.WorkspaceID, nil
	}
	return resolveWorkspaceID(ctx, client, cfg.Workspace)
}

func confirmMutation(cmd *cobra.Command, cfg *config.Runtime, prompt string) (bool, error) {
	if cfg.Yes {
		return true, nil
	}
	if cfg.AsJSON {
		return false, fmt.Errorf("--yes is required for this action when using --json")
	}
	return confirm(cmd, prompt)
}

func newConfirmedDeleteCmd(
	use string,
	short string,
	noun string,
	deleteItem func(*api.Client, context.Context, string) error,
) *cobra.Command {
	return &cobra.Command{
		Use:   use,
		Short: short,
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			cfg, err := runtimeFrom(cmd)
			if err != nil {
				return err
			}
			ok, err := confirmMutation(cmd, cfg, fmt.Sprintf("Delete %s %s?", noun, args[0]))
			if err != nil {
				return err
			}
			if !ok {
				printerFrom(cfg).Printf("Canceled.")
				return nil
			}
			client, err := clientFrom(cfg)
			if err != nil {
				return err
			}
			if err := deleteItem(client, cmd.Context(), args[0]); err != nil {
				return err
			}
			return printerFrom(cfg).Resultf(map[string]string{"id": args[0], "status": "deleted"}, "Deleted %s %s.", noun, args[0])
		},
	}
}

func resolveWorkspaceID(ctx context.Context, client *api.Client, selector string) (string, error) {
	workspaces, err := client.ListWorkspaces(ctx)
	if err != nil {
		return "", err
	}
	ws, err := findWorkspace(workspaces, selector)
	if err != nil {
		return "", err
	}
	return ws.ID, nil
}

// JSON keeps the full API records, including null lists and fields omitted from the table.
func printList[T any](cfg *config.Runtime, items []T, header []string, empty string, row func(T) []string) error {
	p := printerFrom(cfg)
	if cfg.AsJSON {
		return p.PrintJSON(items)
	}
	if len(items) == 0 && empty != "" {
		p.Printf("%s", empty)
		return nil
	}
	rows := make([][]string, len(items))
	for i, item := range items {
		rows[i] = row(item)
	}
	p.Table(header, rows)
	return nil
}

func addListPaging(cmd *cobra.Command, page *bool, limit, offset *int, cursor *string) {
	flags := cmd.Flags()
	flags.IntVar(limit, "limit", 50, "page size, from 1 to 200")
	flags.IntVar(offset, "offset", 0, "number of items to skip")
	if cursor != nil {
		flags.StringVar(cursor, "cursor", "", "next_cursor from the previous page")
	}
	cmd.PreRunE = func(_ *cobra.Command, _ []string) error {
		if *limit < 1 || *limit > 200 {
			return fmt.Errorf("--limit must be from 1 to 200")
		}
		if *offset < 0 {
			return fmt.Errorf("--offset cannot be negative")
		}
		if cursor != nil && *cursor != "" && *offset != 0 {
			return fmt.Errorf("--cursor and --offset cannot be used together")
		}
		return nil
	}
	flags.BoolVar(page, "page", false, "return JSON with items, counts and continuation values")
}
