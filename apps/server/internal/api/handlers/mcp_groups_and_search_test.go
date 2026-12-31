package handlers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/editoragent"
	"github.com/openpost/backend/internal/services/editorpreferences"
	"github.com/openpost/backend/internal/services/mcpoauth"
	"github.com/stretchr/testify/require"
)

func TestEveryMCPOperationDeclaresValidGroupAndCoreList(t *testing.T) {
	t.Parallel()

	catalog := mcpOperationCatalog()
	require.NotEmpty(t, catalog)

	seen := map[string]bool{}
	coreCount := 0
	for _, op := range catalog {
		name, _ := op.Descriptor["name"].(string)
		require.NotEmpty(t, name)
		require.False(t, seen[name], "duplicate operation %q in catalog", name)
		seen[name] = true
		require.NotEmpty(t, op.Group, "operation %q must declare a group", name)
		require.True(t, mcpValidToolGroup(op.Group), "operation %q has unknown group %q", name, op.Group)
		if op.Core {
			coreCount++
		}
		// Never join a read-only and a destructive operation in one tool.
		annotations, _ := op.Descriptor["annotations"].(map[string]any)
		if op.Mode == mcpOperationQuery {
			require.Equal(t, true, annotations["readOnlyHint"], name)
			require.Equal(t, false, annotations["destructiveHint"], name)
		} else {
			require.Equal(t, false, annotations["readOnlyHint"], name)
			require.Equal(t, true, annotations["destructiveHint"], name)
		}
	}

	require.GreaterOrEqual(t, coreCount, 15, "core list should contain 15 to 20 everyday tools")
	require.LessOrEqual(t, coreCount, 20, "core list should contain 15 to 20 everyday tools")
	for _, name := range mcpCoreOperationOrder {
		require.True(t, seen[name], "core operation %q missing from catalog", name)
	}

	stats, err := MCPToolListingStats(MCPToolDumpOptions{Mode: "direct", Scope: mcpScopeFull})
	require.NoError(t, err)
	// Conservative token estimate (~3.5 bytes/token) must stay comfortably under 12,000 tokens.
	require.Less(t, stats.TotalBytes, 42000, "default /mcp listing is %d bytes (~%d tokens), want under 12,000 tokens", stats.TotalBytes, stats.ApproxTokens)
	require.Less(t, stats.ApproxTokens, 12000)
}

