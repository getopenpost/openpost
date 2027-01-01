package handlers

import (
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/engagement"
	"github.com/stretchr/testify/require"
)

func TestMCPDryRunRejectsBlockingIssues(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)
	draft := mcpStructuredContent(t, mcpCallOperation(t, srv, "web-token", "create", "create_post", map[string]any{
		"workspace_id": "ws-1", "content_profile": "short_text", "source_text": strings.Repeat("x", 500),
		"social_account_ids": []string{"account-1"},
	}))["post"].(map[string]any)
	id := draft["id"]
	validation := mcpStructuredContent(t, mcpCallOperation(t, srv, "web-token", "check", "validate_post", map[string]any{"post_id": id}))
	require.Equal(t, false, validation["valid"], validation)
	for _, op := range []string{"schedule_post", "publish_post_now"} {
		t.Run(op, func(t *testing.T) {
			args := map[string]any{"post_id": id, "expected_revision": draft["revision"], "dry_run": true}
			if op == "publish_post_now" {
				args["confirm"] = true
			}
			code, message := mcpToolFailure(t, mcpCallOperation(t, srv, "web-token", op, op, args))
			require.Equal(t, "invalid_input", code)
			require.Contains(t, message, "280")
		})
	}
}

func TestMCPPostCalendarContinuation(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)
	day := time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)
	for _, id := range []string{"a", "b", "c"} {
		_, err := srv.db.NewInsert().Model(&models.Publication{ID: id, WorkspaceID: "ws-1", CreatedByID: "user-1", ContentProfile: models.ContentProfileShortText, Status: models.PublicationStatusScheduled, ScheduledAt: day, CreatedAt: day, UpdatedAt: day}).Exec(t.Context())
		require.NoError(t, err)
	}
	list := func(args map[string]any) map[string]any {
		t.Helper()
		return mcpCallOperation(t, srv, "web-token", "page", "query_operation", map[string]any{"operation": "list_posts", "arguments": args})
	}
	args := map[string]any{"workspace_id": "ws-1", "calendar_from": "2027-01-01T00:00:00Z", "calendar_before": "2027-01-02T00:00:00Z", "limit": 1}
	for i, id := range []string{"a", "b", "c"} {
		out := list(args)
		page := mcpStructuredContent(t, out)
		require.Equal(t, id, page["posts"].([]any)[0].(map[string]any)["id"])
		require.Equal(t, i < 2, page["has_more"])
		if i < 2 {
			require.Equal(t, float64(i+1), page["next_offset"])
			require.Contains(t, out["result"].(map[string]any)["content"].([]any)[0].(map[string]any)["text"], "offset")
			args["offset"] = page["next_offset"]
		}
	}
	args = map[string]any{"workspace_id": "ws-1", "created_from": "2027-01-01T00:00:00Z", "created_before": "2027-01-02T00:00:00Z", "limit": 2}
	first := mcpStructuredContent(t, list(args))
	require.NotEmpty(t, first["next_cursor"])
	require.NotContains(t, first, "next_offset")
	args["cursor"] = first["next_cursor"]
	last := mcpStructuredContent(t, list(args))
	require.Equal(t, false, last["has_more"])
	require.Equal(t, "a", last["posts"].([]any)[0].(map[string]any)["id"])
	require.Contains(t, mcpErrorMessage(t, list(map[string]any{"workspace_id": "ws-1", "calendar_order": true, "cursor": first["next_cursor"]})), "offset")
}

func TestMCPMediaLibraryFilters(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)
	day := time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)
	for _, id := range []string{"launch-a", "launch-b", "launch-trash", "other"} {
		mcpSeedMedia(t, srv, id, day)
	}
	_, err := srv.db.NewUpdate().Model((*models.MediaAttachment)(nil)).Set("trashed_at = ?", day).Where("id = ?", "launch-trash").Exec(t.Context())
	require.NoError(t, err)
	args := map[string]any{"workspace_id": "ws-1", "search": "LAUNCH", "untagged": true, "date_from": "2027-01-01", "date_to": "2027-01-01", "limit": 1}
	for _, id := range []string{"launch-b", "launch-a"} {
		page := mcpStructuredContent(t, mcpCallToolResult(t, srv, "media", "list_media", args))
		require.Equal(t, float64(2), page["total_count"])
		require.Equal(t, id, page["media"].([]any)[0].(map[string]any)["id"])
		args["cursor"] = page["next_cursor"]
	}
}

func TestMCPInboxMatchingRead(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)
	service := engagement.NewService(srv.db, commentsTokenSource{}, nil)
	service.SetFeatureGate(alwaysEnabledCommentsGate{})
	srv.handler.SetEngagementService(service)
	now := time.Now().UTC()
	for _, id := range []string{"pricing", "other"} {
		_, err := srv.db.NewInsert().Model(&models.EngagementItem{ID: id, WorkspaceID: "ws-1", SocialAccountID: "account-1", Platform: "x", RemoteID: id, Kind: "comment", Body: id, RemoteCreatedAt: now, LastSeenAt: now}).Exec(t.Context())
		require.NoError(t, err)
	}
	args := map[string]any{"workspace_id": "ws-1", "search": "PRICING", "triage_filter": "questions"}
	call := func(name string) map[string]any {
		t.Helper()
		return mcpStructuredContent(t, mcpCallToolResult(t, srv, name, name, args))
	}
	require.Empty(t, call("list_inbox")["items"])
	require.Equal(t, float64(0), call("mark_inbox_read")["updated_count"])
	delete(args, "triage_filter")
	require.Len(t, call("list_inbox")["items"], 1)
	require.Equal(t, float64(1), call("mark_inbox_read")["updated_count"])
	delete(args, "search")
	args["unread_only"] = true
	require.Equal(t, "other", call("list_inbox")["items"].([]any)[0].(map[string]any)["id"])
}

