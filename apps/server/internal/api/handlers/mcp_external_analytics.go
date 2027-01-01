package handlers

import (
	"context"
	"encoding/json"

	"github.com/openpost/backend/internal/services/analytics"
)

const (
	mcpToolExternalStatus    = "get_external_analytics"
	mcpToolExternalTrack     = "track_external_post"
	mcpToolExternalConfigure = "configure_external_analytics"
)

// SetAnalytics enables the tools that track posts published outside OpenPost.
// Without it they report that tracking is unavailable.
func (h *MCPHandler) SetAnalytics(service *analytics.Service) {
	h.analytics = service
}

func mcpExternalAnalyticsTools() []mcpOperationDefinition {
	tool := func(name, title, description string, properties map[string]any, required []string, mode mcpOperationMode) mcpOperationDefinition {
		properties["workspace_id"] = map[string]any{"type": "string"}
		properties["account_id"] = map[string]any{"type": "string", "minLength": 1, "description": "Account ID from list_accounts."}
		// A change queues a job that reads the network, so it is open world.
		return mcpOperationDescriptor(map[string]any{"name": name, "title": title, "description": description,
			"inputSchema": map[string]any{"type": "object", "properties": properties, "required": append([]string{"workspace_id", "account_id"}, required...), "additionalProperties": false},
		}, mode, false, mode == mcpOperationExecute)
	}
	return []mcpOperationDefinition{
		tool(mcpToolExternalStatus, "Get external post tracking", "Read stored tracking of posts an account published outside OpenPost: whether it is supported, the history choice, how many posts are tracked and measured, the next scan, and the 20 newest links with their status. A link is pending until checked, then tracked, already_tracked (OpenPost published it) or not_found. Makes no provider calls.", map[string]any{}, nil, mcpOperationQuery),
		tool(mcpToolExternalTrack, "Track an external post", "Track the results of one post this account already published outside OpenPost, by its link. Returns at once with the link pending; OpenPost checks in the background that the post belongs to the account. Read get_external_analytics later for the outcome. Leaves automatic tracking and history unchanged. Safe to repeat with the same link.", map[string]any{
			"url": map[string]any{"type": "string", "minLength": 1, "maxLength": 2000, "description": "HTTPS permalink to the post."},
		}, []string{"url"}, mcpOperationExecute),
		tool(mcpToolExternalConfigure, "Configure external post tracking", "Choose whether OpenPost finds and measures posts this account publishes outside OpenPost. Read get_external_analytics first. Direct X tracking incurs costs and requires explicit approval. Returns at once; collection runs in the background. Turning tracking off also drops links that are still pending.", map[string]any{
			"allow_paid_reads": map[string]any{"type": "boolean", "description": "Set true only with explicit user approval to spend the workspace X read budget."},
			"enabled":          map[string]any{"type": "boolean", "description": "Measure external posts for this account."},
			"automatic":        map[string]any{"type": "boolean", "description": "Find posts without being given links. Requires enabled."},
			"history_days":     map[string]any{"type": "integer", "enum": []int{-1, 0, 30, 90, 365}, "description": "Past days to include: -1 for all available history, 0 to start now. Must be 0 unless automatic is true."},
		}, []string{"enabled", "automatic", "history_days"}, mcpOperationExecute),
	}
}

func (h *MCPHandler) callExternalAnalyticsTool(ctx context.Context, userID, name string, args map[string]any) (any, *mcpError) {
	ensureAccess := h.ensureWorkspaceEditAccess
	if name == mcpToolExternalStatus {
		ensureAccess = h.ensureWorkspaceAccess
	}
	if err := ensureAccess(ctx, userID, workspaceIDFromMCPArguments(args)); err != nil {
		return nil, err
	}
	if h.analytics == nil {
		return nil, &mcpError{Code: mcpCodeInternal, Message: "External post tracking is unavailable"}
	}
	var input struct {
		WorkspaceID string `json:"workspace_id"`
		AccountID   string `json:"account_id"`
		URL         string `json:"url"`
		analytics.ExternalAnalyticsChange
	}
	if err := decodeMCPArguments(args, &input); err != nil {
		return nil, &mcpError{Code: mcpCodeInvalidParams, Message: "invalid external analytics arguments"}
	}
	workspaceID := workspaceIDFromMCPArguments(args)
	var (
		state analytics.ExternalAnalyticsState
		err   error
	)
	switch name {
	case mcpToolExternalTrack:
		state, err = h.analytics.TrackExternal(ctx, workspaceActor(ctx, userID), workspaceID, input.AccountID, input.URL)
	case mcpToolExternalConfigure:
		state, err = h.analytics.ConfigureExternal(ctx, workspaceActor(ctx, userID), workspaceID, input.AccountID, input.ExternalAnalyticsChange)
	default:
		state, err = h.analytics.ExternalStatus(ctx, workspaceActor(ctx, userID), workspaceID, input.AccountID)
	}
	out, err := externalResult(state, err)
	if err != nil {
		return nil, mcpErrorFromProblem(err)
	}
	encoded, err := json.Marshal(out.Body)
	if err != nil {
		return nil, &mcpError{Code: mcpCodeInternal, Message: "could not encode the tracking state"}
	}
	return map[string]any{"content": []mcpContent{{Type: "text", Text: string(encoded)}}, "structuredContent": out.Body}, nil
}
