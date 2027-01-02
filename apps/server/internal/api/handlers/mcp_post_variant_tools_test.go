package handlers

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/require"
)

func mcpCallToolResult(t *testing.T, srv *mcpTestServer, id, name string, args map[string]any) map[string]any {
	t.Helper()
	resp := srv.request(t, "web-token", map[string]any{
		"jsonrpc": "2.0",
		"id":      id,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      name,
			"arguments": args,
		},
	})
	require.Equal(t, http.StatusOK, resp.Code, resp.Body.String())
	var out map[string]any
	require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &out))
	return out
}

func mcpRequireToolSuccess(t *testing.T, srv *mcpTestServer, id, name string, args map[string]any) map[string]any {
	t.Helper()
	out := mcpCallToolResult(t, srv, id, name, args)
	require.Nil(t, out["error"], "tool %s must succeed: %v", name, out["error"])
	result, ok := out["result"].(map[string]any)
	require.True(t, ok, "tool %s must return a result", name)
	require.NotEqual(t, true, result["isError"], "tool %s must succeed: %v", name, result["content"])
	return result
}

func TestMCPPostVariantToolsEndToEnd(t *testing.T) {
	t.Parallel()

	srv := newMCPTestServer(t)

	structured := func(result map[string]any) map[string]any {
		t.Helper()
		structured, ok := result["structuredContent"].(map[string]any)
		require.True(t, ok)
		return structured
	}
	postOf := func(result map[string]any) map[string]any {
		t.Helper()
		publication, ok := structured(result)["post"].(map[string]any)
		require.True(t, ok, "structured output carries the post key")
		return publication
	}

	// Create.
	created := mcpRequireToolSuccess(t, srv, "pv-create", "create_post", map[string]any{
		"workspace_id": "ws-1", "content_profile": "short_text",
		"source_text": "Post compatibility draft", "social_account_ids": []string{"account-1"},
		"variants": []any{map[string]any{"social_account_id": "account-1", "body": "Post compatibility draft"}},
	})
	post := postOf(created)
	postID, ok := post["id"].(string)
	require.True(t, ok && postID != "")
	require.Equal(t, float64(1), post["revision"])

	// The audit log records the operation name.
	var auditCreate struct {
		ToolName string `bun:"tool_name"`
	}
	require.NoError(t, srv.db.NewSelect().TableExpr("mcp_tool_calls").Column("tool_name").
		Where("tool_name = ?", "create_post").Scan(t.Context(), &auditCreate))
	require.Equal(t, "create_post", auditCreate.ToolName)

	listed := mcpRequireToolSuccess(t, srv, "pv-list", "list_posts", map[string]any{
		"workspace_id": "ws-1",
	})
	items := structured(listed)["posts"].([]any)
	require.NotEmpty(t, items)
	found := false
	for _, item := range items {
		entry := item.(map[string]any)
		if entry["id"] != postID {
			continue
		}
		found = true
		require.Contains(t, entry, "failed_variant_count")
		require.NotContains(t, entry, "failed_rendition_count")
	}
	require.True(t, found, "retired list_posts must return the created post")

	loaded := mcpRequireToolSuccess(t, srv, "pv-get", "get_post", map[string]any{
		"post_id": postID,
	})
	require.Equal(t, postID, postOf(loaded)["id"])
	require.Contains(t, postOf(loaded), "revision")
	require.NotContains(t, postOf(loaded), "variants")
	require.Equal(t, "", structured(loaded)["job_id"])

	updated := mcpRequireToolSuccess(t, srv, "pv-update", "update_post", map[string]any{
		"post_id": postID, "expected_revision": float64(1),
		"title":        "Post title",
		"scheduled_at": time.Now().UTC().Add(2 * time.Hour).Format(time.RFC3339),
	})
	revision := int(postOf(updated)["revision"].(float64))
	require.Greater(t, revision, 1)

	replaced := mcpRequireToolSuccess(t, srv, "pv-set", "set_post_variants", map[string]any{
		"post_id": postID, "expected_revision": revision,
		"variants": []any{map[string]any{"social_account_id": "account-1", "body": "Post variant body"}},
	})
	revision = int(postOf(replaced)["revision"].(float64))

	validated := mcpRequireToolSuccess(t, srv, "pv-validate", "validate_post", map[string]any{
		"post_id": postID,
	})
	require.Contains(t, structured(validated), "valid")

	scheduled := mcpRequireToolSuccess(t, srv, "pv-schedule", "schedule_post", map[string]any{
		"post_id": postID, "expected_revision": revision,
	})
	scheduledPost := postOf(scheduled)
	require.Equal(t, "scheduled", scheduledPost["status"])
	require.NotEmpty(t, structured(scheduled)["job_id"])
	revision = int(scheduledPost["revision"].(float64))

	cancelled := mcpRequireToolSuccess(t, srv, "pv-cancel", "cancel_post", map[string]any{
		"post_id": postID, "expected_revision": revision,
	})
	revision = int(postOf(cancelled)["revision"].(float64))

	queued := mcpRequireToolSuccess(t, srv, "pv-publish", "publish_post_now", map[string]any{
		"post_id": postID, "expected_revision": revision, "confirm": true,
	})
	require.NotEmpty(t, structured(queued)["job_id"])

	events := mcpRequireToolSuccess(t, srv, "pv-events", "list_post_events", map[string]any{
		"post_id": postID,
	})
	require.NotEmpty(t, structured(events)["events"])

	// Variant-scoped tools route to the domain handlers.
	reply := mcpCallToolResult(t, srv, "pv-reply", "reply_to_variant", map[string]any{
		"variant_id": "missing-variant", "body": "hello",
	})
	require.Equal(t, "variant not found", mcpErrorMessage(t, reply))

	comments := mcpCallToolResult(t, srv, "pv-comments", "list_variant_comments", map[string]any{
		"variant_id": "missing-variant",
	})
	require.Equal(t, "variant not found", mcpErrorMessage(t, comments))

	// The delegated path.
	delegatedCreate := mcpRequireToolSuccess(t, srv, "pv-delegated-create", mcpToolExecute, map[string]any{
		"operation": "create_post",
		"arguments": map[string]any{
			"workspace_id": "ws-1", "content_profile": "short_text",
			"source_text": "Delegated draft",
		},
	})
	require.Contains(t, postOf(delegatedCreate)["source_text"], "Delegated draft")

	delegatedList := mcpRequireToolSuccess(t, srv, "pv-delegated-list", mcpToolQuery, map[string]any{
		"operation": "list_posts",
		"arguments": map[string]any{"workspace_id": "ws-1"},
	})
	require.NotEmpty(t, structured(delegatedList)["posts"])

	// The prompt renders for a post.
	promptResp := srv.request(t, "web-token", map[string]any{
		"jsonrpc": "2.0",
		"id":      "pv-prompt",
		"method":  "prompts/get",
		"params": map[string]any{
			"name":      "adapt_post_variants",
			"arguments": map[string]any{"workspace_id": "ws-1", "post_id": postID},
		},
	})
	require.Equal(t, http.StatusOK, promptResp.Code)
	var promptOut map[string]any
	require.NoError(t, json.Unmarshal(promptResp.Body.Bytes(), &promptOut))
	require.Nil(t, promptOut["error"])
	messages := promptOut["result"].(map[string]any)["messages"].([]any)
	require.NotEmpty(t, messages)
	text := messages[0].(map[string]any)["content"].(map[string]any)["text"].(string)
	require.Contains(t, text, "set_post_variants")
	require.Contains(t, text, postID)

	// The variants widget view renders variant data.
	rendered := mcpRequireToolSuccess(t, srv, "pv-widget", mcpToolRenderWidget, map[string]any{
		"view": "variants",
		"data": map[string]any{"variants": []any{map[string]any{"id": "variant-1"}}},
	})
	require.Equal(t, "variants", structured(rendered)["view"])
}

