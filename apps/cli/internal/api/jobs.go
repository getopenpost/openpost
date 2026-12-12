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
	LockedAt      string `json:"locked_at,omitempty"`
}

type ListJobsInput struct {
	Status      string
	Limit       int
	Offset      int
	WorkspaceID string
}

func (c *Client) ListJobs(ctx context.Context, in ListJobsInput) ([]Job, error) {
	return getList[Job](ctx, c, "/api/v1/jobs", listQuery(in.Limit, in.Offset, map[string]string{
		"status": in.Status, "workspace_id": in.WorkspaceID,
	}))
}