func TestMCPToolsQueryFilteringAndModes(t *testing.T) {
	t.Parallel()

	srv := newMCPProtocolTestServer()
	srv.handler.auth = mcpScopeAuthenticator{
		"full": {UserID: "user-1", Scope: mcpScopeFull},
		"read": {UserID: "user-1", Scope: mcpScopeRead},
	}

	listNames := func(t *testing.T, path, token string) []string {
		t.Helper()
		resp := srv.requestPath(t, path, token, map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
		require.Equal(t, http.StatusOK, resp.Code, resp.Body.String())
		var out map[string]any
		require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &out))
		return mcpToolNames(t, out)
	}

	// Default /mcp lists core tools plus routing trio and widgets.
	defaultFull := listNames(t, "/mcp", "full")
	require.Contains(t, defaultFull, "list_workspaces")
	require.Contains(t, defaultFull, "create_post")
	require.Contains(t, defaultFull, "video_edit")
	require.Contains(t, defaultFull, mcpToolSearch)
	require.Contains(t, defaultFull, mcpToolQuery)
	require.Contains(t, defaultFull, mcpToolExecute)
	require.Contains(t, defaultFull, mcpToolRenderWidget)
	require.NotContains(t, defaultFull, "list_tracked_links")
	require.NotContains(t, defaultFull, "media_analyze", "unlisted aliases must not appear in tools/list")

	// Trailing slash works identically.
	require.Equal(t, defaultFull, listNames(t, "/mcp/", "full"))

	// ?tools=core lists everyday core tools plus the rest of the core group.
	coreGroup := listNames(t, "/mcp?tools=core", "full")
	require.Contains(t, coreGroup, "list_workspaces")
	require.Contains(t, coreGroup, "search_workspace")
	require.Contains(t, coreGroup, "list_provider_catalog")
	require.Contains(t, coreGroup, "get_dashboard_link")
	require.Contains(t, coreGroup, "search_docs")
	require.NotContains(t, coreGroup, "list_tracked_links")

	// ?tools=all lists every canonical operation and no unlisted aliases.
	allFull := listNames(t, "/mcp?tools=all", "full")
	require.Contains(t, allFull, "list_tracked_links")
	require.Contains(t, allFull, "image_edit")
	require.Contains(t, allFull, "media_analysis")
	require.NotContains(t, allFull, "media_analyze")
	require.NotContains(t, allFull, "editor_history_undo")

	// ?tools=links,image lists core plus links and image groups.
	subset := listNames(t, "/mcp?tools=links,image", "full")
	require.Contains(t, subset, "list_workspaces")
	require.Contains(t, subset, "create_post")
	require.Contains(t, subset, "list_tracked_links")
	require.Contains(t, subset, "image_inspect")
	require.Contains(t, subset, "image_edit")
	require.Contains(t, subset, "project_create")
	require.Contains(t, subset, "export_start")
	require.NotContains(t, subset, "media_storyboard")
	require.NotContains(t, subset, "create_scratchpad_item")

	// /mcp/code stays compact.
	codeFull := listNames(t, "/mcp/code", "full")
	require.ElementsMatch(t, []string{mcpToolSearch, mcpToolQuery, mcpToolExecute, mcpToolRenderWidget, mcpToolRenderUpload, mcpToolCreateTicket}, codeFull)
	require.Equal(t, codeFull, listNames(t, "/mcp/code/", "full"))

	// Read-only scope never sees mutations or execute_operation in any mode or query.
	for _, path := range []string{"/mcp", "/mcp?tools=all", "/mcp?tools=video,publishing", "/mcp/code"} {
		names := listNames(t, path, "read")
		require.NotContains(t, names, mcpToolExecute, path)
		require.NotContains(t, names, mcpToolCreateTicket, path)
		require.NotContains(t, names, "create_post", path)
		require.NotContains(t, names, "video_edit", path)
		require.Contains(t, names, mcpToolSearch, path)
		require.Contains(t, names, mcpToolQuery, path)
	}

	// Unknown group names return a clear 400 error listing every valid group.
	bad := srv.requestPath(t, "/mcp?tools=video,unknown_group", "full", map[string]any{"jsonrpc": "2.0", "id": "bad", "method": "tools/list"})
	require.Equal(t, http.StatusBadRequest, bad.Code, bad.Body.String())
	require.Contains(t, bad.Body.String(), "unknown_group")
	for _, valid := range append([]string{"all"}, mcpValidToolGroupNames()...) {
		require.Contains(t, bad.Body.String(), valid)
	}

	// OPENPOST_MCP_MODE=search and both keep working.
	srv.handler.SetToolMode("search")
	require.Equal(t, codeFull, listNames(t, "/mcp", "full"))
	srv.handler.SetToolMode("both")
	require.Equal(t, allFull, listNames(t, "/mcp", "full"))
}

