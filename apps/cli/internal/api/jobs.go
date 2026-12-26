package api

import "context"

type Job struct {
	ID            string `json:"id"`
	Type          string `json:"type"`
	Payload       string `json:"payload"`
	Status        string `json:"status"`
	RunAt         string `json:"run_at"`
	Attempts      int    `json:"attempts"`
	MaxAttempts   int    `json:"max_attempts"`
	LastError     string `json:"last_error,omitempty"`
	CreatedAt     string `json:"created_at"`
	PublicationID string `json:"publication_id,omitempty"`
	RenditionID   string `json:"rendition_id,omitempty"`
	Platform      string `json:"platform,omitempty"`
	LockedAt      string `json:"locked_at,omitempty"`
}

type ListJobsInput struct {
	Category    string
	Cursor      string
	RunFrom     string
	RunBefore   string
	Status      string
	Limit       int
	Offset      int
	WorkspaceID string
}

func (c *Client) ListJobs(ctx context.Context, in ListJobsInput) (*Page[Job], error) {
	page, err := getPage[Job](ctx, c, "/api/v1/jobs", listQuery(in.Limit, in.Offset, map[string]string{
		"status": in.Status, "workspace_id": in.WorkspaceID,
		"category": in.Category, "cursor": in.Cursor,
		"run_from": in.RunFrom, "run_before": in.RunBefore,
	}))
	// Jobs skip the count on cursor pages and report zero.
	if err == nil && in.Cursor != "" {
		page.Total = nil
	}
	return page, err
}
