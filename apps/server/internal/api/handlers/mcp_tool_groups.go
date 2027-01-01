package handlers

import (
	"context"
	"fmt"
	"maps"
	"slices"
	"strings"
)

// mcpToolGroup categorizes every canonical MCP operation for listing filters
// (?tools=...) and search_operations group browsing.
type mcpToolGroup string

const (
	mcpGroupCore       mcpToolGroup = "core"
	mcpGroupPublishing mcpToolGroup = "publishing"
	mcpGroupIdeas      mcpToolGroup = "ideas"
	mcpGroupInbox      mcpToolGroup = "inbox"
	mcpGroupLinks      mcpToolGroup = "links"
	mcpGroupMedia      mcpToolGroup = "media"
	mcpGroupVideo      mcpToolGroup = "video"
	mcpGroupImage      mcpToolGroup = "image"
	mcpGroupStyles     mcpToolGroup = "styles"
	mcpGroupInsights   mcpToolGroup = "insights"
)

// mcpToolGroupInfo describes one selectable tool group for discovery, errors,
// and docs generation.
type mcpToolGroupInfo struct {
	Name               mcpToolGroup `json:"name"`
	Label              string       `json:"label"`
	Description        string       `json:"description"`
	RequiresOpenEditor bool         `json:"requires_open_editor,omitempty"`
}

// mcpToolGroups is the ordered, authoritative list of MCP tool groups.
var mcpToolGroups = []mcpToolGroupInfo{
	{Name: mcpGroupCore, Label: "Core", Description: "Workspaces, accounts, workspace search, provider catalog, and help links."},
	{Name: mcpGroupPublishing, Label: "Publishing", Description: "Posts, destination variants, validation, scheduling, publishing, and retries."},
	{Name: mcpGroupIdeas, Label: "Ideas", Description: "Scratchpad notes, inspiration, weekly plans, and writing context."},
	{Name: mcpGroupInbox, Label: "Inbox", Description: "Comments, mentions, reviews, and moderation."},
	{Name: mcpGroupLinks, Label: "Links", Description: "Tracked short links, branded domains, QR codes, and click reports."},
	{Name: mcpGroupMedia, Label: "Media", Description: "Workspace media library, uploads, generated videos, images and audio, image fitting, and cleanup."},
	{Name: mcpGroupVideo, Label: "Video", Description: "Connected Video Editor projects, timelines, footage analysis, editing, and export.", RequiresOpenEditor: true},
	{Name: mcpGroupImage, Label: "Image", Description: "Connected Image Editor designs, inspection, editing, and export.", RequiresOpenEditor: true},
	{Name: mcpGroupStyles, Label: "Styles", Description: "Editor libraries, saved styles, and editing preferences."},
	{Name: mcpGroupInsights, Label: "Insights", Description: "Post metrics, external post tracking, lifecycle events, jobs, and provider readiness."},
}

// mcpCoreOperationOrder lists the everyday operations advertised directly on
// default /mcp, in one place so the default set is easy to adjust.
var mcpCoreOperationOrder = []string{
	mcpToolWorkspaces,
	mcpToolAccounts,
	mcpToolListPubs,
	mcpToolGetPub,
	mcpToolCreatePub,
	mcpToolUpdatePub,
	mcpToolPubRenditions,
	mcpToolSchedulePub,
	mcpToolPublishPubNow,
	mcpToolListMedia,
	mcpToolInboxList,
	mcpToolInboxAction,
	"editor_sessions",
	"editor_context",
	"editor_reference",
	"timeline_inspect",
	"media_library",
	"video_edit",
	"preview_render",
}

var mcpCoreOperations = func() map[string]bool {
	set := make(map[string]bool, len(mcpCoreOperationOrder))
	for _, name := range mcpCoreOperationOrder {
		set[name] = true
	}
	return set
}()

