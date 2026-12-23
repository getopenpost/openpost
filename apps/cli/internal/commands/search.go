package commands

import (
	"encoding/json"
	"fmt"
	"strings"

	"github.com/openpost/cli/internal/api"
	"github.com/spf13/cobra"
)

func newSearchCmd() *cobra.Command {
	var options api.SearchOptions
	cmd := &cobra.Command{
		Use: "search <words>", Short: "Search posts, messages, notes, links, media and accounts", Args: cobra.MinimumNArgs(1),
		Long:    "Search the Workspace. Every word must match the start of a word; accents and case do not matter. Quote a phrase inside the words, or put a minus before a word to leave it out. Pass --json for dates, networks and where each match is.",
		Example: "openpost search spring launch\nopenpost search '\"spring launch\" -draft' --kind post --sort newest",
		RunE: func(cmd *cobra.Command, args []string) error {
			if options.Limit < 1 || options.Limit > 200 {
				return fmt.Errorf("--limit must be from 1 to 200")
			}
			cfg, client, workspace, err := workspaceRuntime(cmd)
			if err != nil {
				return err
			}
			var raw json.RawMessage
			if err := client.Search(cmd.Context(), workspace, strings.Join(args, " "), options, &raw); err != nil {
				return err
			}
			var found struct {
				Close  bool               `json:"close"`
				Groups []api.FindingGroup `json:"groups"`
			}
			if err := json.Unmarshal(raw, &found); err != nil {
				return fmt.Errorf("decode search: %w", err)
			}
			var rows [][]string
			for _, group := range found.Groups {
				for _, result := range group.Results {
					rows = append(rows, []string{group.Kind, result.ID, findingText(result)})
				}
			}
			printer := printerFrom(cfg)
			if err := printer.ResultTable(raw, []string{"KIND", "ID", "TEXT"}, rows); err != nil {
				return err
			}
			if found.Close && !cfg.AsJSON {
				printer.Printf("No exact match. These are close.")
			}
			return nil
		},
	}
	cmd.Flags().StringSliceVar(&options.Kinds, "kind", nil, "post, message, note, link, media or account; repeat or separate with commas")
	cmd.Flags().StringVar(&options.Platform, "platform", "", "only posts, messages and accounts of this network")
	cmd.Flags().StringVar(&options.From, "from", "", "only what happened at or after this RFC 3339 time")
	cmd.Flags().StringVar(&options.Before, "before", "", "only what happened before this RFC 3339 time")
	cmd.Flags().StringVar(&options.Sort, "sort", "best", "best or newest")
	cmd.Flags().IntVar(&options.Limit, "limit", 20, "results of each kind, from 1 to 200")
	return cmd
}

// findingText is the words around the match on one line, or the title when the match is there.
func findingText(result api.Finding) string {
	var quote strings.Builder
	for _, part := range result.Excerpt {
		quote.WriteString(part.Text)
	}
	if quote.Len() == 0 {
		quote.WriteString(result.Title)
	}
	return strings.Join(strings.Fields(quote.String()), " ")
}