func TestMCPWorkspaceJobs(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)
	day := time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)
	_, err := srv.db.NewInsert().Model(&models.Publication{ID: "pub", WorkspaceID: "ws-1", CreatedByID: "user-1", ContentProfile: models.ContentProfileShortText, Status: models.PublicationStatusScheduled, ScheduledAt: day, CreatedAt: day, UpdatedAt: day}).Exec(t.Context())
	require.NoError(t, err)
	for _, id := range []string{"a", "b", "later"} {
		at := day
		if id == "later" {
			at = day.Add(24 * time.Hour)
		}
		_, err = srv.db.NewInsert().Model(&models.Job{ID: id, Type: jobTypePublishPublication, ScopeID: "pub", Payload: `{"publication_id":"pub"}`, Status: "pending", RunAt: at, MaxAttempts: 3}).Exec(t.Context())
		require.NoError(t, err)
	}
	args := map[string]any{"workspace_id": "ws-1", "category": "publishing", "status": "pending", "run_from": "2027-01-01T00:00:00Z", "run_before": "2027-01-02T00:00:00Z", "limit": 1}
	for _, id := range []string{"b", "a"} {
		page := mcpStructuredContent(t, mcpCallToolResult(t, srv, "jobs", "list_jobs", args))
		job := page["jobs"].([]any)[0].(map[string]any)
		require.Equal(t, id, job["id"])
		require.NotContains(t, job, "payload")
		require.Equal(t, id == "b", page["has_more"])
		args["cursor"] = page["next_cursor"]
	}
}

func TestMCPPublishingQueries(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)
	seedFKInstallation(t, srv.db)
	_, err := srv.db.NewInsert().Model(&models.ExternalAppWorkspaceGrant{InstallationID: "installation-1", WorkspaceID: "ws-1"}).Exec(t.Context())
	require.NoError(t, err)
	srv.handler.auth = mcpScopeAuthenticator{
		"read":    {UserID: "user-1", WorkspaceID: "ws-1", Scope: "mcp:read"},
		"limited": {UserID: "user-1", WorkspaceID: "ws-1", Scope: "mcp:read", InstallationID: "installation-1"},
	}
	call := func(name string, args map[string]any) map[string]any {
		t.Helper()
		return mcpCallOperation(t, srv, "read", name, name, args)
	}
	adapter := &destinationOptionsTestAdapter{}
	tokens := &destinationOptionsTokenSource{}
	resolver := NewCapabilityResolverHandler(srv.db, srv.handler.auth, nil, nil)
	resolver.SetProviderReadiness(srv.handler.readiness)
	srv.handler.SetPublishingHandlers(resolver, NewDestinationOptionsHandler(srv.db, srv.handler.auth, platform.NewRegistry(map[string]platform.Adapter{"x": adapter}, nil), tokens))
	const resolve = "resolve_publishing_capabilities"
	const search = "search_account_publishing_options"
	args := map[string]any{"workspace_id": "ws-1", "account_ids": []string{"account-1"}, "segments": []any{map[string]any{"id": "s", "content": "Hello"}}}
	code, _ := mcpToolFailure(t, mcpCallOperation(t, srv, "limited", "restricted", resolve, args))
	require.Equal(t, problemAccountNotGranted, code)
	page := mcpStructuredContent(t, call(resolve, args))
	require.Equal(t, "account-1", page["accounts"].([]any)[0].(map[string]any)["account_id"])
	args["account_ids"] = []string{"account-other-workspace"}
	require.Contains(t, mcpErrorMessage(t, call(resolve, args)), "workspace")
	args = map[string]any{"workspace_id": "ws-1", "account_id": "account-other-workspace", "source": "youtube_playlists", "search": "Lisbon"}
	require.Contains(t, mcpErrorMessage(t, call(search, args)), "workspace")
	require.Empty(t, tokens.accountID)
	args["account_id"] = "account-1"
	code, _ = mcpToolFailure(t, mcpCallOperation(t, srv, "limited", "restricted", search, args))
	require.Equal(t, problemAccountNotGranted, code)
	require.Empty(t, tokens.accountID)
	page = mcpStructuredContent(t, call(search, args))
	require.Equal(t, "account-1", tokens.accountID)
	require.Equal(t, "Lisbon", adapter.searchInput.Search)
	require.Equal(t, 25, adapter.searchInput.Limit)
	require.Equal(t, "next-page", page["next_cursor"])
	require.Equal(t, "playlist-2", page["options"].([]any)[0].(map[string]any)["value"])
}