// mcpOperationGroupMap assigns every canonical operation to one group.
// A test fails when any operation in mcpOperationCatalog() is missing or uses
// an unknown group.
var mcpOperationGroupMap = map[string]mcpToolGroup{
	// Core
	mcpToolWorkspaces:      mcpGroupCore,
	mcpToolAccounts:        mcpGroupCore,
	mcpToolSearchWorkspace: mcpGroupCore,
	mcpToolProviders:       mcpGroupCore,
	mcpToolDashboardLink:   mcpGroupCore,
	mcpToolSearchDocs:      mcpGroupCore,

	// Publishing
	mcpToolListPubs:            mcpGroupPublishing,
	mcpToolGetPub:              mcpGroupPublishing,
	mcpToolCreatePub:           mcpGroupPublishing,
	mcpToolUpdatePub:           mcpGroupPublishing,
	mcpToolPubRenditions:       mcpGroupPublishing,
	mcpToolValidatePub:         mcpGroupPublishing,
	mcpToolSchedulePub:         mcpGroupPublishing,
	mcpToolPublishPubNow:       mcpGroupPublishing,
	mcpToolCancelPub:           mcpGroupPublishing,
	mcpToolDeletePub:           mcpGroupPublishing,
	mcpToolDeletePosts:         mcpGroupPublishing,
	mcpToolSuggestSlot:         mcpGroupPublishing,
	mcpToolRetryFailed:         mcpGroupPublishing,
	mcpToolRetryOne:            mcpGroupPublishing,
	mcpToolReplyRendition:      mcpGroupPublishing,
	mcpToolPreviewTextCard:     mcpGroupPublishing,
	mcpToolResolveCapabilities: mcpGroupPublishing,
	mcpToolSearchOptions:       mcpGroupPublishing,
	mcpToolLookupMentions:      mcpGroupPublishing,

	// Ideas (Scratchpad and weekly planning)
	mcpToolContentWeek:      mcpGroupIdeas,
	mcpToolListScratchpad:   mcpGroupIdeas,
	mcpToolGetScratchpad:    mcpGroupIdeas,
	mcpToolCreateScratchpad: mcpGroupIdeas,
	mcpToolUpdateScratchpad: mcpGroupIdeas,
	mcpToolPlanScratchpad:   mcpGroupIdeas,
	mcpToolLinkScratchpad:   mcpGroupIdeas,
	mcpToolDraftScratchpad:  mcpGroupIdeas,
	mcpToolWritingContext:   mcpGroupIdeas,

	// Inbox
	mcpToolInboxList:     mcpGroupInbox,
	mcpToolInboxGet:      mcpGroupInbox,
	mcpToolInboxRefresh:  mcpGroupInbox,
	mcpToolInboxState:    mcpGroupInbox,
	mcpToolInboxRead:     mcpGroupInbox,
	mcpToolInboxAction:   mcpGroupInbox,
	mcpToolComments:      mcpGroupInbox,
	mcpToolReplyComment:  mcpGroupInbox,
	mcpToolHideComment:   mcpGroupInbox,
	mcpToolDeleteComment: mcpGroupInbox,

	// Links
	mcpToolLinkList:   mcpGroupLinks,
	mcpToolLinkCreate: mcpGroupLinks,
	mcpToolLinkUpdate: mcpGroupLinks,
	mcpToolLinkDomain: mcpGroupLinks,
	mcpToolLinkQR:     mcpGroupLinks,
	mcpToolLinkReport: mcpGroupLinks,

	// Media
	mcpToolListMedia:    mcpGroupMedia,
	mcpToolGetMedia:     mcpGroupMedia,
	mcpToolUploadURL:    mcpGroupMedia,
	mcpToolUploadBase64: mcpGroupMedia,
	mcpToolPrepareImage: mcpGroupMedia,
	mcpToolUpdateMedia:  mcpGroupMedia,
	mcpToolDeleteMedia:  mcpGroupMedia,

	mcpToolGenerationModels:   mcpGroupMedia,
	mcpToolGenerationEstimate: mcpGroupMedia,
	mcpToolGenerationStart:    mcpGroupMedia,
	mcpToolGenerationStatus:   mcpGroupMedia,

	// Video (and shared connected editor sessions/exports/history)
	"editor_sessions":        mcpGroupVideo,
	"editor_context":         mcpGroupVideo,
	"editor_reference":       mcpGroupVideo,
	"editor_reveal":          mcpGroupVideo,
	"project_list":           mcpGroupVideo,
	"project_create":         mcpGroupVideo,
	"project_open":           mcpGroupVideo,
	"timeline_inspect":       mcpGroupVideo,
	"item_inspect":           mcpGroupVideo,
	"transcript_inspect":     mcpGroupVideo,
	"review_inspect":         mcpGroupVideo,
	"media_library":          mcpGroupVideo,
	"media_inspect":          mcpGroupVideo,
	"media_search":           mcpGroupVideo,
	"media_analysis":         mcpGroupVideo,
	"media_analysis_status":  mcpGroupVideo,
	"media_frame":            mcpGroupVideo,
	"media_storyboard":       mcpGroupVideo,
	"audio_analyze":          mcpGroupVideo,
	"media_overview":         mcpGroupVideo,
	"media_parts":            mcpGroupVideo,
	"scene_analysis":         mcpGroupVideo,
	"scene_analysis_status":  mcpGroupVideo,
	"scene_search":           mcpGroupVideo,
	"scene_inspect":          mcpGroupVideo,
	"video_edit":             mcpGroupVideo,
	"preview_render":         mcpGroupVideo,
	"preview_storyboard":     mcpGroupVideo,
	"preview_audio":          mcpGroupVideo,
	"export_preflight":       mcpGroupVideo,
	"export_start":           mcpGroupVideo,
	"editor_job_status":      mcpGroupVideo,
	"editor_job_cancel":      mcpGroupVideo,
	"editor_history_inspect": mcpGroupVideo,
	"editor_history":         mcpGroupVideo,

	// Image
	"image_inspect": mcpGroupImage,
	"image_edit":    mcpGroupImage,

	// Styles (libraries, saved styles, and preferences)
	"library_read":       mcpGroupStyles,
	"library_manage":     mcpGroupStyles,
	"style_read":         mcpGroupStyles,
	"style_manage":       mcpGroupStyles,
	"preferences_get":    mcpGroupStyles,
	"preferences_manage": mcpGroupStyles,

	// Insights
	mcpToolPostMetrics:       mcpGroupInsights,
	mcpToolExternalStatus:    mcpGroupInsights,
	mcpToolExternalTrack:     mcpGroupInsights,
	mcpToolExternalConfigure: mcpGroupInsights,
	mcpToolPubEvents:         mcpGroupInsights,
	mcpToolListJobs:          mcpGroupInsights,
	mcpToolReadiness:         mcpGroupInsights,
}

