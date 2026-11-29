package handlers

import (
	"context"
	"database/sql"
	"fmt"
	"net/url"
	"sort"
	"strings"
	"time"

	"github.com/openpost/backend/internal/models"
)

type mcpWorkspace struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Role      string `json:"role"`
	CreatedAt string `json:"created_at"`
}

func (h *MCPHandler) listWorkspaces(ctx context.Context, userID string) (any, *mcpError) {
	var rows []struct {
		models.Workspace `bun:",extend"`
		Role             string `bun:"role"`
	}
	query := h.db.NewSelect().
		Model(&rows).
		ColumnExpr("workspace.*").
		ColumnExpr("wm.role").
		Join("JOIN workspace_members AS wm ON wm.workspace_id = workspace.id").
		Where("wm.user_id = ? AND wm.status = ?", userID, models.WorkspaceMemberStatusActive)
	if workspaceID := mcpWorkspaceScopeFromContext(ctx); workspaceID != "" {
		query = query.Where("workspace.id = ?", workspaceID)
	}
	err := query.OrderExpr("workspace.created_at ASC").Scan(ctx)
	if err != nil && err != sql.ErrNoRows {
		return nil, &mcpError{Code: -32603, Message: "failed to list workspaces"}
	}

	workspaces := make([]mcpWorkspace, 0, len(rows))
	names := make([]string, 0, len(rows))
	for _, row := range rows {
		allowed, accessErr := workspaceReadAllowed(ctx, h.db, row.ID, userID)
		if accessErr != nil {
			return nil, &mcpError{Code: -32603, Message: "failed to check workspace access"}
		}
		if !allowed {
			continue
		}
		workspaces = append(workspaces, mcpWorkspace{
			ID:        row.ID,
			Name:      row.Name,
			Role:      row.Role,
			CreatedAt: row.CreatedAt.Format(time.RFC3339),
		})
		names = append(names, row.Name)
	}
	text := "No workspaces available."
	if len(names) > 0 {
		text = "Available workspaces: " + strings.Join(names, ", ")
	}

	return map[string]any{
		"content": []mcpContent{{
			Type: "text",
			Text: text,
		}},
		"structuredContent": map[string]any{
			"workspaces": workspaces,
		},
	}, nil
}

func (h *MCPHandler) listProviderCatalog(ctx context.Context) any {
	providers := applyProviderAvailabilityReadiness(
		ctx,
		h.readiness,
		providerAvailability(h.providerMapSnapshot(), h.dynamicMastodon),
	)
	available := make([]string, 0)
	needsConfiguration := make([]string, 0)
	planned := make([]string, 0)
	for _, provider := range providers {
		switch provider.Status {
		case providerStatusAvailable:
			available = append(available, provider.DisplayName)
		case providerStatusNeedsConfiguration:
			needsConfiguration = append(needsConfiguration, provider.DisplayName)
		case providerStatusPlanned:
			planned = append(planned, provider.DisplayName)
		default:
			needsConfiguration = append(needsConfiguration, provider.DisplayName+" ("+provider.Status+")")
		}
	}
	parts := []string{}
	if len(available) > 0 {
		parts = append(parts, "available: "+strings.Join(available, ", "))
	}
	if len(needsConfiguration) > 0 {
		parts = append(parts, "needs configuration: "+strings.Join(needsConfiguration, ", "))
	}
	if len(planned) > 0 {
		parts = append(parts, "planned: "+strings.Join(planned, ", "))
	}
	text := "Provider catalog is empty."
	if len(parts) > 0 {
		text = "Provider catalog: " + strings.Join(parts, "; ")
	}
	return map[string]any{
		"content": []mcpContent{{
			Type: "text",
			Text: text,
		}},
		"structuredContent": map[string]any{
			"providers": providers,
		},
	}
}

type mcpAccount struct {
	Alias           string `json:"alias,omitempty"`
	ID              string `json:"id"`
	Platform        string `json:"platform"`
	Slug            string `json:"slug"`
	AccountID       string `json:"account_id"`
	AccountUsername string `json:"account_username,omitempty"`
	InstanceURL     string `json:"instance_url,omitempty"`
}

