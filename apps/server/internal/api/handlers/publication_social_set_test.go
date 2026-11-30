package handlers

import (
	"context"
	"net/http"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

func TestPublicationWritesRejectUnknownSocialSetsWithAClientError(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)
	ctx := context.Background()
	restEcho := echo.New()
	api := humaecho.NewV4WithGroup(restEcho, restEcho.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	NewPublicationHandler(srv.db, testAuthenticator{}, nil).RegisterRoutes(api)

	created := publicationApplicationRequest(ctx, t, restEcho, http.MethodPost, "/api/v1/publications", map[string]any{
		"workspace_id": "ws-1", "content_profile": models.ContentProfileShortText,
		"source_text": "Draft", "social_account_ids": []string{"account-1"},
		"social_set_id": "missing-set", "title": "Draft",
	})
	require.Equal(t, http.StatusNotFound, created.Code, created.Body.String())

	draft, rpcErr := srv.handler.createPublication(ctx, "user-1", map[string]any{
		"workspace_id": "ws-1", "content_profile": models.ContentProfileShortText,
		"source_text": "Draft", "social_account_ids": []string{"account-1"},
	})
	require.Nil(t, rpcErr)
	publicationID := draft.(map[string]any)["structuredContent"].(map[string]any)["publication"].(mcpPublicationStatus).ID

	updated := publicationApplicationRequest(ctx, t, restEcho, http.MethodPut, "/api/v1/publications/"+publicationID, map[string]any{
		"expected_revision": 1, "social_set_id": "missing-set",
	})
	require.Equal(t, http.StatusNotFound, updated.Code, updated.Body.String())

	_, rpcErr = srv.handler.createPublication(ctx, "user-1", map[string]any{
		"workspace_id": "ws-1", "content_profile": models.ContentProfileShortText,
		"source_text": "Draft", "social_account_ids": []string{"account-1"}, "social_set_id": "missing-set",
	})
	require.NotNil(t, rpcErr)
	require.Equal(t, -32602, rpcErr.Code)
	_, rpcErr = srv.handler.updatePublication(ctx, "user-1", map[string]any{
		"publication_id": publicationID, "expected_revision": 1, "social_set_id": "missing-set",
	})
	require.NotNil(t, rpcErr)
	require.Equal(t, -32602, rpcErr.Code)
}
