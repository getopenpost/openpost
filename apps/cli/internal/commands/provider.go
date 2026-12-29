package commands

import (
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/openpost/cli/internal/api"
	"github.com/spf13/cobra"
)

func newProviderCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "provider",
		Short: "Inspect provider availability and publishing support",
	}
	cmd.AddCommand(newProviderListCmd())
	cmd.AddCommand(newProviderReadinessCmd())
	cmd.AddCommand(newProviderCapabilitiesCmd())
	cmd.AddCommand(newProviderResolveCmd())
	return cmd
}

func newProviderListCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "list",
		Short: "List social providers available on the instance",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			cfg, client, err := authenticatedRuntime(cmd)
			if err != nil {
				return err
			}
			var workspaceID string
			if cfg.Workspace != "" {
				workspaceID, err = resolveWorkspaceID(cmd.Context(), client, cfg.Workspace)
				if err != nil {
					return err
				}
			}
			providers, err := client.ListAccountProviders(cmd.Context(), workspaceID)
			if err != nil {
				return err
			}
			return printList(cfg, providers, []string{"PROVIDER", "NAME", "AUTH", "CONFIGURED", "STATUS"}, "No social providers are available on this instance.", func(provider api.ProviderInfo) []string {
				return []string{
					provider.Platform,
					emptyDash(provider.DisplayName),
					emptyDash(provider.AuthMode),
					yesNo(provider.Configured),
					emptyDash(provider.Status),
				}
			})
		},
	}
}

func newProviderReadinessCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "readiness",
		Short: "Inspect provider setup and blocking issues",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			cfg, client, workspaceID, err := workspaceRuntime(cmd)
			if err != nil {
				return err
			}
			providers, err := client.GetProviderReadiness(cmd.Context(), workspaceID)
			if err != nil {
				return err
			}
			return printList(cfg, providers, []string{"PROVIDER", "STATE", "APP", "ACCOUNTS", "BLOCKERS", "NEXT ACTION"}, "", func(provider api.ProviderReadiness) []string {
				return []string{
					provider.Provider,
					provider.State,
					provider.ConfiguredAppState,
					strconv.Itoa(provider.ConnectedAccounts),
					emptyDash(strings.Join(provider.BlockingIssues, ", ")),
					emptyDash(strings.Join(providerReadinessActions(provider), "; ")),
				}
			})
		},
	}
}

func providerReadinessActions(provider api.ProviderReadiness) []string {
	actions := make([]string, 0, 2)
	if provider.ConfiguredAppState == "missing" || slices.Contains(provider.BlockingIssues, "missing_configuration") {
		actions = append(actions, "Configure provider credentials for "+provider.Provider)
	}
	if slices.Contains(provider.BlockingIssues, "reconnect_required") ||
		slices.Contains(provider.BlockingIssues, "authorization_expired") ||
		slices.Contains(provider.BlockingIssues, "missing_scope") {
		actions = append(actions, "Reconnect the affected "+provider.Provider+" account")
	}
	if slices.Contains(provider.BlockingIssues, "disabled") {
		actions = append(actions, "Ask an instance administrator to re-enable "+provider.Provider)
	}
	if slices.Contains(provider.BlockingIssues, "readiness_evidence_unavailable") {
		actions = append(actions, "Retry after readiness evidence is available")
	}
	return actions
}

func newProviderCapabilitiesCmd() *cobra.Command {
	var (
		providerFilter string
		profileFilter  string
	)
	cmd := &cobra.Command{
		Use:   "capabilities",
		Short: "List provider publishing capabilities",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			cfg, client, err := authenticatedRuntime(cmd)
			if err != nil {
				return err
			}
			catalog, err := client.ListCapabilities(cmd.Context())
			if err != nil {
				return err
			}
			filtered := catalog.Capabilities[:0]
			for _, capability := range catalog.Capabilities {
				if providerFilter != "" && capability.Provider != providerFilter {
					continue
				}
				if profileFilter != "" && capability.Profile != profileFilter && capability.OutputProfile != profileFilter {
					continue
				}
				filtered = append(filtered, capability)
			}
			catalog.Capabilities = filtered

			p := printerFrom(cfg)
			if cfg.AsJSON {
				return p.PrintJSON(catalog)
			}
			if len(catalog.Capabilities) == 0 {
				p.Printf("No publishing capabilities match the selected filters.")
				return nil
			}
			rows := make([][]string, 0, len(catalog.Capabilities))
			for _, capability := range catalog.Capabilities {
				rows = append(rows, []string{
					capability.Provider,
					capability.Profile,
					capability.OutputProfile,
					strings.Join(capability.Intents, ","),
					strings.Join(capability.MediaShapes, ","),
					formatOptionalInt(capability.TextLimit),
					strconv.Itoa(capability.Media.MaxCount),
					strconv.Itoa(len(capability.Settings)),
				})
			}
			p.Table([]string{"PROVIDER", "PROFILE", "OUTPUT", "INTENTS", "MEDIA", "TEXT LIMIT", "MAX MEDIA", "SETTINGS"}, rows)
			return nil
		},
	}
	cmd.Flags().StringVar(&providerFilter, "provider", "", "filter by provider key")
	cmd.Flags().StringVar(&profileFilter, "content-profile", "", "filter by input or output content profile")
	return cmd
}

func formatOptionalInt(value int) string {
	if value == 0 {
		return "-"
	}
	return strconv.Itoa(value)
}

func newProviderResolveCmd() *cobra.Command {
	var file string
	cmd := &cobra.Command{
		Use:   "resolve --file <path>",
		Short: "Check formats, settings and readiness for a proposed post",
		Long:  "Resolve publishing capabilities without creating a post. Supply the JSON request for POST /api/v1/capabilities/resolve, including account_ids from the active workspace and ordered segments. The server may query providers.",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			data, err := contentFromFlags(cmd, "", file)
			if err != nil {
				return err
			}
			var input struct {
				AccountIDs []string `json:"account_ids"`
			}
			if err := json.Unmarshal([]byte(data), &input); err != nil {
				return fmt.Errorf("invalid capability request: %w", err)
			}
			if len(input.AccountIDs) == 0 {
				return fmt.Errorf("account_ids must include a connected account ID")
			}
			cfg, client, workspace, err := workspaceRuntime(cmd)
			if err != nil {
				return err
			}
			accounts, err := client.ListAccounts(cmd.Context(), workspace)
			if err != nil {
				return err
			}
			for _, id := range input.AccountIDs {
				if !slices.ContainsFunc(accounts, func(a api.SocialAccount) bool { return a.ID == id }) {
					return fmt.Errorf("account %q is not in the active workspace", id)
				}
			}
			var result json.RawMessage
			if err := client.PostJSON(cmd.Context(), "/api/v1/capabilities/resolve", json.RawMessage(data), &result); err != nil {
				return err
			}
			return printerFrom(cfg).PrintJSON(result)
		},
	}
	cmd.Flags().StringVar(&file, "file", "", "JSON capability request file or '-' for stdin")
	_ = cmd.MarkFlagRequired("file")
	return cmd
}