func TestMCPOAuthWithToolsQueryAndTrailingSlash(t *testing.T) {
	t.Parallel()
	srv := newMCPOAuthTestServer(t)
	redirectURI := "https://chatgpt.com/connector/oauth/callback/openpost"
	client := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = fmt.Fprintf(w, `{"client_name":"MCP Client","redirect_uris":["%s"],"token_endpoint_auth_method":"none","scope":"mcp:read mcp:full"}`, redirectURI)
	}))
	t.Cleanup(client.Close)
	srv.oauth.SetHTTPClient(client.Client())

	// Protected-resource discovery works with and without query and trailing slash.
	for _, path := range []string{
		"/.well-known/oauth-protected-resource",
		"/.well-known/oauth-protected-resource/mcp",
		"/.well-known/oauth-protected-resource/mcp/",
		"/.well-known/oauth-protected-resource/mcp?tools=video,publishing",
		"/.well-known/oauth-protected-resource/mcp/code",
		"/.well-known/oauth-protected-resource/mcp/code/",
	} {
		resp := srv.request(t, http.MethodGet, path, nil, "")
		require.Equal(t, http.StatusOK, resp.Code, path)
		var meta map[string]any
		require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &meta))
		require.Equal(t, "https://app.openpost.test/mcp", meta["resource"], path)
	}

	// Full authorization + token exchange + MCP handshake across resource URL shapes.
	cases := []struct {
		name         string
		resource     string
		mcpPath      string
		expectTool   string
		unexpectTool string
	}{
		{"plain", "https://app.openpost.test/mcp", "/mcp", "create_post", "list_tracked_links"},
		{"trailing slash", "https://app.openpost.test/mcp/", "/mcp/", "create_post", "list_tracked_links"},
		{"with tools query", "https://app.openpost.test/mcp?tools=links", "/mcp?tools=links", "list_tracked_links", "image_edit"},
		{"trailing slash and query", "https://app.openpost.test/mcp/?tools=links,image", "/mcp/?tools=links,image", "image_edit", "create_scratchpad_item"},
		{"all tools query", "https://app.openpost.test/mcp?tools=all", "/mcp?tools=all", "list_tracked_links", "media_analyze"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			verifier := strings.Repeat("v", 43)
			authResp := srv.request(t, http.MethodPost, "/api/v1/mcp/oauth/authorize", map[string]any{
				"approved":              true,
				"workspace_id":          "ws-1",
				"response_type":         "code",
				"client_id":             client.URL,
				"redirect_uri":          redirectURI,
				"scope":                 "mcp:full",
				"state":                 "s1",
				"code_challenge":        mcpOAuthPKCEChallenge(verifier),
				"code_challenge_method": "S256",
				"resource":              tc.resource,
			}, "web-token")
			require.Equal(t, http.StatusOK, authResp.Code, authResp.Body.String())
			var authOut struct {
				RedirectURL string `json:"redirect_url"`
			}
			require.NoError(t, json.Unmarshal(authResp.Body.Bytes(), &authOut))
			redirect, err := url.Parse(authOut.RedirectURL)
			require.NoError(t, err)
			code := redirect.Query().Get("code")
			require.NotEmpty(t, code)

			tokenResp := srv.form(t, "/oauth/token", url.Values{
				"grant_type":    {"authorization_code"},
				"code":          {code},
				"redirect_uri":  {redirectURI},
				"client_id":     {client.URL},
				"code_verifier": {verifier},
				"resource":      {tc.resource},
			})
			require.Equal(t, http.StatusOK, tokenResp.Code, tokenResp.Body.String())
			var token struct {
				AccessToken string `json:"access_token"`
				Resource    string `json:"resource"`
			}
			require.NoError(t, json.Unmarshal(tokenResp.Body.Bytes(), &token))
			require.Equal(t, "https://app.openpost.test/mcp", token.Resource)

			var stored models.APIToken
			require.NoError(t, srv.db.NewSelect().Model(&stored).Where("token_prefix = ?", tokenPrefix(t, token.AccessToken)).Scan(t.Context()))
			require.Equal(t, "https://app.openpost.test/mcp", stored.Audience)

			initResp := srv.request(t, http.MethodPost, tc.mcpPath, map[string]any{
				"jsonrpc": "2.0", "id": "init", "method": "initialize",
				"params": map[string]any{"protocolVersion": mcpProtocolVersion, "capabilities": map[string]any{}, "clientInfo": map[string]any{"name": "test", "version": "1"}},
			}, token.AccessToken)
			require.Equal(t, http.StatusOK, initResp.Code, initResp.Body.String())

			listResp := srv.request(t, http.MethodPost, tc.mcpPath, map[string]any{
				"jsonrpc": "2.0", "id": "list", "method": "tools/list",
			}, token.AccessToken)
			require.Equal(t, http.StatusOK, listResp.Code, listResp.Body.String())
			var listed map[string]any
			require.NoError(t, json.Unmarshal(listResp.Body.Bytes(), &listed))
			names := mcpToolNames(t, listed)
			require.Contains(t, names, tc.expectTool)
			require.NotContains(t, names, tc.unexpectTool)
		})
	}

	// Normalization must never widen access to other hosts, paths, fragments, or query params.
	for _, bad := range []string{
		"https://evil.example/mcp",
		"http://app.openpost.test/mcp",
		"https://app.openpost.test/api/v1",
		"https://app.openpost.test/mcp/other",
		"https://app.openpost.test/mcp/../api/v1",
		"https://app.openpost.test/mcp?scope=admin",
		"https://app.openpost.test/mcp?tools=all&extra=1",
		"https://app.openpost.test/mcp#frag",
		"https://user@app.openpost.test/mcp",
	} {
		_, err := mcpoauth.NormalizeMCPResource(bad, "https://app.openpost.test/mcp")
		require.ErrorIs(t, err, mcpoauth.ErrUnsupportedResource, "expected rejection for %q", bad)
	}
}

