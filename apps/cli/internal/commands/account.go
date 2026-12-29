package commands

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"net/url"
	"slices"
	"strconv"
	"strings"

	"github.com/spf13/cobra"

	"github.com/openpost/cli/internal/accountpicker"
	"github.com/openpost/cli/internal/api"
)

func newAccountCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "account",
		Short: "Manage connected social accounts",
		Long: "List, rename, and disconnect social accounts. Account slugs are the\n" +
			"preferred selector for --accounts. New accounts are connected in the\n" +
			"OpenPost web UI at <instance>/settings?tab=accounts.",
	}
	cmd.AddCommand(newAccountListCmd())
	cmd.AddCommand(newAccountMentionsCmd())
	cmd.AddCommand(newAccountPublishingOptionsCmd())
	cmd.AddCommand(newAccountRenameCmd())
	cmd.AddCommand(newAccountDisconnectCmd())
	return cmd
}

func newAccountListCmd() *cobra.Command {
	var platform string

	cmd := &cobra.Command{
		Use:   "list",
		Short: "List connected social accounts",
		Long: "List connected social accounts for the active workspace.\n\n" +
			"Use the SLUG column as the preferred selector for --accounts and account rename.",
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			cfg, client, workspaceID, err := workspaceRuntime(cmd)
			if err != nil {
				return err
			}
			accounts, err := client.ListAccounts(cmd.Context(), workspaceID)
			if err != nil {
				return err
			}
			if platform != "" {
				accounts = slices.DeleteFunc(accounts, func(a api.SocialAccount) bool { return a.Platform != platform })
			}

			return printList(cfg, accounts, []string{"ID", "SLUG", "PLATFORM", "USERNAME", "LABEL", "INSTANCE", "ACTIVE"}, emptyAccountsMessage(platform, cfg.Instance), func(acc api.SocialAccount) []string {
				platformLabel := acc.Platform
				if acc.MessagingOnly {
					platformLabel += " (messages only)"
				}
				return []string{
					acc.ID,
					emptyDash(acc.Slug),
					platformLabel,
					emptyDash(acc.AccountUsername),
					emptyDash(acc.Alias),
					emptyDash(acc.InstanceURL),
					yesNo(acc.IsActive),
				}
			})
		},
	}
	cmd.Flags().StringVar(&platform, "platform", "", "filter by platform")
	return cmd
}

func newAccountRenameCmd() *cobra.Command {
	var slug string

	cmd := &cobra.Command{
		Use:   "rename <selector> --slug <new-slug>",
		Short: "Rename a social account slug",
		Long: "Rename a connected account's slug. The selector can be an account id,\n" +
			"slug, platform:username value, bare platform when unambiguous, or mastodon host.",
		Args: cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			if strings.TrimSpace(slug) == "" {
				return fmt.Errorf("--slug is required")
			}
			cfg, client, workspaceID, err := workspaceRuntime(cmd)
			if err != nil {
				return err
			}
			accountIDs, _, err := resolveAccounts(cmd, client, workspaceID, []string{args[0]}, accountpicker.ForManagement)
			if err != nil {
				return err
			}
			account, err := client.UpdateAccount(cmd.Context(), accountIDs[0], api.UpdateAccountInput{Slug: slug})
			if err != nil {
				return err
			}
			return printerFrom(cfg).Resultf(account, "Renamed account %s to slug %s.", account.ID, account.Slug)
		},
	}
	cmd.Flags().StringVar(&slug, "slug", "", "new account slug")
	_ = cmd.MarkFlagRequired("slug")
	return cmd
}

func newAccountDisconnectCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "disconnect <account-id>",
		Short: "Disconnect a social account",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			cfg, client, err := authenticatedRuntime(cmd)
			if err != nil {
				return err
			}
			accountID := args[0]
			ok, err := confirmMutation(cmd, cfg, fmt.Sprintf("Disconnect account %s?", accountID))
			if err != nil {
				return err
			}
			if !ok {
				printerFrom(cfg).Printf("Canceled.")
				return nil
			}
			if err := client.DisconnectAccount(cmd.Context(), accountID); err != nil {
				return err
			}
			return printerFrom(cfg).Resultf(map[string]string{"id": accountID, "status": "disconnected"}, "Disconnected account %s.", accountID)
		},
	}
}

