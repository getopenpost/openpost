package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/search"
	"github.com/stretchr/testify/require"
)

// Search finds for each role exactly what the direct reads give that role.
func TestSearchFindsOnlyWhatEachRoleMayRead(t *testing.T) {
	f := newReviewOnlyFixture(t, true)
	db := f.srv.db
	_, err := db.NewRaw(`INSERT INTO scratchpad_items (id, workspace_id, text, source_url, source_author, source_excerpt, draft_text) VALUES ('note', 'ws-1', 'client note', '', '', '', '')`).Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewUpdate().Model((*models.MediaAttachment)(nil)).Set("alt_text = 'client picture', original_filename = 'client.png', dominant_type = 'image'").Where("id = 'media-library'").Exec(t.Context())
	require.NoError(t, err)

	routes := func(auth middleware.Authenticator) *echo.Echo {
		server := echo.New()
		RegisterSearchRoutes(humaecho.NewV4WithGroup(server, server.Group("/api/v1"), huma.DefaultConfig("Test", "1")), db, auth)
		return server
	}
	found := func(server *echo.Echo, workspaceID, words string) []string {
		t.Helper()
		response := f.get(t, server, "/api/v1/search?workspace_id="+workspaceID+"&q="+words)
		require.Equal(t, http.StatusOK, response.Code, response.Body.String())
		var answer search.Findings
		require.NoError(t, json.Unmarshal(response.Body.Bytes(), &answer))
		ids := []string{}
		for _, group := range answer.Groups {
			for _, result := range group.Results {
				ids = append(ids, result.ID)
			}
		}
		return ids
	}
	team, client, otherClient := routes(testAuthenticator{}), routes(reviewClientAuthenticator{}), routes(reviewSecondClientAuthenticator{})

	require.ElementsMatch(t, []string{f.sentToClient.ID, f.sentToOther.ID, "note", "media-library"}, found(team, "ws-1", "client"))
	require.Equal(t, []string{f.sentToClient.ID}, found(client, "ws-1", "client"))
	require.Equal(t, []string{f.sentToOther.ID}, found(otherClient, "ws-1", "client"))
	require.Empty(t, found(client, "ws-1", "anyone"), "a draft nobody sent them does not exist for them")
	require.Equal(t, []string{f.published.ID}, found(client, "ws-1", "published"))
	require.Equal(t, []string{f.otherWorkspaceDraft}, found(team, "ws-2", "draft"))

	require.Equal(t, http.StatusForbidden, f.get(t, otherClient, "/api/v1/search?workspace_id=ws-2&q=draft").Code)
	require.Equal(t, http.StatusUnprocessableEntity, f.get(t, team, "/api/v1/search?workspace_id=ws-1&q=").Code)
	require.Equal(t, http.StatusUnprocessableEntity, f.get(t, team, "/api/v1/search?q=draft").Code)

	// Outside review-only, a client reads the library but still no working notes.
	_, err = db.NewUpdate().Model((*models.Workspace)(nil)).Set("approver_review_only = false").Where("id = 'ws-1'").Exec(t.Context())
	require.NoError(t, err)
	require.ElementsMatch(t, []string{f.sentToClient.ID, f.sentToOther.ID, "media-library"}, found(client, "ws-1", "client"))
}

func TestSearchForAnApplicationWithoutAWorkspaceGrantIsRefused(t *testing.T) {
	f := newReviewOnlyFixture(t, false)
	ctx := context.WithValue(context.WithValue(t.Context(), middleware.UserIDKey, "user-1"), middleware.InstallationIDKey, "installation-1")
	_, err := newSearchHandler(f.srv.db).search(ctx, &SearchInput{WorkspaceID: "ws-1", Text: "client"})
	require.Error(t, err)
}

// An agent finds what its user may read, in the workspace of its grant only.
func TestMCPSearchKeepsTheReadersWorkspace(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)
	srv.handler.auth = mcpScopeAuthenticator{"read": {UserID: "user-1", WorkspaceID: "ws-1", Scope: "mcp:read"}}
	for _, workspaceID := range []string{"ws-1", "ws-2"} {
		_, err := srv.db.NewRaw(`INSERT INTO scratchpad_items (id, workspace_id, text, source_url, source_author, source_excerpt, draft_text) VALUES (?, ?, 'Slow café mornings', '', '', '', '')`, "note-"+workspaceID, workspaceID).Exec(t.Context())
		require.NoError(t, err)
	}
	ask := func(workspaceID string) map[string]any {
		return mcpCallOperation(t, srv, "read", "query_operation", "query_operation", map[string]any{
			"operation": "search_workspace", "arguments": map[string]any{"workspace_id": workspaceID, "q": "cafe"},
		})
	}
	groups := mcpStructuredContent(t, ask("ws-1"))["groups"].([]any)
	require.Len(t, groups, 1)
	results := groups[0].(map[string]any)["results"].([]any)
	require.Len(t, results, 1)
	require.Equal(t, "note-ws-1", results[0].(map[string]any)["id"])
	mcpToolFailure(t, ask("ws-2"))
}
