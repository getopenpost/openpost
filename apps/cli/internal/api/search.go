package api

import (
	"context"
	"strings"
)

type FindingGroup struct {
	Kind    string    `json:"kind"`
	Results []Finding `json:"results"`
}

type Finding struct {
	ID      string `json:"id"`
	Title   string `json:"title"`
	Excerpt []struct {
		Text string `json:"text"`
	} `json:"excerpt"`
}

type SearchOptions struct {
	Kinds                        []string
	Platform, From, Before, Sort string
	Limit                        int
}

// Search decodes the results into out, so JSON output can keep every field.
func (c *Client) Search(ctx context.Context, workspaceID, text string, options SearchOptions, out any) error {
	query := listQuery(options.Limit, 0, map[string]string{
		"workspace_id": workspaceID, "q": text, "kind": strings.Join(options.Kinds, ","), "platform": options.Platform,
		"from": options.From, "before": options.Before, "sort": options.Sort,
	})
	return c.GetJSON(ctx, "/api/v1/search?"+query.Encode(), out)
}