func (h *MCPHandler) listAccounts(ctx context.Context, userID string, args map[string]any) (any, *mcpError) {
	var input struct {
		WorkspaceID string `json:"workspace_id"`
	}
	if err := decodeMCPArguments(args, &input); err != nil {
		return nil, &mcpError{Code: -32602, Message: "invalid list_accounts arguments"}
	}
	if rpcErr := h.ensureWorkspaceAccess(ctx, userID, input.WorkspaceID); rpcErr != nil {
		return nil, rpcErr
	}

	var rows []models.SocialAccount
	err := h.db.NewSelect().
		Model(&rows).
		Where("workspace_id = ?", input.WorkspaceID).
		Where("is_active = ?", true).
		OrderExpr("platform ASC, slug ASC").
		Scan(ctx)
	if err != nil && err != sql.ErrNoRows {
		return nil, &mcpError{Code: -32603, Message: "failed to list accounts"}
	}

	accounts := make([]mcpAccount, 0, len(rows))
	labels := make([]string, 0, len(rows))
	for _, row := range rows {
		accounts = append(accounts, mcpAccount{
			ID:              row.ID,
			Platform:        row.Platform,
			Slug:            row.Slug,
			Alias:           row.Alias,
			AccountID:       row.AccountID,
			AccountUsername: row.AccountUsername,
			InstanceURL:     row.InstanceURL,
		})
		labels = append(labels, row.Platform+":"+row.Slug)
	}

	text := "No active social accounts connected."
	if len(labels) > 0 {
		text = "Active social accounts: " + strings.Join(labels, ", ")
	}
	return map[string]any{
		"content": []mcpContent{{
			Type: "text",
			Text: text,
		}},
		"structuredContent": map[string]any{
			"accounts": accounts,
		},
	}, nil
}

func (h *MCPHandler) loadMCPWorkspace(ctx context.Context, workspaceID string) (models.Workspace, *mcpError) {
	var workspace models.Workspace
	err := h.db.NewSelect().
		Model(&workspace).
		Where("id = ?", workspaceID).
		Scan(ctx)
	if err != nil {
		if err == sql.ErrNoRows {
			return workspace, &mcpError{Code: mcpCodeInvalidParams, Kind: problemNotFound, Message: "workspace not found"}
		}
		return workspace, &mcpError{Code: -32603, Message: "failed to load workspace"}
	}
	return workspace, nil
}

type mcpSlotSuggestion struct {
	WorkspaceID string                   `json:"workspace_id"`
	Timezone    string                   `json:"timezone"`
	SlotTime    string                   `json:"slot_time,omitempty"`
	SlotTimeUTC string                   `json:"slot_time_utc,omitempty"`
	Slot        *PostingScheduleResponse `json:"slot,omitempty"`
	Message     string                   `json:"message"`
}

type mcpSuggestNextSlotInput struct {
	WorkspaceID string `json:"workspace_id"`
	After       string `json:"after"`
}