func accountSettingsURL(instance string) string {
	base := normalizeInstanceURL(instance)
	if base == "" {
		return ""
	}
	u, err := url.Parse(base)
	if err != nil || u.Scheme == "" || u.Host == "" {
		return ""
	}
	u.Path = strings.TrimRight(u.Path, "/") + "/settings"
	u.RawQuery = "tab=accounts"
	u.Fragment = ""
	return u.String()
}

func emptyAccountsMessage(platform, instance string) string {
	if platform != "" {
		platform += " "
	}
	message := "No " + platform + "accounts are connected for this workspace. Connect one in the web UI"
	if u := accountSettingsURL(instance); u != "" {
		return message + ": " + u
	}
	return message + "."
}

func confirm(cmd *cobra.Command, prompt string) (bool, error) {
	fmt.Fprintf(cmd.ErrOrStderr(), "%s [y/N] ", prompt)
	line, err := bufio.NewReader(cmd.InOrStdin()).ReadString('\n')
	if err == io.EOF && strings.TrimSpace(line) == "" {
		return false, api.NewCLIError(api.ExitUsage, "confirmation_required", "no confirmation on stdin", "Pass --yes to confirm this action.")
	}
	if err != nil && err != io.EOF {
		return false, err
	}
	switch strings.ToLower(strings.TrimSpace(line)) {
	case "y", "yes":
		return true, nil
	default:
		return false, nil
	}
}

func newAccountMentionsCmd() *cobra.Command {
	var query string
	cmd := &cobra.Command{Use: "mentions <account>", Short: "Find native mention identities for an account", Args: cobra.ExactArgs(1), RunE: func(cmd *cobra.Command, args []string) error {
		cfg, client, workspaceID, _, err := postRuntime(cmd)
		if err != nil {
			return err
		}
		ids, _, err := resolveAccounts(cmd, client, workspaceID, []string{args[0]}, accountpicker.ForManagement)
		if err != nil {
			return err
		}
		result, err := client.LookupAccountMentions(cmd.Context(), ids[0], query)
		if err != nil {
			return err
		}
		return printerFrom(cfg).PrintJSON(result)
	}}
	cmd.Flags().StringVar(&query, "query", "", "Account search or exact LinkedIn company vanity name. Omit for Discord bot role and broadcast suggestions")
	return cmd
}

func newAccountPublishingOptionsCmd() *cobra.Command {
	var search, locale, region, cursor, context string
	var limit int
	cmd := &cobra.Command{
		Use:   "publishing-options <account> <source>",
		Short: "Search a connected account's publishing choices by options_source",
		Args:  cobra.ExactArgs(2),
		RunE: func(cmd *cobra.Command, args []string) error {
			if limit < 1 || limit > 100 {
				return fmt.Errorf("--limit must be from 1 to 100")
			}
			cfg, client, workspace, err := workspaceRuntime(cmd)
			if err != nil {
				return err
			}
			ids, _, err := resolvePostAccounts(cmd, client, workspace, []string{args[0]})
			if err != nil {
				return err
			}
			query := url.Values{}
			for name, value := range map[string]string{"search": search, "locale": locale, "region": region, "cursor": cursor, "context": context} {
				if value != "" {
					query.Set(name, value)
				}
			}
			query.Set("limit", strconv.Itoa(limit))
			path := "/api/v1/accounts/" + url.PathEscape(ids[0]) + "/publishing-options/" + url.PathEscape(args[1])
			var result json.RawMessage
			if err := client.GetJSON(cmd.Context(), path+"?"+query.Encode(), &result); err != nil {
				return err
			}
			return printerFrom(cfg).PrintJSON(result)
		},
	}
	flags := cmd.Flags()
	flags.StringVar(&search, "search", "", "filter by label, or enter an exact Instagram professional username")
	flags.StringVar(&locale, "locale", "", "label locale (default en)")
	flags.StringVar(&region, "region", "", "two-letter region (default US)")
	flags.StringVar(&cursor, "cursor", "", "next_cursor from the previous response")
	flags.StringVar(&context, "context", "", "output profile or setting context")
	flags.IntVar(&limit, "limit", 25, "page size, from 1 to 100")
	return cmd
}