func TestMCPSearchOperationsGroupsSynonymsAndVideoCommands(t *testing.T) {
	t.Parallel()

	// "what groups are there" answers with one line per group.
	groupsRes, rpcErr := (&MCPHandler{}).searchMCPOperations(t.Context(), "", map[string]any{"query": "what groups are there"})
	require.Nil(t, rpcErr)
	groupsText := groupsRes.(map[string]any)["content"].([]mcpContent)[0].Text
	groupsData := groupsRes.(map[string]any)["structuredContent"].(map[string]any)["groups"].([]map[string]any)
	require.Len(t, groupsData, len(mcpToolGroups))
	for _, info := range mcpToolGroups {
		require.Contains(t, groupsText, "- "+string(info.Name)+" (")
	}

	// Group filter restricts results to that group.
	linksRes, rpcErr := (&MCPHandler{}).searchMCPOperations(t.Context(), "", map[string]any{"group": "links", "limit": 10})
	require.Nil(t, rpcErr)
	linkOps := linksRes.(map[string]any)["structuredContent"].(map[string]any)["operations"].([]map[string]any)
	require.NotEmpty(t, linkOps)
	for _, op := range linkOps {
		require.Equal(t, "links", op["group"])
	}

	// Eval phrases and rare tools must be found on the first try and stay under ~2,500 tokens.
	expectations := []struct {
		query  string
		wanted string
		topN   int
	}{
		{"split clip in half in video editor timeline", "clip.split", 2},
		{"reply to direct message inbox item", "act_on_inbox_item", 2},
		{"best times to post and free posting slots", "suggest_next_slot", 2},
		{"flag a message for follow up", "set_inbox_state", 2},
		{"cut a clip", "clip.split", 3},
		{"undo last edit", "editor_history", 1},
		{"add captions", "captions.enable", 3},
		{"timeline.assemble", "timeline.assemble", 1},
		{"timeline.place", "timeline.place", 1},
		{"timeline.check", "timeline.check", 1},
		{"export.mapTime", "export.mapTime", 1},
		{"color.lut", "color.lut", 1},
		{"post analytics views and engagement", "get_post_metrics", 2},
		{"track a post published outside openpost by url", "track_external_post", 2},
		{"external post tracking status", "get_external_analytics", 2},
		{"backfill external post history automatically", "configure_external_analytics", 2},
		{"tracked link clicks report", "get_link_report", 2},
		{"pause or edit a tracked link", "update_tracked_link", 2},
		{"create short link with utm", "create_tracked_links", 2},
		{"find mention handle on bluesky", "lookup_mentions", 2},
		{"retry failed post destinations", "retry_failed_variants", 2},
		{"cancel scheduled post", "cancel_post", 2},
		{"save idea note in scratchpad", "create_scratchpad_item", 3},
		{"turn scratchpad note into post draft", "create_scratchpad_draft", 2},
		{"set alt text on media", "update_media", 2},
		{"upload media from url", "upload_media_from_url", 2},
		{"export video as mp4", "export_start", 2},
		{"export_status", "editor_job_status", 1},
		{"editor_history_undo", "editor_history", 1},
		{"inspect image layers and pages", "image_inspect", 2},
		{"edit image text and crop layer", "image_edit", 2},
	}

	for _, tc := range expectations {
		t.Run(tc.query, func(t *testing.T) {
			res, err := (&MCPHandler{}).searchMCPOperations(t.Context(), "", map[string]any{"query": tc.query})
			require.Nil(t, err)
			structured := res.(map[string]any)["structuredContent"].(map[string]any)
			raw, _ := json.Marshal(structured)
			require.LessOrEqual(t, len(raw), 10000, "search result for %q exceeded ~2,500 tokens (%d bytes)", tc.query, len(raw))
			ops := structured["operations"].([]map[string]any)
			require.NotEmpty(t, ops, "expected matches for %q", tc.query)
			names := make([]string, 0, len(ops))
			for _, op := range ops {
				names = append(names, op["name"].(string))
			}
			limit := min(tc.topN, len(names))
			require.True(t, slices.Contains(names[:limit], tc.wanted), "query %q returned %v, want %q in top %d", tc.query, names, tc.wanted, tc.topN)
		})
	}

	// Video commands include how to call via video_edit and note open editor requirement.
	lutRes, rpcErr := (&MCPHandler{}).searchMCPOperations(t.Context(), "", map[string]any{"query": "color.lut"})
	require.Nil(t, rpcErr)
	lut := lutRes.(map[string]any)["structuredContent"].(map[string]any)["operations"].([]map[string]any)[0]
	require.Equal(t, "video_edit", lut["via_tool"])
	require.Equal(t, true, lut["requires_open_editor"])
	require.Contains(t, lut["description"].(string), "video_edit")

	// Read-only search hides video commands and mutation tools.
	readLut, rpcErr := (&MCPHandler{}).searchMCPOperations(t.Context(), "", map[string]any{"query": "color.lut"}, mcpOperationQuery)
	require.Nil(t, rpcErr)
	for _, op := range readLut.(map[string]any)["structuredContent"].(map[string]any)["operations"].([]map[string]any) {
		require.Equal(t, string(mcpOperationQuery), op["executionTool"])
	}
}

