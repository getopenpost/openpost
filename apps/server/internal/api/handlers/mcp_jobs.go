package handlers

import (
	"context"
	"fmt"
)

const mcpToolListJobs = "list_jobs"

type mcpListJobsInput struct {
	WorkspaceID string `json:"workspace_id" minLength:"1"`
	Status      string `json:"status,omitempty" enum:"pending,processing,completed,failed"`
	Category    string `json:"category,omitempty" enum:"publishing" doc:"Restrict results to post delivery jobs."`
	RunFrom     string `json:"run_from,omitempty" format:"date-time" doc:"Scheduled to run at or after this timestamp."`
	RunBefore   string `json:"run_before,omitempty" format:"date-time" doc:"Scheduled to run before this timestamp."`
	Limit       int    `json:"limit,omitempty" minimum:"1" maximum:"200" doc:"Page size. Defaults to 50."`
	Cursor      string `json:"cursor,omitempty" doc:"Pass next_cursor with the same filters."`
}

type mcpJobPage struct {
	Jobs       []JobResponse `json:"jobs" nullable:"false"`
	HasMore    bool          `json:"has_more"`
	NextCursor string        `json:"next_cursor"`
	TotalCount int           `json:"total_count" doc:"Matching jobs on the first request. Cursor pages report zero."`
}

func mcpListJobsTool() mcpOperationDefinition {
	return mcpOperationDescriptor(map[string]any{
		"name": mcpToolListJobs, "title": "List jobs",
		"description": "Inspect background jobs in one workspace, latest run time first. Use category publishing for post delivery. Pass next_cursor as cursor while has_more is true.",
		"inputSchema": mcpAuthoringSchema[mcpListJobsInput](),
	}, mcpOperationQuery, false, false)
}

func (h *MCPHandler) listMCPJobs(ctx context.Context, userID string, args map[string]any) (any, *mcpError) {
	var input mcpListJobsInput
	if err := decodeMCPArguments(args, &input); err != nil {
		return nil, &mcpError{Code: mcpCodeInvalidParams, Message: "invalid list_jobs arguments"}
	}
	if rpcErr := h.ensureWorkspaceAccess(ctx, userID, input.WorkspaceID); rpcErr != nil {
		return nil, rpcErr
	}
	page, err := NewJobHandler(h.db, h.auth).listJobs(ctx, &ListJobsInput{
		WorkspaceID: input.WorkspaceID, Status: input.Status, Category: input.Category, RunFrom: input.RunFrom, RunBefore: input.RunBefore, Limit: input.Limit, Cursor: input.Cursor,
	})
	if err != nil {
		return nil, mcpErrorFromProblem(err)
	}
	// Never expose internal payloads through MCP, even for an administrator session.
	for i := range page.Body {
		page.Body[i].Payload = ""
	}
	return map[string]any{
		"content":           []mcpContent{{Type: "text", Text: fmt.Sprintf("Found %d jobs.", len(page.Body))}},
		"structuredContent": mcpJobPage{Jobs: page.Body, HasMore: page.HasMore, NextCursor: page.NextCursor, TotalCount: page.TotalCount},
	}, nil
}
