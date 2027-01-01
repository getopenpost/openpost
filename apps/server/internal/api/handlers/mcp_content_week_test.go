package handlers

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

func TestMCPContentWeekJoinsPlansDraftsAndPosts(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)
	srv.handler.auth = mcpScopeAuthenticator{"full": {UserID: "user-1", WorkspaceID: "ws-1", Scope: "mcp:full"}}
	ctx := t.Context()
	_, err := srv.db.NewUpdate().Model((*models.Workspace)(nil)).Set("timezone = ?", "America/New_York").Where("id = ?", "ws-1").Exec(ctx)
	require.NoError(t, err)
	ok := func(name string, args map[string]any) map[string]any {
		t.Helper()
		return mcpStructuredContent(t, mcpCallOperation(t, srv, "full", name, name, args))
	}
	post := func(text, status string, scheduledAt time.Time) string {
		t.Helper()
		id := ok("create_post", map[string]any{"workspace_id": "ws-1", "content_profile": "short_text", "source_text": text})["post"].(map[string]any)["id"].(string)
		q := srv.db.NewUpdate().Model((*models.Publication)(nil)).Set("status = ?", status).Where("id = ?", id)
		if !scheduledAt.IsZero() {
			q = q.Set("scheduled_at = ?", scheduledAt)
		}
		_, err := q.Exec(ctx)
		require.NoError(t, err)
		return id
	}
	scheduled := post("Launch thread", models.PublicationStatusScheduled, time.Date(2027, 1, 5, 15, 0, 0, 0, time.UTC))
	post("Sunday evening locally", models.PublicationStatusScheduled, time.Date(2027, 1, 4, 3, 0, 0, 0, time.UTC))
	failed := post("Broken upload", models.PublicationStatusFailed, time.Date(2027, 1, 7, 12, 0, 0, 0, time.UTC))
	linkedDraft := post("Customer story draft", models.PublicationStatusDraft, time.Date(2027, 1, 6, 12, 0, 0, 0, time.UTC))
	looseDraft := post("Loose idea draft", models.PublicationStatusDraft, time.Time{})

	reference := ok("create_scratchpad_item", map[string]any{"workspace_id": "ws-1", "text": "An annotation about the example", "source_url": "https://unavailable.invalid/a", "source_excerpt": "PRIVATE-EXCERPT", "planned_date": "2027-01-05"})
	plan := ok("create_scratchpad_item", map[string]any{"workspace_id": "ws-1", "text": "Pricing change notes", "draft_text": "We changed pricing.", "source_excerpt": "PRIVATE-EXCERPT", "planned_date": "2027-01-08", "reference_ids": []any{reference["id"]}})
	linked := ok("link_scratchpad_draft", map[string]any{"workspace_id": "ws-1", "post_id": linkedDraft, "planned_date": "2027-01-06"})
	ok("create_scratchpad_item", map[string]any{"workspace_id": "ws-1", "text": "Next week", "planned_date": "2027-01-11"})

	week := ok("get_content_week", map[string]any{"workspace_id": "ws-1", "start_date": "2027-01-04"})
	raw, err := json.Marshal(week)
	require.NoError(t, err)
	require.NotContains(t, string(raw), "PRIVATE-EXCERPT")
	require.Equal(t, "America/New_York", week["timezone"])
	require.Equal(t, "2027-01-10", week["end_date"])

	ids := func(key, field string) []any {
		entries := week[key].([]any)
		out := make([]any, len(entries))
		for i, entry := range entries {
			out[i] = entry.(map[string]any)[field]
		}
		return out
	}
	require.Equal(t, []any{linked["id"], plan["id"]}, ids("plans", "item_id"), "pure references and other weeks are not plan candidates")
	require.Equal(t, linkedDraft, week["plans"].([]any)[0].(map[string]any)["publication_id"])
	require.Equal(t, true, week["plans"].([]any)[1].(map[string]any)["has_draft_text"])
	require.Equal(t, []any{scheduled}, ids("scheduled", "id"))
	require.Equal(t, "2027-01-05", week["scheduled"].([]any)[0].(map[string]any)["local_date"])
	require.Equal(t, []any{failed}, ids("failed", "id"))
	require.Equal(t, []any{linkedDraft, looseDraft}, ids("drafts", "id"), "linked draft is listed once, before unplanned drafts")
	require.Equal(t, linked["id"], week["drafts"].([]any)[0].(map[string]any)["item_id"])

	// Failed posts belong to the authored week even if the worker started later.
	_, err = srv.db.NewUpdate().Model((*models.Publication)(nil)).
		Set("scheduled_at = ?", time.Date(2027, 1, 11, 4, 59, 0, 0, time.UTC)).
		Set("actual_run_at = ?", time.Date(2027, 1, 11, 5, 1, 0, 0, time.UTC)).
		Where("id = ?", failed).Exec(ctx)
	require.NoError(t, err)
	week = ok("get_content_week", map[string]any{"workspace_id": "ws-1", "start_date": "2027-01-04"})
	require.Equal(t, []any{failed}, ids("failed", "id"))
	failure := week["failed"].([]any)[0].(map[string]any)
	require.Equal(t, "2027-01-11T04:59:00Z", failure["scheduled_at"])
	require.Equal(t, "2027-01-10", failure["local_date"])

	// The linked post still supplies the plan's status after its failure is dismissed.
	_, err = srv.db.NewUpdate().Model((*models.Publication)(nil)).
		Set("status = ?", models.PublicationStatusFailed).
		Set("scheduled_at = ?", time.Date(2027, 1, 6, 12, 0, 0, 0, time.UTC)).
		Set("failure_dismissed_at = ?", time.Date(2027, 1, 6, 13, 0, 0, 0, time.UTC)).
		Where("id = ?", linkedDraft).Exec(ctx)
	require.NoError(t, err)
	week = ok("get_content_week", map[string]any{"workspace_id": "ws-1", "start_date": "2027-01-04"})
	require.Equal(t, models.PublicationStatusFailed, week["plans"].([]any)[0].(map[string]any)["post_status"])
	require.Equal(t, []any{failed}, ids("failed", "id"), "dismissed failures stay out of the follow-up list")

	code, _ := mcpToolFailure(t, mcpCallOperation(t, srv, "full", "bad-date", "get_content_week", map[string]any{"workspace_id": "ws-1", "start_date": "2027-13-40"}))
	require.NotEmpty(t, code)
	_, err = srv.db.NewUpdate().Model((*models.WorkspaceMember)(nil)).Set("role = ?", models.WorkspaceRoleViewer).Where("workspace_id = ? AND user_id = ?", "ws-1", "user-1").Exec(ctx)
	require.NoError(t, err)
	_, message := mcpToolFailure(t, mcpCallOperation(t, srv, "full", "viewer", "get_content_week", map[string]any{"workspace_id": "ws-1", "start_date": "2027-01-04"}))
	require.Contains(t, message, "edit access")
}