func TestMCPSearchUsesEmbeddedVideoCommandsWithoutRelay(t *testing.T) {
	t.Parallel()
	db := workflowHandlerDB(t)
	relay := editoragent.NewRelay(db)
	session := openEditor(t, relay, "user", "film", "video")

	// Even with an open editor session and no browser polling the relay,
	// search_operations answers immediately from the embedded catalog with exact
	// arguments and enqueues no relay request.
	res, rpcErr := (&MCPHandler{db: db}).searchMCPOperations(t.Context(), "user", map[string]any{"query": "color.lut"})
	require.Nil(t, rpcErr)
	ops := res.(map[string]any)["structuredContent"].(map[string]any)["operations"].([]map[string]any)
	require.NotEmpty(t, ops)
	require.Equal(t, "color.lut", ops[0]["name"])
	require.Equal(t, "video_edit", ops[0]["via_tool"])
	require.Equal(t, true, ops[0]["requires_open_editor"])
	require.Regexp(t, `cube\??: string.*intensity\?: number`, ops[0]["args"])

	// Verify no relay request was queued for this session.
	queued, err := db.NewSelect().Model((*editoragent.Request)(nil)).Where("session_id = ?", session.ID).Count(t.Context())
	require.NoError(t, err)
	require.Zero(t, queued, "search_operations must not enqueue editor relay requests")
}