func (h *MCPHandler) suggestNextSlot(ctx context.Context, userID string, args map[string]any) (any, *mcpError) {
	var input mcpSuggestNextSlotInput
	if err := decodeMCPArguments(args, &input); err != nil {
		return nil, &mcpError{Code: -32602, Message: "invalid suggest_next_slot arguments"}
	}
	if rpcErr := h.ensureWorkspaceAccess(ctx, userID, input.WorkspaceID); rpcErr != nil {
		return nil, rpcErr
	}
	workspace, rpcErr := h.loadMCPWorkspace(ctx, input.WorkspaceID)
	if rpcErr != nil {
		return nil, rpcErr
	}

	loc, err := time.LoadLocation(workspace.Timezone)
	if err != nil {
		loc = time.UTC
		workspace.Timezone = "UTC"
	}
	now := time.Now().In(loc)
	if strings.TrimSpace(input.After) != "" {
		after, err := time.Parse(time.RFC3339, input.After)
		if err != nil {
			return nil, &mcpError{Code: -32602, Message: "after must be an RFC3339 timestamp"}
		}
		now = after.In(loc)
	}

	var schedules []models.PostingSchedule
	query := h.db.NewSelect().
		Model(&schedules).
		Where("workspace_id = ?", input.WorkspaceID).
		Where("is_active = ?", true)
	if err := query.Scan(ctx); err != nil && err != sql.ErrNoRows {
		return nil, &mcpError{Code: -32603, Message: "failed to load posting schedules"}
	}

	if len(schedules) == 0 {
		suggestion := mcpSlotSuggestion{
			WorkspaceID: input.WorkspaceID,
			Timezone:    workspace.Timezone,
			Message:     "No posting schedules configured for this workspace.",
		}
		return mcpSlotToolResult(suggestion), nil
	}

	var scheduledPublications []models.Publication
	publicationQuery := h.db.NewSelect().
		Model(&scheduledPublications).
		Where("workspace_id = ?", input.WorkspaceID).
		Where("status = ?", models.PublicationStatusScheduled).
		Where("scheduled_at >= ?", now.UTC().Add(-24*time.Hour)).
		Order("scheduled_at ASC")
	if err := publicationQuery.Scan(ctx); err != nil && err != sql.ErrNoRows {
		return nil, &mcpError{Code: -32603, Message: "failed to load scheduled posts"}
	}

	nextSlot, nextSlotTime := findNextConfiguredScheduleSlotTime(now, loc, schedules, scheduledPublications, workspace.RandomDelayMinutes)
	suggestion := mcpSlotSuggestion{
		WorkspaceID: input.WorkspaceID,
		Timezone:    workspace.Timezone,
		Message:     "No available slots found in the next month.",
	}
	if !nextSlotTime.IsZero() {
		suggestion.SlotTime = nextSlotTime.Format(time.RFC3339)
		suggestion.SlotTimeUTC = nextSlotTime.UTC().Format(time.RFC3339)
		suggestion.Message = "Next available slot found."
		if nextSlot != nil {
			slot := postingScheduleResponseForWorkspace(nextSlotTime, loc, *nextSlot)
			suggestion.Slot = &slot
		}
	}
	return mcpSlotToolResult(suggestion), nil
}

func (h *MCPHandler) providerReadiness(ctx context.Context, userID string, args map[string]any) (any, *mcpError) {
	var input struct {
		WorkspaceID string `json:"workspace_id"`
	}
	if err := decodeMCPArguments(args, &input); err != nil {
		return nil, &mcpError{Code: -32602, Message: "invalid get_provider_readiness arguments"}
	}
	if rpcErr := h.ensureWorkspaceAccess(ctx, userID, input.WorkspaceID); rpcErr != nil {
		return nil, rpcErr
	}
	handler := &ProviderReadinessHandler{db: h.db, providers: h.providerMapSnapshot(), readiness: h.readiness}
	accounts, err := handler.loadReadinessAccounts(ctx, input.WorkspaceID)
	if err != nil {
		return nil, &mcpError{Code: -32603, Message: "failed to load connected accounts"}
	}
	providers := make([]ProviderReadinessItem, 0, len(readinessProviders()))
	for _, provider := range readinessProviders() {
		providers = append(providers, handler.buildProviderReadiness(ctx, provider, accounts[provider]))
	}
	return map[string]any{
		"content": []mcpContent{{Type: "text", Text: fmt.Sprintf("Loaded provider readiness for %d providers.", len(providers))}},
		"structuredContent": map[string]any{
			"providers": providers,
		},
	}, nil
}

