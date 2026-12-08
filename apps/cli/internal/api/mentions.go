package api

import (
	"context"
	"net/url"
)

type MentionTarget struct {
	Provider  string `json:"provider"`
	Kind      string `json:"kind"`
	ID        string `json:"id"`
	Authority string `json:"authority,omitempty"`
	Handle    string `json:"handle,omitempty"`
}
type MentionSpan struct {
	Start  int           `json:"start"`
	End    int           `json:"end"`
	Text   string        `json:"text"`
	Target MentionTarget `json:"target"`
}
type Mentions struct {
	Version int           `json:"version"`
	Spans   []MentionSpan `json:"spans"`
}
type MentionCandidate struct {
	Label  string        `json:"label"`
	Detail string        `json:"detail"`
	Target MentionTarget `json:"target"`
}
type MentionLookup struct {
	Candidates []MentionCandidate `json:"candidates"`
	Mode       string             `json:"mode"`
}

func (c *Client) LookupAccountMentions(ctx context.Context, accountID, query string) (*MentionLookup, error) {
	var result MentionLookup
	err := c.GetJSON(ctx, "/api/v1/accounts/"+url.PathEscape(accountID)+"/mentions?query="+url.QueryEscape(query), &result)
	return &result, err
}