func TestMCPSearchFindsEveryEmbeddedEditorCommandAndRanksOpenEditorFirst(t *testing.T) {
	t.Parallel()
	videoCommands, imageCommands := mcpEmbeddedEditorCatalogs()
	require.Greater(t, len(videoCommands), 100)
	require.GreaterOrEqual(t, len(imageCommands), 50)

	videoIDs := map[string]bool{}
	for _, cmd := range videoCommands {
		videoIDs[cmd.ID] = true
		require.NotEmpty(t, cmd.ID)
		require.NotEmpty(t, cmd.Description, "embedded video command %q must have a description", cmd.ID)
		require.Less(t, len(cmd.Description), 300, "embedded video command %q description exceeds 299 chars", cmd.ID)

		res, rpcErr := (&MCPHandler{}).searchMCPOperations(t.Context(), "", map[string]any{"query": cmd.ID, "group": "video", "limit": 5})
		require.Nil(t, rpcErr, cmd.ID)
		structured := res.(map[string]any)["structuredContent"].(map[string]any)
		raw, err := json.Marshal(structured)
		require.NoError(t, err)
		require.LessOrEqual(t, len(raw), 10000, "search result for %q exceeded budget (%d bytes)", cmd.ID, len(raw))

		ops := structured["operations"].([]map[string]any)
		require.NotEmpty(t, ops, "exact video search for %q returned no results", cmd.ID)
		require.Equal(t, cmd.ID, ops[0]["name"], "exact video search for %q did not rank first (got %v)", cmd.ID, ops[0]["name"])
		require.Equal(t, "video_command", ops[0]["kind"], cmd.ID)
		require.Equal(t, "video_edit", ops[0]["via_tool"], cmd.ID)
		require.Equal(t, "video", ops[0]["editor"], cmd.ID)
		require.Contains(t, ops[0]["description"].(string), "Requires an open Video Editor tab.", cmd.ID)
		require.Equal(t, cmd.Args, ops[0]["args"], cmd.ID)
	}

	// Hidden duplicate video commands must not appear in the embedded AI catalog.
	for _, hidden := range []string{
		"clip.toggleDisabled", "clip.cleanVoice", "clip.removeNoise",
		"transition.addCrossfade", "clip.trimToPlayhead",
	} {
		require.False(t, videoIDs[hidden], "hidden command %q must not be in embedded video catalog", hidden)
	}

	// All 11 former legacy actions are now registered video commands using {kind, args}.
	for _, promoted := range []string{
		"media.insert", "text.add", "text.set", "text.style", "shape.add", "background.add",
		"captions.import_srt", "caption.set", "effect.add", "effect.set", "effect.remove",
	} {
		require.True(t, videoIDs[promoted], "promoted command %q missing from embedded video catalog", promoted)
	}

	for _, cmd := range imageCommands {
		require.NotEmpty(t, cmd.ID)
		require.NotEmpty(t, cmd.Description, "embedded image command %q must have a description", cmd.ID)
		require.Less(t, len(cmd.Description), 300, "embedded image command %q description exceeds 299 chars", cmd.ID)

		res, rpcErr := (&MCPHandler{}).searchMCPOperations(t.Context(), "", map[string]any{"query": cmd.ID, "group": "image", "limit": 5})
		require.Nil(t, rpcErr, cmd.ID)
		structured := res.(map[string]any)["structuredContent"].(map[string]any)
		raw, err := json.Marshal(structured)
		require.NoError(t, err)
		require.LessOrEqual(t, len(raw), 10000, "search result for %q exceeded budget (%d bytes)", cmd.ID, len(raw))

		ops := structured["operations"].([]map[string]any)
		require.NotEmpty(t, ops, "exact image search for %q returned no results", cmd.ID)
		require.Equal(t, cmd.ID, ops[0]["name"], "exact image search for %q did not rank first (got %v)", cmd.ID, ops[0]["name"])
		require.Equal(t, "image_command", ops[0]["kind"], cmd.ID)
		require.Equal(t, "image_edit", ops[0]["via_tool"], cmd.ID)
		require.Equal(t, "image", ops[0]["editor"], cmd.ID)
		require.Contains(t, ops[0]["description"].(string), "Requires an open Image Editor tab.", cmd.ID)
		require.Equal(t, cmd.Args, ops[0]["args"], cmd.ID)
	}

	// Natural Image Editor search phrases find the right image commands with no editor open.
	imagePhrases := []struct {
		query  string
		wanted string
		topN   int
	}{
		{"remove background from photo", "background.remove", 2},
		{"cut out subject from picture", "background.remove", 2},
		{"make it bigger resize layer", "layer.transform", 2},
		{"bold text style", "text.style", 2},
	}
	for _, tc := range imagePhrases {
		res, rpcErr := (&MCPHandler{}).searchMCPOperations(t.Context(), "", map[string]any{"query": tc.query, "limit": 5})
		require.Nil(t, rpcErr, tc.query)
		ops := res.(map[string]any)["structuredContent"].(map[string]any)["operations"].([]map[string]any)
		require.NotEmpty(t, ops, tc.query)
		found := false
		for _, op := range ops[:min(tc.topN, len(ops))] {
			if op["name"] == tc.wanted && op["via_tool"] == "image_edit" {
				found = true
				break
			}
		}
		require.True(t, found, "query %q did not return image command %q in top %d (got %v)", tc.query, tc.wanted, tc.topN, ops)
	}

	// With only an Image Editor tab open, Image Editor commands rank ahead of Video Editor commands.
	imageDB := workflowHandlerDB(t)
	imageRelay := editoragent.NewRelay(imageDB)
	openEditor(t, imageRelay, "user", "poster", "image")
	imgHandler := &MCPHandler{db: imageDB}

	imgTextRes, rpcErr := imgHandler.searchMCPOperations(t.Context(), "user", map[string]any{"query": "text.add", "limit": 5})
	require.Nil(t, rpcErr)
	imgTextOps := imgTextRes.(map[string]any)["structuredContent"].(map[string]any)["operations"].([]map[string]any)
	require.GreaterOrEqual(t, len(imgTextOps), 2)
	require.Equal(t, "image_edit", imgTextOps[0]["via_tool"], "open Image Editor should rank image text.add first")
	require.Equal(t, "video_edit", imgTextOps[1]["via_tool"])

	// With only a Video Editor tab open, Video Editor commands rank ahead of Image Editor commands.
	videoDB := workflowHandlerDB(t)
	videoRelay := editoragent.NewRelay(videoDB)
	openEditor(t, videoRelay, "user", "film", "video")
	vidHandler := &MCPHandler{db: videoDB}

	vidTextRes, rpcErr := vidHandler.searchMCPOperations(t.Context(), "user", map[string]any{"query": "text.add", "limit": 5})
	require.Nil(t, rpcErr)
	vidTextOps := vidTextRes.(map[string]any)["structuredContent"].(map[string]any)["operations"].([]map[string]any)
	require.GreaterOrEqual(t, len(vidTextOps), 2)
	require.Equal(t, "video_edit", vidTextOps[0]["via_tool"], "open Video Editor should rank video text.add first")
	require.Equal(t, "image_edit", vidTextOps[1]["via_tool"])
}