// mcpSharedEditorOperations also work in the Image Editor, so the image group lists them.
var mcpSharedEditorOperations = map[string]bool{
	"editor_reveal":          true,
	"project_list":           true,
	"project_create":         true,
	"project_open":           true,
	"export_start":           true,
	"editor_job_status":      true,
	"editor_job_cancel":      true,
	"editor_history_inspect": true,
	"editor_history":         true,
}

func (selection mcpToolsSelection) lists(operation mcpOperationDefinition) bool {
	name, _ := operation.Descriptor["name"].(string)
	return operation.Core || selection.Groups[operation.Group] ||
		(selection.Groups[mcpGroupImage] && mcpSharedEditorOperations[name])
}

func mcpValidToolGroup(group mcpToolGroup) bool {
	for _, info := range mcpToolGroups {
		if info.Name == group {
			return true
		}
	}
	return false
}

func mcpValidToolGroupNames() []string {
	names := make([]string, 0, len(mcpToolGroups))
	for _, info := range mcpToolGroups {
		names = append(names, string(info.Name))
	}
	return names
}

func mcpOperationRequiresOpenEditor(name string) bool {
	switch name {
	case "editor_context", "editor_reveal",
		"project_list", "project_create", "project_open",
		"timeline_inspect", "item_inspect", "transcript_inspect", "review_inspect",
		"image_inspect", "image_edit",
		"media_library", "media_inspect", "media_search",
		"media_analysis", "media_analyze", "media_analysis_status", "media_analysis_cancel",
		"media_frame", "media_storyboard", "audio_analyze", "media_overview", "media_parts",
		"scene_analysis", "scene_analyze", "scene_analysis_status", "scene_analysis_cancel",
		"scene_search", "scene_inspect",
		"video_edit",
		"preview_render", "preview_storyboard", "preview_audio",
		"export_preflight", "export_start", "export_status", "export_cancel",
		"editor_history_inspect", "editor_history", "editor_history_undo", "editor_history_redo",
		"library_read", "library_search", "library_inspect",
		"library_manage", "library_apply", "library_save",
		"style_capture", "style_preview":
		return true
	default:
		return false
	}
}

func decorateMCPOperationMetadata(ops []mcpOperationDefinition) []mcpOperationDefinition {
	for i := range ops {
		name, _ := ops[i].Descriptor["name"].(string)
		ops[i].Group = mcpOperationGroupMap[name]
		ops[i].Core = mcpCoreOperations[name]
		ops[i].RequiresEditor = mcpOperationRequiresOpenEditor(name)
	}
	return ops
}