func TestMCPContentWeekRespectsAccountGrants(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)
	seedFKInstallation(t, srv.db)
	ctx := t.Context()
	_, err := srv.db.NewInsert().Model(&models.ExternalAppWorkspaceGrant{InstallationID: "installation-1", WorkspaceID: "ws-1"}).Exec(ctx)
	require.NoError(t, err)
	srv.handler.auth = mcpScopeAuthenticator{
		"full":    {UserID: "user-1", WorkspaceID: "ws-1", Scope: "mcp:full"},
		"limited": {UserID: "user-1", WorkspaceID: "ws-1", Scope: "mcp:full", InstallationID: "installation-1"},
	}
	call := func(token, name string, args map[string]any) map[string]any {
		t.Helper()
		return mcpStructuredContent(t, mcpCallOperation(t, srv, token, name, name, args))
	}
	failedPost := func(accounts ...string) string {
		t.Helper()
		created := call("full", "create_post", map[string]any{"workspace_id": "ws-1", "content_profile": "short_text", "source_text": "Release", "social_account_ids": accounts})
		id := created["post"].(map[string]any)["id"].(string)
		_, err := srv.db.NewUpdate().Model((*models.Publication)(nil)).Set("status = ?", models.PublicationStatusFailed).Set("scheduled_at = ?", time.Date(2027, 1, 6, 12, 0, 0, 0, time.UTC)).Where("id = ?", id).Exec(ctx)
		require.NoError(t, err)
		_, err = srv.db.NewUpdate().Model((*models.Rendition)(nil)).Set("status = ?", models.RenditionStatusFailed).Where("publication_id = ?", id).Exec(ctx)
		require.NoError(t, err)
		return id
	}
	id := failedPost("account-1")
	week := func(token string) map[string]any {
		t.Helper()
		posts := call(token, "get_content_week", map[string]any{"workspace_id": "ws-1", "start_date": "2027-01-04"})["failed"].([]any)
		require.Len(t, posts, 1)
		return posts[0].(map[string]any)
	}
	require.EqualValues(t, 1, week("full")["failed_variant_count"])
	require.Empty(t, call("limited", "get_content_week", map[string]any{"workspace_id": "ws-1", "start_date": "2027-01-04"})["failed"])
	require.Empty(t, call("limited", "list_posts", map[string]any{"workspace_id": "ws-1"})["posts"])
	code, _ := mcpToolFailure(t, mcpCallOperation(t, srv, "limited", "get_post", "get_post", map[string]any{"post_id": id, "detail": "summary"}))
	require.Equal(t, problemNotFound, code)
	_, err = srv.db.NewInsert().Model(&models.ExternalAppAccountGrant{InstallationID: "installation-1", WorkspaceID: "ws-1", SocialAccountID: "account-1"}).Exec(ctx)
	require.NoError(t, err)
	require.EqualValues(t, 1, week("limited")["failed_variant_count"])

	// More posts must not trigger more lookups, even when some go to hidden accounts, and a shared post counts only its visible ones.
	hook := &countingQueryHook{}
	srv.db.AddQueryHook(hook)
	read := func(name string, count int) (map[string]any, int32) {
		t.Helper()
		args := map[string]any{"workspace_id": "ws-1"}
		key := "posts"
		if name == "get_content_week" {
			args["start_date"] = "2027-01-04"
			key = "failed"
		}
		hook.queries.Store(0)
		posts := call("limited", name, args)[key].([]any)
		cost := hook.queries.Load()
		require.Len(t, posts, count)
		failures := map[string]any{}
		for _, raw := range posts {
			row := raw.(map[string]any)
			failures[row["id"].(string)] = row["failed_variant_count"]
		}
		return failures, cost
	}
	_, oneList := read("list_posts", 1)
	_, oneWeek := read("get_content_week", 1)
	seedAccount(t, srv.db, "second", "ws-1", "")
	failedPost("second")
	shared := failedPost("account-1", "second")
	visible := failedPost("account-1")
	listFailures, manyList := read("list_posts", 3)
	weekFailures, manyWeek := read("get_content_week", 3)
	want := map[string]any{id: float64(1), visible: float64(1), shared: float64(1)}
	require.Equal(t, want, listFailures)
	require.Equal(t, want, weekFailures)
	require.Equal(t, []int32{oneList, oneWeek}, []int32{manyList, manyWeek}, "list and week queries must stay constant")
}