// dashboardLink builds a dashboard URL agents can hand to users so people see
// visualizations themselves. It is a pure URL builder from the configured app
// origin: the only state it reads is the workspace access check.
func (h *MCPHandler) dashboardLink(ctx context.Context, userID string, args map[string]any) (any, *mcpError) {
	var input struct {
		WorkspaceID string `json:"workspace_id"`
		Kind        string `json:"kind"`
		ID          string `json:"id"`
	}
	if err := decodeMCPArguments(args, &input); err != nil {
		return nil, &mcpError{Code: -32602, Message: "invalid get_dashboard_link arguments"}
	}
	if rpcErr := h.ensureWorkspaceAccess(ctx, userID, input.WorkspaceID); rpcErr != nil {
		return nil, rpcErr
	}
	origin := strings.TrimRight(strings.TrimSpace(h.publicURL), "/")
	if origin == "" {
		return nil, &mcpError{Code: -32603, Message: "dashboard links require a configured app origin"}
	}
	var path string
	switch kind := strings.TrimSpace(input.Kind); kind {
	case "post":
		id := strings.TrimSpace(input.ID)
		if id == "" {
			return nil, &mcpError{Code: -32602, Message: "id is required for post dashboard links"}
		}
		path = "/publications/" + url.PathEscape(id)
	case "media":
		path = "/media"
	case "account":
		path = "/settings?tab=accounts"
	case "calendar":
		path = "/calendar"
	default:
		return nil, &mcpError{Code: -32602, Message: "kind must be one of post, media, account, or calendar"}
	}
	link := origin + path
	return map[string]any{
		"content": []mcpContent{{Type: "text", Text: fmt.Sprintf("Dashboard link for %s: %s", strings.TrimSpace(input.Kind), link)}},
		"structuredContent": map[string]any{
			"url":          link,
			"kind":         strings.TrimSpace(input.Kind),
			"workspace_id": strings.TrimSpace(input.WorkspaceID),
		},
	}, nil
}

type mcpDocEntry struct {
	Title    string
	Path     string
	Snippet  string
	Keywords string
}