// The receipt and the queued reply are one promise. A receipt that was not stored
// must leave no reply behind, or the next try sends it a second time.
func TestAnAgentsReplyIsQueuedOnlyTogetherWithItsReceipt(t *testing.T) {
	t.Parallel()
	comment, err := encodeCommentReference(commentReference{RenditionID: "rendition-live", ProviderCommentID: "comment-7"})
	require.NoError(t, err)
	for tool, args := range map[string]map[string]any{
		"reply_to_variant": {"variant_id": "rendition-live"},
		"reply_to_comment": {"comment_id": comment},
	} {
		t.Run(tool, func(t *testing.T) {
			t.Parallel()
			s := newWorkflowReplyTest(t)
			s.handler.SetAdapters(platform.NewRegistry(map[string]platform.Adapter{"x": fakeCommentAdapter{}}, nil))
			s.handler.SetFeatureGate(alwaysEnabledCommentsGate{})
			queued := func() (count int) {
				require.NoError(t, s.db.NewRaw(`SELECT count(*) FROM jobs`).Scan(t.Context(), &count))
				return count
			}
			args["body"], args["idempotency_key"] = "More detail", "reply-1"

			s.change(t, `CREATE FUNCTION refuse_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no receipt'; END $$`)
			s.change(t, `CREATE TRIGGER refuse_receipt BEFORE UPDATE ON idempotency_records FOR EACH ROW EXECUTE FUNCTION refuse_receipt()`)
			require.NotEmpty(t, mcpErrorMessage(t, mcpCallToolResult(t, s.mcpTestServer, "reply", tool, args)))
			require.Zero(t, queued())

			s.change(t, `DROP TRIGGER refuse_receipt ON idempotency_records`)
			for range 2 {
				mcpRequireToolSuccess(t, s.mcpTestServer, "reply", tool, args)
			}
			require.Equal(t, 1, queued())

			args["body"] = "Something else"
			require.Equal(t, "idempotency key was already used with a different request",
				mcpErrorMessage(t, mcpCallToolResult(t, s.mcpTestServer, "reply", tool, args)))
		})
	}
}