func TestMCPPostReceiptSurvivesAccountGrantReadFailure(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)
	seedFKInstallation(t, srv.db)
	ctx := context.WithValue(t.Context(), middleware.InstallationIDKey, "installation-1")
	_, err := srv.db.NewInsert().Model(&models.ExternalAppWorkspaceGrant{InstallationID: "installation-1", WorkspaceID: "ws-1"}).Exec(ctx)
	require.NoError(t, err)
	srv.handler.auth = mcpScopeAuthenticator{"full": {UserID: "user-1", WorkspaceID: "ws-1", Scope: "mcp:full"}}
	created := mcpStructuredContent(t, mcpCallOperation(t, srv, "full", "create", "create_post", map[string]any{"workspace_id": "ws-1", "content_profile": "short_text", "source_text": "PRIVATE", "social_account_ids": []string{"account-1"}}))
	id := created["post"].(map[string]any)["id"].(string)
	// Lose only the grant lookup after the publication was committed.
	_, err = srv.db.ExecContext(ctx, "ALTER TABLE external_app_account_grants RENAME TO unavailable_grants")
	require.NoError(t, err)
	_, readErr := srv.handler.getPublication(ctx, "user-1", map[string]any{"post_id": id})
	require.NotNil(t, readErr)
	require.Equal(t, "post not found or unavailable", readErr.Message)
	_, validationErr := srv.handler.mcpPostResult(ctx, "user-1", id, "Post publish validated", "", map[string]any{"dry_run": true})
	require.NotNil(t, validationErr)
	for _, job := range []string{"", "job-42"} {
		result, rpcErr := srv.handler.mcpPostResult(ctx, "user-1", id, "Post changed", job, map[string]any{"detail": "full"})
		require.Nil(t, rpcErr)
		require.Equal(t, map[string]any{
			"post":   map[string]any{"id": id, "committed": true, "details_unavailable": true},
			"job_id": job,
		}, result.(map[string]any)["structuredContent"])
		encoded, err := json.Marshal(result)
		require.NoError(t, err)
		require.NotContains(t, string(encoded), "PRIVATE")
	}
}
