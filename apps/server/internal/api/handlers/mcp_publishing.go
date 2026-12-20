package handlers

import (
	"context"
	"maps"
	"strings"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/uptrace/bun"
)

const (
	mcpToolResolveCapabilities = "resolve_publishing_capabilities"
	mcpToolSearchOptions       = "search_account_publishing_options"
)

func (h *MCPHandler) SetPublishingHandlers(resolver *CapabilityResolverHandler, options *DestinationOptionsHandler) {
	h.capabilityResolver = resolver
	h.destinationOptions = options
}

func mcpBodySchema[T any](_ T) map[string]any { return mcpAuthoringSchema[T]() }

func mcpResolveCapabilitiesTool() mcpOperationDefinition {
	schema := mcpBodySchema(ResolveCapabilitiesInput{}.Body)
	schema["properties"].(map[string]any)["workspace_id"] = map[string]any{"type": "string", "minLength": 1}
	schema["required"] = []string{"workspace_id", "account_ids", "segments"}
	return mcpOperationDescriptor(map[string]any{
		"name": mcpToolResolveCapabilities, "title": "Resolve publishing capabilities",
		"description": "Check account formats, media and text limits, required settings, validation issues and publishing readiness for proposed post segments. May query providers. Use search_account_publishing_options for account-specific choices.",
		"inputSchema": schema,
	}, mcpOperationQuery, false, true)
}

type mcpSearchOptionsInput struct {
	WorkspaceID string `json:"workspace_id" minLength:"1"`
	AccountID   string `json:"account_id" minLength:"1"`
	Source      string `json:"source" minLength:"1" doc:"Option source from the account's publishing settings."`
	Search      string `json:"search,omitempty" doc:"Match labels. For instagram_professional_accounts, supply an exact professional username."`
	Locale      string `json:"locale,omitempty" doc:"Locale for labels. Defaults to en."`
	Region      string `json:"region,omitempty" doc:"Two-letter region. Defaults to US."`
	Context     string `json:"context,omitempty" doc:"Output profile or setting context."`
	Cursor      string `json:"cursor,omitempty" doc:"Pass the previous next_cursor with the same filters."`
	Limit       int    `json:"limit,omitempty" minimum:"1" maximum:"100" doc:"Page size. Defaults to 25."`
}

func mcpSearchOptionsTool() mcpOperationDefinition {
	return mcpOperationDescriptor(map[string]any{
		"name": mcpToolSearchOptions, "title": "Search account publishing options",
		"description": "Search a connected account's publishing options, such as boards or playlists. May contact the provider. Use returned values in destination settings.",
		"inputSchema": mcpAuthoringSchema[mcpSearchOptionsInput](),
	}, mcpOperationQuery, false, true)
}

func (h *MCPHandler) checkMCPPublishingAccounts(ctx context.Context, userID, workspaceID string, ids []string) *mcpError {
	if rpcErr := h.ensureWorkspaceAccess(ctx, userID, workspaceID); rpcErr != nil {
		return rpcErr
	}
	if len(ids) == 0 {
		return &mcpError{Code: mcpCodeInvalidParams, Message: "Select at least one social account."}
	}
	count, err := h.db.NewSelect().Model((*models.SocialAccount)(nil)).Where("workspace_id = ? AND is_active = ? AND id IN (?)", workspaceID, true, bun.List(ids)).Count(ctx)
	if err != nil {
		return &mcpError{Code: mcpCodeInternal, Message: "failed to check connected accounts"}
	}
	if int(count) != len(ids) {
		return &mcpError{Code: mcpCodeInvalidParams, Kind: problemNotFound, Message: "connected account not found in this workspace"}
	}
	if err := requireExternalAccountGrants(ctx, h.db, workspaceID, ids); err != nil {
		return mcpErrorFromProblem(err)
	}
	return nil
}

func (h *MCPHandler) resolveMCPCapabilities(ctx context.Context, userID string, args map[string]any) (any, *mcpError) {
	workspaceID := workspaceIDFromMCPArguments(args)
	body := maps.Clone(args)
	delete(body, "workspace_id")
	input := &ResolveCapabilitiesInput{}
	if err := decodeMCPArguments(body, &input.Body); err != nil || len(input.Body.Segments) == 0 {
		return nil, &mcpError{Code: mcpCodeInvalidParams, Message: "Provide at least one post segment and valid publishing settings."}
	}
	if rpcErr := h.checkMCPPublishingAccounts(ctx, userID, workspaceID, input.Body.AccountIDs); rpcErr != nil {
		return nil, rpcErr
	}
	if h.capabilityResolver == nil {
		return nil, &mcpError{Code: mcpCodeInternal, Message: "publishing capabilities are unavailable"}
	}
	out, err := h.capabilityResolver.resolvePublishingCapabilities(ctx, input)
	if err != nil {
		return nil, mcpErrorFromProblem(err)
	}
	return map[string]any{"content": []mcpContent{{Type: "text", Text: "Publishing capabilities resolved."}}, "structuredContent": out.Body}, nil
}

func (h *MCPHandler) searchMCPOptions(ctx context.Context, userID string, args map[string]any) (any, *mcpError) {
	input := mcpSearchOptionsInput{Locale: "en", Region: "US", Limit: 25}
	if err := decodeMCPArguments(args, &input); err != nil || strings.TrimSpace(input.Source) == "" {
		return nil, &mcpError{Code: mcpCodeInvalidParams, Message: "Provide a publishing option source."}
	}
	if rpcErr := h.checkMCPPublishingAccounts(ctx, userID, input.WorkspaceID, []string{input.AccountID}); rpcErr != nil {
		return nil, rpcErr
	}
	if h.destinationOptions == nil {
		return nil, &mcpError{Code: mcpCodeInternal, Message: "publishing options are unavailable"}
	}
	out, err := h.destinationOptions.searchAccountPublishingOptions(ctx, &PublishingOptionsInput{
		AccountID: input.AccountID, Source: input.Source, Search: input.Search, Locale: input.Locale, Region: input.Region, Context: input.Context, Cursor: input.Cursor, Limit: input.Limit,
	})
	if err != nil {
		return nil, mcpErrorFromProblem(err)
	}
	if out.Body.Options == nil {
		out.Body.Options = []platform.DestinationOption{}
	}
	return map[string]any{"content": []mcpContent{{Type: "text", Text: "Publishing options loaded."}}, "structuredContent": out.Body}, nil
}
