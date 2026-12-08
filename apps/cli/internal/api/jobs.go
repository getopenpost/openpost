package api

import (
	"context"
	"net/http"
	"net/url"
	"strconv"
)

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
	v := url.Values{}
	if in.Status != "" {
		v.Set("status", in.Status)
	}
	if in.Limit > 0 {
		v.Set("limit", strconv.Itoa(in.Limit))
	}
	if in.Offset > 0 {
		v.Set("offset", strconv.Itoa(in.Offset))
	}
	if in.WorkspaceID != "" {
		v.Set("workspace_id", in.WorkspaceID)
	}
	path := "/api/v1/jobs"
	if encoded := v.Encode(); encoded != "" {
		path += "?" + encoded
	}
	return doJSONSlice[Job](ctx, c, http.MethodGet, path, nil)
}