// mcpToolsSelection represents a parsed ?tools=... query on /mcp.
type mcpToolsSelection struct {
	Explicit bool
	All      bool
	Groups   map[mcpToolGroup]bool
}

// parseMCPToolsQuery parses the ?tools= parameter. Empty means the default
// listing (core plus routing tools). "all" lists every canonical operation.
// Named groups list core plus those groups. Unknown names return a clear error
// naming every valid value.
func parseMCPToolsQuery(raw string) (mcpToolsSelection, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return mcpToolsSelection{}, nil
	}
	selection := mcpToolsSelection{
		Explicit: true,
		Groups:   map[mcpToolGroup]bool{},
	}
	var unknown []string
	var sawAny bool
	for _, part := range strings.Split(raw, ",") {
		token := strings.ToLower(strings.TrimSpace(part))
		if token == "" {
			continue
		}
		sawAny = true
		if token == "all" {
			selection.All = true
			continue
		}
		group := mcpToolGroup(token)
		if !mcpValidToolGroup(group) {
			if !slices.Contains(unknown, token) {
				unknown = append(unknown, token)
			}
			continue
		}
		selection.Groups[group] = true
	}
	if len(unknown) > 0 {
		valid := append([]string{"all"}, mcpValidToolGroupNames()...)
		return mcpToolsSelection{}, fmt.Errorf(
			"unknown MCP tool group %q; valid values are: %s",
			strings.Join(unknown, ", "),
			strings.Join(valid, ", "),
		)
	}
	if !sawAny {
		return mcpToolsSelection{}, nil
	}
	return selection, nil
}

// mcpIDOnlyTools accepts an optional workspace_id without failing strict JSON
// decoding, while still enforcing workspace access and matching the resource.
var mcpIDOnlyTools = map[string]bool{
	mcpToolGetPub:          true,
	mcpToolUpdatePub:       true,
	mcpToolPubRenditions:   true,
	mcpToolReplyRendition:  true,
	mcpToolValidatePub:     true,
	mcpToolSchedulePub:     true,
	mcpToolCancelPub:       true,
	mcpToolPublishPubNow:   true,
	mcpToolDeletePub:       true,
	mcpToolRetryFailed:     true,
	mcpToolRetryOne:        true,
	mcpToolPubEvents:       true,
	mcpToolComments:        true,
	mcpToolReplyComment:    true,
	mcpToolHideComment:     true,
	mcpToolDeleteComment:   true,
	mcpToolPostMetrics:     true,
	mcpToolGetMedia:        true,
	mcpToolUpdateMedia:     true,
	mcpToolDeleteMedia:     true,
	mcpToolPrepareImage:    true,
	mcpToolPreviewTextCard: true,
}

func mcpAllowOptionalWorkspaceID(schema map[string]any) {
	if schema["type"] != "object" {
		return
	}
	properties, ok := schema["properties"].(map[string]any)
	if !ok {
		return
	}
	if _, hasWS := properties["workspace_id"]; hasWS {
		return
	}
	for _, idField := range []string{"post_id", "variant_id", "media_id", "comment_id", "social_account_id"} {
		if _, hasID := properties[idField]; hasID {
			properties["workspace_id"] = map[string]any{"type": "string"}
			return
		}
	}
}

func (h *MCPHandler) checkOptionalWorkspaceID(ctx context.Context, userID, operation string, args map[string]any) (context.Context, map[string]any, *mcpError) {
	if !mcpIDOnlyTools[operation] || args == nil {
		return ctx, args, nil
	}
	raw, exists := args["workspace_id"]
	if !exists {
		return ctx, args, nil
	}
	workspaceID, _ := raw.(string)
	workspaceID = strings.TrimSpace(workspaceID)
	cleaned := maps.Clone(args)
	delete(cleaned, "workspace_id")
	if workspaceID == "" {
		return ctx, cleaned, nil
	}
	if rpcErr := h.ensureWorkspaceAccess(ctx, userID, workspaceID); rpcErr != nil {
		return ctx, cleaned, rpcErr
	}
	// Narrow context scope so the downstream resource load rejects an ID from a different workspace.
	return contextWithMCPWorkspaceScope(ctx, workspaceID), cleaned, nil
}
