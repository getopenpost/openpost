package handlers

import (
	"context"
	"encoding/json"
	"unicode/utf8"

	"github.com/openpost/backend/internal/models"
)

const mcpToolLookupMentions = "lookup_mentions"

func mcpLookupMentionsTool() mcpOperationDefinition {
	return mcpOperationDescriptor(map[string]any{
		"name": mcpToolLookupMentions, "title": "Find mention targets", "description": "Search people on Bluesky or Mastodon, look up an exact LinkedIn company page vanity name, or find mentions for a Discord bot. Use the returned provider identity and label in settings.mentions, with version 1 and UTF-8 byte ranges in the exact segment body. Never guess identities across providers. Permission and rate-limit failures require recovery, not a different person.",
		"inputSchema": map[string]any{"type": "object", "properties": map[string]any{"workspace_id": map[string]any{"type": "string"}, "account_id": map[string]any{"type": "string"}, "query": map[string]any{"type": "string", "maxLength": 100, "description": "Use at least two characters to search for people. Omit for Discord bot role and broadcast suggestions."}}, "required": []string{"workspace_id", "account_id"}, "additionalProperties": false},
	}, mcpOperationQuery, false, false)
}
func (h *MCPHandler) lookupMCPMentions(ctx context.Context, userID string, args map[string]any) (any, *mcpError) {
	var input struct {
		WorkspaceID string `json:"workspace_id"`
		AccountID   string `json:"account_id"`
		Query       string `json:"query"`
	}
	if err := decodeMCPArguments(args, &input); err != nil || utf8.RuneCountInString(input.Query) > 100 {
		return nil, &mcpError{Code: -32602, Message: "workspace_id and account_id are required, and query must contain at most 100 characters"}
	}
	if err := h.ensureWorkspaceAccess(ctx, userID, input.WorkspaceID); err != nil {
		return nil, err
	}
	var account models.SocialAccount
	if err := h.db.NewSelect().Model(&account).Where("id = ? AND workspace_id = ?", input.AccountID, input.WorkspaceID).Scan(ctx); err != nil {
		return nil, &mcpError{Code: mcpCodeInvalidParams, Kind: problemNotFound, Message: "connected account not found in this workspace"}
	}
	h.providersMu.RLock()
	providers := cloneProviderAdapters(h.providers)
	h.providersMu.RUnlock()
	handler := NewDestinationOptionsHandler(h.db, h.auth, providers, h.tokenSource)
	output, err := handler.lookupAccountMentions(ctx, &MentionLookupInput{AccountID: input.AccountID, Query: input.Query}, userID)
	if err != nil {
		return nil, &mcpError{Code: -32602, Message: err.Error()}
	}
	encoded, _ := json.Marshal(output.Body)
	return map[string]any{"content": []mcpContent{{Type: "text", Text: string(encoded)}}, "structuredContent": output.Body}, nil
}