// mcpDocRegistry is a curated offline index over the public docs. It stays
// static so search_docs never touches the network; paths resolve under /docs
// on the app origin. TestMCPDocRegistryPathsExist keeps every path on a
// published page, so update an entry whenever its page moves.
var mcpDocRegistry = []mcpDocEntry{
	{Title: "AI assistants", Path: "/docs/mcp", Snippet: "Pick a chat or coding assistant and connect it to OpenPost over MCP.", Keywords: "mcp setup connect assistant install agent choose compare"},
	{Title: "Connect with MCP", Path: "/docs/mcp/mcp-guide", Snippet: "Choose the direct or compact endpoint, sign in, pick a scope, and verify access.", Keywords: "mcp endpoint direct compact code mode oauth token sign in connect"},
	{Title: "MCP scopes and safety", Path: "/docs/mcp/mcp-guide#choose-a-scope", Snippet: "mcp:read versus mcp:full, workspace-bound tokens, and stopping before publish.", Keywords: "mcp scopes permissions safety approval mcp:read mcp:full destructive review"},
	{Title: "Connect a self-hosted instance", Path: "/docs/mcp/mcp-guide#connect-a-self-hosted-instance", Snippet: "Point an assistant at your own OpenPost server, including the openpost-mcp stdio bridge.", Keywords: "mcp self-hosted local stdio proxy bridge openpost-mcp instance"},
	{Title: "MCP tool reference", Path: "/docs/mcp/mcp-guide/tool-reference", Snippet: "Every MCP tool, what it does, and whether it needs read or full access.", Keywords: "mcp tools reference list operations catalog arguments schema"},
	{Title: "Media through MCP", Path: "/docs/mcp/mcp-guide/media", Snippet: "Reuse workspace media or upload a public URL or a local file for a post.", Keywords: "mcp media upload image video url local picker attach"},
	{Title: "Edit videos with an agent", Path: "/docs/mcp/mcp-guide/video-editing", Snippet: "Inspect the timeline, batch video_edit operations, and export to a post.", Keywords: "mcp video editor agent video_edit timeline transcript captions export cut"},
	{Title: "Edit images with an agent", Path: "/docs/mcp/mcp-guide/image-editing", Snippet: "Inspect and change an open Image Editor design with image_inspect and image_edit.", Keywords: "mcp image editor agent image_edit image_inspect design layers carousel"},
	{Title: "MCP tasks and troubleshooting", Path: "/docs/mcp/mcp-guide/use-cases", Snippet: "Example prompts for reviews, drafts and scheduling, and fixes for failed connections.", Keywords: "mcp use cases tasks examples prompts draft schedule troubleshooting"},
	{Title: "OpenPost skill", Path: "/docs/mcp/skills", Snippet: "Install the OpenPost skill and CLI so an agent can work from the terminal.", Keywords: "skills skill install cli terminal agent openpost-cli"},
	{Title: "ChatGPT setup", Path: "/docs/mcp/chatgpt", Snippet: "Connect ChatGPT to OpenPost with the scheduler widget.", Keywords: "chatgpt setup openai apps widget connector"},
	{Title: "Claude setup", Path: "/docs/mcp/claude", Snippet: "Connect Claude on the web through a custom connector.", Keywords: "claude setup anthropic connector web"},
	{Title: "Claude Desktop setup", Path: "/docs/mcp/claude-desktop", Snippet: "Add OpenPost to Claude Desktop.", Keywords: "claude desktop mcp server config"},
	{Title: "Claude Code setup", Path: "/docs/mcp/claude-code", Snippet: "Use OpenPost from Claude Code sessions.", Keywords: "claude code cli setup terminal"},
	{Title: "Codex setup", Path: "/docs/mcp/codex", Snippet: "Use OpenPost from Codex.", Keywords: "codex setup openai cli"},
	{Title: "Cursor setup", Path: "/docs/mcp/cursor", Snippet: "Add OpenPost to Cursor's MCP configuration.", Keywords: "cursor setup ide mcp config"},
	{Title: "VS Code setup", Path: "/docs/mcp/vs-code", Snippet: "Add OpenPost to VS Code's MCP support.", Keywords: "vs code vscode setup ide"},
	{Title: "GitHub Copilot setup", Path: "/docs/mcp/github-copilot", Snippet: "Use OpenPost from GitHub Copilot.", Keywords: "github copilot setup ide"},
	{Title: "Gemini CLI setup", Path: "/docs/mcp/gemini-cli", Snippet: "Use OpenPost from Gemini CLI.", Keywords: "gemini cli setup google terminal"},
	{Title: "Grok setup", Path: "/docs/mcp/grok", Snippet: "Connect Grok to OpenPost.", Keywords: "grok xai setup connector"},
	{Title: "Perplexity setup", Path: "/docs/mcp/perplexity", Snippet: "Use OpenPost from Perplexity.", Keywords: "perplexity setup search assistant"},
	{Title: "Other coding agents", Path: "/docs/mcp/coding-assistants", Snippet: "Devin, Antigravity, OpenCode, OpenClaw, Hermes and other MCP clients.", Keywords: "coding assistants devin antigravity opencode openclaw hermes agents"},
	{Title: "Quickstart", Path: "/docs/guides/quickstart", Snippet: "Connect an account and publish your first post.", Keywords: "quickstart start first post publish begin onboard"},
	{Title: "Create and publish", Path: "/docs/guides/publishing", Snippet: "Write once, adjust each network's variant, and publish or schedule.", Keywords: "publishing publish compose draft variants threads polls validate destinations"},
	{Title: "Schedule posts", Path: "/docs/guides/scheduling", Snippet: "Pick a time or the next free slot, then plan the week in Calendar.", Keywords: "scheduling schedule calendar slots timing queue batch"},
	{Title: "Find and manage posts", Path: "/docs/guides/posts", Snippet: "Browse posts by list or calendar, check delivery, and retry failures.", Keywords: "posts list calendar delivery failed retry status"},
	{Title: "Ideas", Path: "/docs/guides/ideas", Snippet: "Collect ideas, generate options with AI, and turn them into drafts.", Keywords: "ideas ideate brainstorm ai drafts"},
	{Title: "Accounts guide", Path: "/docs/guides/accounts", Snippet: "Connect and manage the social accounts a workspace posts to.", Keywords: "accounts connect social destinations platforms oauth reconnect"},
	{Title: "Inbox guide", Path: "/docs/guides/inbox", Snippet: "Answer comments, mentions, and business reviews from connected accounts.", Keywords: "inbox comments replies mentions reviews moderation engagement"},
	{Title: "Direct messages", Path: "/docs/guides/messages", Snippet: "Read and answer direct messages in Inbox.", Keywords: "messages dm direct conversations inbox"},
	{Title: "Analytics guide", Path: "/docs/guides/analytics", Snippet: "Read followers, engagement, views, and per-post performance.", Keywords: "analytics metrics engagement views followers reach impressions performance"},
	{Title: "Media library", Path: "/docs/guides/media-library", Snippet: "Upload, organize, reuse, and clean up workspace media.", Keywords: "media upload image video library attach organize"},
	{Title: "Media limits", Path: "/docs/guides/media-limits", Snippet: "File types, sizes, durations and attachment counts per network.", Keywords: "media limits size duration format attachment count bytes"},
	{Title: "Text cards and memes", Path: "/docs/guides/visuals", Snippet: "Turn text into image cards and make memes.", Keywords: "visuals text cards memes images"},
	{Title: "Studio", Path: "/docs/guides/studio", Snippet: "Open the editors, Recorder, templates, prompts and voice profiles.", Keywords: "studio editors templates prompts voice profiles"},
	{Title: "Workspaces guide", Path: "/docs/guides/workspaces", Snippet: "Members, invites, client review and workspace separation.", Keywords: "workspaces teams roles members invites client review"},
	{Title: "Settings", Path: "/docs/guides/settings", Snippet: "Profile, security, developer tokens, workspace, plan and appearance settings.", Keywords: "settings profile security passkeys 2fa developer tokens appearance theme plan"},
	{Title: "Mobile app", Path: "/docs/guides/mobile-app", Snippet: "Check your queue, reply, and capture video on your phone.", Keywords: "mobile app ios android phone"},
	{Title: "Troubleshooting", Path: "/docs/guides/troubleshooting", Snippet: "Fix failed posts, disconnected accounts, and validation errors.", Keywords: "troubleshooting failed error fix retry validation disconnect"},
	{Title: "Video Editor", Path: "/docs/video-editor", Snippet: "Cut, caption, and polish videos in the browser, then attach them to a post.", Keywords: "video editor edit cut overview start"},
	{Title: "Start a video project", Path: "/docs/video-editor/start", Snippet: "Pick a format, a storage mode, and your first files.", Keywords: "video project new format storage cloud device"},
	{Title: "Edit on the timeline", Path: "/docs/video-editor/timeline", Snippet: "Arrange, trim, split, and review clips on the timeline.", Keywords: "video timeline trim split clips tracks ripple markers sequences"},
	{Title: "Speech and captions", Path: "/docs/video-editor/speech", Snippet: "Transcribe, edit by text, remove pauses, and add captions.", Keywords: "video speech transcript captions subtitles edit by text filler pauses"},
	{Title: "Mix audio", Path: "/docs/video-editor/audio", Snippet: "Balance voice and music, record a voiceover, and keep speech clear.", Keywords: "video audio mix music voiceover volume eq"},
	{Title: "Video AI tools", Path: "/docs/video-editor/ai-tools", Snippet: "Clean voice, remove noise, upscale, and edit with an assistant.", Keywords: "video ai enhance voice noise upscale assistant"},
	{Title: "Export a video", Path: "/docs/video-editor/export-and-publish", Snippet: "Export the file and attach it to a post.", Keywords: "video export render publish attach mp4"},
	{Title: "Video Editor shortcuts", Path: "/docs/video-editor/shortcuts", Snippet: "Find and change Video Editor keyboard shortcuts.", Keywords: "video shortcuts keyboard keys"},
	{Title: "Quick trim", Path: "/docs/video-editor/quick-trim", Snippet: "Cut a recording down without re-encoding it.", Keywords: "video quick trim cut recording"},
	{Title: "Recorder", Path: "/docs/video-editor/recorder", Snippet: "Record screen, camera and microphone as synchronized files.", Keywords: "recorder record screen camera microphone capture"},
	{Title: "Image Editor", Path: "/docs/image-editor", Snippet: "Design thumbnails, images, and carousels, then export or attach them.", Keywords: "image editor design overview"},
	{Title: "Create a design", Path: "/docs/image-editor/create-a-design", Snippet: "Start from a format, a template, a workspace file, or a post.", Keywords: "image design new template format"},
	{Title: "Pages and carousels", Path: "/docs/image-editor/pages-and-carousels", Snippet: "Create, reorder, and export multi-page designs.", Keywords: "image carousel pages slides multi-page"},
	{Title: "Generate images with AI", Path: "/docs/image-editor/ai-images", Snippet: "Generate an image, edit a layer, or fill a selection with AI.", Keywords: "image ai generate fill edit"},
	{Title: "Export an image", Path: "/docs/image-editor/export-and-publish", Snippet: "Download, save to Media, or attach a design to a post.", Keywords: "image export download publish attach png"},
	{Title: "Automations", Path: "/docs/workflows", Snippet: "Turn releases, feeds, and recurring tasks into posts that wait for review.", Keywords: "automations workflows automation overview"},
	{Title: "Build your first workflow", Path: "/docs/workflows/first-workflow", Snippet: "Create a release announcement that waits for review.", Keywords: "workflow first tutorial release announcement"},
	{Title: "Workflow triggers", Path: "/docs/workflows/triggers", Snippet: "Start workflows from releases, feeds, intervals, or publishing events.", Keywords: "workflow triggers release rss feed interval schedule event"},
	{Title: "Workflow runs", Path: "/docs/workflows/runs", Snippet: "Inspect step results, fix failures, and pause or cancel runs.", Keywords: "workflow runs failed steps cancel pause"},
	{Title: "Automatic reposts", Path: "/docs/workflows/reposts", Snippet: "Repost after a delay or when a post reaches an engagement goal.", Keywords: "reposts repost automatic engagement"},
	{Title: "Developers overview", Path: "/docs/automate", Snippet: "Choose the SDK, HTTP API, CLI, or n8n to automate OpenPost.", Keywords: "automate automation developers api cli sdk n8n program code"},
	{Title: "HTTP API", Path: "/docs/automate/api", Snippet: "Create an API token and make your first request.", Keywords: "api rest http openapi tokens authentication"},
	{Title: "API reference", Path: "/docs/api-reference", Snippet: "Every HTTP operation with its request and response.", Keywords: "api reference endpoints openapi operations"},
	{Title: "TypeScript SDK", Path: "/docs/automate/sdk", Snippet: "Install the SDK and make an authenticated request.", Keywords: "sdk typescript javascript node bun client"},
	{Title: "SDK resources", Path: "/docs/automate/sdk/resources", Snippet: "Every SDK resource, method, and type.", Keywords: "sdk resources methods types reference"},
	{Title: "CLI overview", Path: "/docs/automate/cli", Snippet: "Install the openpost CLI, sign in, and choose a workspace.", Keywords: "cli terminal scripts command line install login"},
	{Title: "CLI command reference", Path: "/docs/automate/cli/reference", Snippet: "Every openpost command and flag.", Keywords: "cli reference commands flags options"},
	{Title: "n8n overview", Path: "/docs/automate/n8n", Snippet: "Install the OpenPost n8n node and test its credentials.", Keywords: "n8n workflow automation nodes community"},
	{Title: "Self-hosting overview", Path: "/docs/self-hosting", Snippet: "Run OpenPost on your own server with Docker Compose.", Keywords: "self-hosting self host docker compose install deploy server homelab"},
	{Title: "Self-hosting configuration", Path: "/docs/self-hosting/configuration", Snippet: "Environment variables for addresses, secrets, storage, and provider apps.", Keywords: "self-hosting configuration env environment variables config secrets"},
	{Title: "Instance settings reference", Path: "/docs/self-hosting/settings-reference", Snippet: "Every setting you can change from the environment or Settings, with defaults.", Keywords: "self-hosting settings reference feature flags managed configuration defaults"},
	{Title: "Single sign-on", Path: "/docs/self-hosting/sso", Snippet: "OIDC, Google sign-in, trusted proxy auth, and a break-glass account.", Keywords: "sso oidc single sign-on google login proxy auth break-glass"},
	{Title: "Social integrations", Path: "/docs/self-hosting/integrations", Snippet: "Create the provider apps a self-hosted instance needs to connect accounts.", Keywords: "integrations provider apps oauth client id secret callback self-hosted"},
	{Title: "Reverse proxy", Path: "/docs/self-hosting/reverse-proxy", Snippet: "Serve OpenPost over HTTPS behind a reverse proxy.", Keywords: "reverse proxy https tls caddy nginx traefik"},
	{Title: "Self-hosted AI", Path: "/docs/self-hosting/ai", Snippet: "Configure text, caption, and image generation providers.", Keywords: "self-hosting ai openrouter fal llm image generation"},
	{Title: "Self-hosted email", Path: "/docs/self-hosting/email", Snippet: "Send sign-in and notification email from your instance.", Keywords: "self-hosting email smtp resend notifications"},
	{Title: "Back up and upgrade", Path: "/docs/self-hosting/maintenance", Snippet: "Back up, upgrade, monitor, and restore a self-hosted instance.", Keywords: "self-hosting backup restore upgrade update maintenance health"},
}