func TestMCPJoinedToolsAndUnlistedAliasesKeepBehaviorAndSafety(t *testing.T) {
	t.Parallel()
	db := workflowHandlerDB(t)
	handler := &MCPHandler{db: db}

	// preferences_manage set and remove + legacy preferences_set/remove alias.
	saved, rpcErr := handler.callEditorAgentTool(t.Context(), "user", "preferences_manage", map[string]any{
		"workspace_id":      "ws",
		"action":            "set",
		"expected_revision": float64(0),
		"preference": map[string]any{
			"editor_kind":        "video",
			"rule":               "Keep intros under 3 seconds",
			"source_instruction": "Always keep intros under 3 seconds",
			"enabled":            true,
		},
	})
	require.Nil(t, rpcErr)
	savedRec := saved.(map[string]any)["structuredContent"].(map[string]any)["result"].(map[string]any)["saved"].(editorpreferences.Preference)
	require.NotEmpty(t, savedRec.ID)

	// Unlisted alias preferences_remove still removes the same record.
	require.Nil(t, validateMCPToolArguments("preferences_remove", map[string]any{
		"workspace_id": "ws", "id": savedRec.ID, "expected_revision": float64(savedRec.Revision),
	}))
	removed, rpcErr := handler.callEditorAgentTool(t.Context(), "user", "preferences_remove", map[string]any{
		"workspace_id": "ws", "id": savedRec.ID, "expected_revision": float64(savedRec.Revision),
	})
	require.Nil(t, rpcErr)
	require.Equal(t, true, removed.(map[string]any)["structuredContent"].(map[string]any)["result"].(map[string]any)["removed"])

	// Every alias keeps its original read/write mode and is callable via mcpOperationByName.
	for alias, canonical := range mcpJoinedToolAliases {
		aliasDef, ok := mcpOperationByName(alias)
		require.True(t, ok, "alias %q must stay callable", alias)
		canonDef, ok := mcpOperationByName(canonical)
		require.True(t, ok, "canonical %q must exist", canonical)
		require.Equal(t, canonDef.Mode, aliasDef.Mode, "alias %q and canonical %q must share read/write mode", alias, canonical)
	}
}

