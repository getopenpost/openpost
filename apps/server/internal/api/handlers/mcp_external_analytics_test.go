package handlers

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/stretchr/testify/require"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/analytics"
)

// noProviderCallTokens fails a test that reaches for credentials, which every
// provider request needs first.
type noProviderCallTokens struct{ t *testing.T }

func (s noProviderCallTokens) GetValidAccessToken(context.Context, string) (string, error) {
	s.t.Error("an MCP tracking call asked for provider credentials")
	return "", errors.New("provider calls are not allowed here")
}

func TestMCPExternalPostTracking(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)
	ctx := t.Context()
	srv.handler.auth = mcpScopeAuthenticator{
		"read":    {UserID: "user-1", Scope: "mcp:read"},
		"full":    {UserID: "user-1", Scope: "mcp:full"},
		"other":   {UserID: "user-1", WorkspaceID: "ws-2", Scope: "mcp:full"},
		"outside": {UserID: "stranger", Scope: "mcp:full"},
	}
	for _, workspaceID := range []string{"ws-1", "ws-2"} {
		_, err := srv.db.NewInsert().Model(&models.SocialAccount{
			ID: workspaceID + "-channel", WorkspaceID: workspaceID, Slug: "channel", Platform: "youtube", AccountID: workspaceID,
			AccountUsername: "example", AccessTokenEnc: []byte("encrypted"), IsActive: true, CreatedAt: time.Now(),
			GrantedScopes: "https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/yt-analytics.readonly",
		}).Exec(ctx)
		require.NoError(t, err)
	}
	setRole := func(role string) {
		t.Helper()
		_, err := srv.db.NewUpdate().Model((*models.WorkspaceMember)(nil)).Set("role = ?", role).Where("workspace_id = 'ws-1' AND user_id = 'user-1'").Exec(ctx)
		require.NoError(t, err)
	}
	ok := func(token, name string, args map[string]any) map[string]any {
		t.Helper()
		return mcpStructuredContent(t, mcpCallOperation(t, srv, token, name, name, args))
	}
	failed := func(code, token, name string, args map[string]any) {
		t.Helper()
		got, message := mcpToolFailure(t, mcpCallOperation(t, srv, token, name, name, args))
		require.Equal(t, code, got, message)
	}
	args := func(extra map[string]any) map[string]any {
		out := map[string]any{"workspace_id": "ws-1", "account_id": "ws-1-channel"}
		for key, value := range extra {
			out[key] = value
		}
		return out
	}
	link := args(map[string]any{"url": "https://youtu.be/H3lloWoRld1?si=share"})
	history := args(map[string]any{"enabled": true, "automatic": true, "history_days": 90})
	jobs := func() int64 {
		t.Helper()
		count, err := srv.db.NewSelect().Model((*models.Job)(nil)).Where("type = ?", analytics.JobTypeExternalSync).Count(ctx)
		require.NoError(t, err)
		return count
	}

	failed(mcpToolErrorInternal, "full", "get_external_analytics", args(nil))
	service := analytics.NewService(srv.db, noProviderCallTokens{t})
	service.SetFeatureGate(externalTestGate{})
	platformtest.Add(&service.Adapters, "youtube", platform.NewYouTubeAdapter("", "", ""))
	srv.handler.SetAnalytics(service)

	// A viewer reads the state but changes nothing, even with a full token.
	setRole(models.WorkspaceRoleViewer)
	state := ok("read", "query_operation", map[string]any{"operation": "get_external_analytics", "arguments": args(nil)})
	require.Equal(t, true, state["supported"])
	require.Equal(t, "off", state["status"])
	require.Empty(t, state["links"])
	for name, input := range map[string]map[string]any{"track_external_post": link, "configure_external_analytics": history} {
		_, message := mcpToolFailure(t, mcpCallOperation(t, srv, "full", name, name, input))
		require.Contains(t, message, "edit", name)
		failed(problemWorkspaceOutsideScope, "other", name, input)
		mcpToolFailure(t, mcpCallOperation(t, srv, "outside", name, name, input))
	}
	failed(problemWorkspaceOutsideScope, "other", "get_external_analytics", args(nil))
	mcpToolFailure(t, mcpCallOperation(t, srv, "outside", "outside", "get_external_analytics", args(nil)))
	require.Zero(t, jobs(), "a refused change must not queue work")

	setRole(models.WorkspaceRoleEditor)
	failed(mcpToolErrorInsufficientScope, "read", "track_external_post", link)
	foreign := map[string]any{"workspace_id": "ws-1", "account_id": "ws-2-channel", "url": link["url"]}
	failed(problemNotFound, "full", "track_external_post", foreign)
	mcpToolFailure(t, mcpCallOperation(t, srv, "full", "bad-url", "track_external_post", args(map[string]any{"url": "https://youtube.com/"})))
	require.Zero(t, jobs())

	// Tracking a link stays pending until the worker checks it, and a repeat
	// neither duplicates the link nor the queued work.
	for range 2 {
		state = ok("full", "execute_operation", map[string]any{"operation": "track_external_post", "arguments": link})
		require.Equal(t, true, state["enabled"])
		require.Equal(t, false, state["automatic"])
		require.Equal(t, "pending", state["status"])
		require.Equal(t, []any{map[string]any{"url": "https://youtu.be/H3lloWoRld1", "status": "pending"}}, state["links"])
	}
	require.EqualValues(t, 1, jobs())

	state = ok("full", "configure_external_analytics", history)
	require.Equal(t, true, state["automatic"])
	require.EqualValues(t, 90, state["history_days"])
	require.Equal(t, state["links"], ok("read", "get_external_analytics", args(nil))["links"])
	mcpToolFailure(t, mcpCallOperation(t, srv, "full", "bad-history", "configure_external_analytics", args(map[string]any{"enabled": true, "automatic": false, "history_days": 30})))
	state = ok("full", "configure_external_analytics", args(map[string]any{"enabled": false, "automatic": false, "history_days": 0}))
	require.Equal(t, "off", state["status"])
	require.Empty(t, state["links"])
}

func TestMCPExternalAnalyticsCatalog(t *testing.T) {
	t.Parallel()
	listed := func(scope string) map[string]bool {
		t.Helper()
		tools, err := MCPToolListing(MCPToolDumpOptions{ToolsQuery: "insights", Scope: scope})
		require.NoError(t, err)
		readOnly := map[string]bool{}
		for _, tool := range tools {
			readOnly[tool["name"].(string)] = tool["annotations"].(map[string]any)["readOnlyHint"].(bool)
		}
		return readOnly
	}
	full := listed("mcp:full")
	for name, readOnly := range map[string]bool{"get_external_analytics": true, "track_external_post": false, "configure_external_analytics": false} {
		got, found := full[name]
		require.True(t, found, name)
		require.Equal(t, readOnly, got, name)
	}
	read := listed("mcp:read")
	require.Contains(t, read, "get_external_analytics")
	require.NotContains(t, read, "track_external_post")
	require.NotContains(t, read, "configure_external_analytics")
}
