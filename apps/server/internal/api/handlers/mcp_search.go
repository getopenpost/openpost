package handlers

import (
	"context"
	"encoding/json"

	"github.com/openpost/backend/internal/services/search"
)

const mcpToolSearchWorkspace = "search_workspace"

type mcpSearchInput struct {
	WorkspaceID string        `json:"workspace_id" minLength:"1"`
	Text        string        `json:"q" minLength:"1" maxLength:"200" doc:"Words to look for. Quotes ask for a phrase and a minus leaves a word out."`
	Kinds       []search.Kind `json:"kinds,omitempty" nullable:"false" enum:"post,message,note,link,media,account" doc:"Only these kinds."`
	Platform    string        `json:"platform,omitempty" maxLength:"64" doc:"Only posts, messages and accounts of this network."`
	From        string        `json:"from,omitempty" format:"date-time" doc:"Only what happened at or after this time."`
	Before      string        `json:"before,omitempty" format:"date-time" doc:"Only what happened before this time."`
	Sort        string        `json:"sort,omitempty" enum:"best,newest" doc:"Defaults to best."`
	Limit       int           `json:"limit,omitempty" minimum:"1" maximum:"200" doc:"Results of each kind. Defaults to 20."`
}

func mcpSearchWorkspaceTool() mcpOperationDefinition {
	return mcpOperationDescriptor(map[string]any{
		"name": mcpToolSearchWorkspace, "title": "Search a workspace",
		"description": "Find posts with their variants and thread parts, comments and messages, notes, tracked links, media and accounts by their words. Every word must match the start of a word; accents and case do not matter. Each result quotes the words around the match and says where they are. close means there was no exact match and these are near spellings.",
		"inputSchema": mcpAuthoringSchema[mcpSearchInput](),
	}, mcpOperationQuery, false, false)
}

func (h *MCPHandler) searchWorkspace(ctx context.Context, userID string, args map[string]any) (any, *mcpError) {
	if err := h.ensureWorkspaceAccess(ctx, userID, workspaceIDFromMCPArguments(args)); err != nil {
		return nil, err
	}
	var input mcpSearchInput
	if err := decodeMCPArguments(args, &input); err != nil {
		return nil, &mcpError{Code: -32602, Message: "invalid search arguments"}
	}
	if input.Limit == 0 {
		input.Limit = 20
	}
	out, err := newSearchHandler(h.db).search(ctx, &SearchInput{
		WorkspaceID: input.WorkspaceID, Text: input.Text, Kinds: input.Kinds, Platform: input.Platform,
		From: input.From, Before: input.Before, Sort: input.Sort, Limit: input.Limit,
	})
	if err != nil {
		return nil, mcpErrorFromProblem(err)
	}
	encoded, err := json.Marshal(out.Body)
	if err != nil {
		return nil, &mcpError{Code: mcpCodeInternal, Message: "could not encode the results"}
	}
	return map[string]any{"content": []mcpContent{{Type: "text", Text: string(encoded)}}, "structuredContent": out.Body}, nil
}