func TestMCPHarmlessOptionalWorkspaceID(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)

	created := mcpStructuredContent(t, mcpCallOperation(t, srv, "web-token", "c1", "create_post", map[string]any{
		"workspace_id": "ws-1", "content_profile": "short_text", "source_text": "Hello",
	}))
	postID := created["post"].(map[string]any)["id"].(string)

	// Passing matching workspace_id on get_post succeeds instead of failing unknown-field validation.
	got := mcpStructuredContent(t, mcpCallOperation(t, srv, "web-token", "g1", "get_post", map[string]any{
		"workspace_id": "ws-1", "post_id": postID,
	}))
	require.Equal(t, postID, got["post"].(map[string]any)["id"])

	// Passing another workspace_id on get_post is still rejected by workspace access checks.
	wrong := mcpCallOperation(t, srv, "web-token", "g2", "get_post", map[string]any{
		"workspace_id": "ws-2", "post_id": postID,
	})
	code, _ := mcpToolFailure(t, wrong)
	require.Equal(t, problemWorkspaceOutsideScope, code)
}

func TestMCPEvalHelperSignatures(t *testing.T) {
	t.Parallel()
	var h MCPHandler
	tools := h.mcpAdvertisedToolsForScope("mcp:full", mcpToolModeDirect)
	require.NotEmpty(t, tools)
	instr := h.mcpInstructions("mcp:full", mcpToolModeDirect)
	require.Contains(t, instr, "search_operations")
	require.NotContains(t, instr, "Each edit needs an explicit project ID")

	res, rpcErr := (&MCPHandler{}).searchMCPOperations(t.Context(), "", map[string]any{"query": "cut a clip"}, mcpOperationQuery, mcpOperationExecute)
	require.Nil(t, rpcErr)
	structured := res.(map[string]any)["structuredContent"].(map[string]any)
	ops := structured["operations"].([]map[string]any)
	require.NotEmpty(t, ops)
}