type mcpDocHit struct {
	index int
	score int
}

func (h *MCPHandler) searchDocs(args map[string]any) (any, *mcpError) {
	var input struct {
		Query string `json:"query"`
		Limit int    `json:"limit"`
	}
	if err := decodeMCPArguments(args, &input); err != nil {
		return nil, &mcpError{Code: -32602, Message: "invalid search_docs arguments"}
	}
	input.Query = strings.TrimSpace(input.Query)
	if input.Query == "" {
		return nil, &mcpError{Code: -32602, Message: "query is required"}
	}
	limit := input.Limit
	if limit == 0 {
		limit = 5
	}
	if limit < 1 || limit > 10 {
		return nil, &mcpError{Code: -32602, Message: "limit must be between 1 and 10"}
	}
	terms := mcpSearchTerms(strings.ToLower(input.Query))
	hits := make([]mcpDocHit, 0, limit)
	for index, entry := range mcpDocRegistry {
		score := mcpDocScore(terms, entry)
		if score > 0 {
			hits = append(hits, mcpDocHit{index: index, score: score})
		}
	}
	sort.SliceStable(hits, func(i, j int) bool {
		if hits[i].score == hits[j].score {
			return hits[i].index < hits[j].index
		}
		return hits[i].score > hits[j].score
	})
	if len(hits) > limit {
		hits = hits[:limit]
	}
	results := make([]map[string]any, 0, len(hits))
	for _, hit := range hits {
		entry := mcpDocRegistry[hit.index]
		results = append(results, map[string]any{
			"title": entry.Title, "path": entry.Path, "snippet": entry.Snippet,
		})
	}
	message := fmt.Sprintf("Found %d doc(s) for %q. Resolve paths under /docs on the app origin.", len(results), input.Query)
	if len(results) == 0 {
		message = fmt.Sprintf("No docs matched %q. Try a broader topic such as 'schedule', 'accounts', or 'self-hosting'.", input.Query)
	}
	return map[string]any{
		"content": []mcpContent{{Type: "text", Text: message}},
		"structuredContent": map[string]any{
			"results": results,
		},
	}, nil
}

func mcpDocScore(terms []string, entry mcpDocEntry) int {
	title := strings.ToLower(entry.Title)
	path := strings.ToLower(entry.Path)
	snippet := strings.ToLower(entry.Snippet)
	keywords := strings.ToLower(entry.Keywords)
	score := 0
	for _, term := range terms {
		switch {
		case strings.Contains(title, term):
			score += 3
		case strings.Contains(keywords, term):
			score += 2
		case strings.Contains(snippet, term), strings.Contains(path, term):
			score++
		}
	}
	return score
}

func mcpSlotToolResult(suggestion mcpSlotSuggestion) map[string]any {
	return map[string]any{
		"content": []mcpContent{{
			Type: "text",
			Text: suggestion.Message,
		}},
		"structuredContent": map[string]any{
			"suggestion": suggestion,
		},
	}
}
