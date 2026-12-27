package handlers

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

const batchDeletePath = "/api/v1/publications/batch-delete"

func batchDeleteServer(t *testing.T, srv *mcpTestServer) *echo.Echo {
	t.Helper()
	h := srv.handler.publicationHandler()
	h.auth = testAuthenticator{}
	server := echo.New()
	h.RegisterRoutes(humaecho.NewV4WithGroup(server, server.Group("/api/v1"), huma.DefaultConfig("Test", "1")))
	return server
}

func batchDraft(t *testing.T, srv *mcpTestServer, workspaceID string) BatchDeletePublicationItem {
	t.Helper()
	draft, err := srv.handler.publicationHandler().publicationApplication().Create(t.Context(), "user-1", CreatePublicationBody{WorkspaceID: workspaceID, SourceText: "News"})
	require.NoError(t, err)
	return BatchDeletePublicationItem{draft.ID, draft.Revision}
}

func TestBatchDeletePublications(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)
	server := batchDeleteServer(t, srv)
	ctx := t.Context()
	first, last := batchDraft(t, srv, "ws-1"), batchDraft(t, srv, "ws-1")
	stale, foreign := batchDraft(t, srv, "ws-1"), batchDraft(t, srv, "ws-2")
	_, err := srv.db.NewUpdate().Model((*models.Publication)(nil)).Set("revision = revision + 1").Where("id = ?", stale.ID).Exec(ctx)
	require.NoError(t, err)
	seedPipelinePublication(t, srv.db, models.PublicationStatusScheduled)
	seedPipelineJob(t, srv.db, "busy", "", jobStatusProcessing, time.Now())
	body := BatchDeletePublicationsBody{"ws-1", true, []BatchDeletePublicationItem{first, stale, {pipelinePublicationID, 1}, {"missing", 1}, foreign, last}}
	response := publicationApplicationRequest(ctx, t, server, http.MethodPost, batchDeletePath, body)
	require.Equal(t, 200, response.Code, response.Body.String())
	var result BatchDeletePublicationsResult
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &result))
	require.Equal(t, 2, result.Deleted)
	require.Equal(t, []string{first.ID, last.ID}, result.DeletedIDs)
	require.Len(t, result.Failed, 4)
	for i, status := range []int{409, 409, 404, 404} {
		failure := result.Failed[i]
		require.Equal(t, body.Publications[i+1].ID, failure.ID)
		require.Equal(t, status, failure.Status)
		require.NotEmpty(t, failure.Code)
		require.NotEmpty(t, failure.Message)
	}
	require.Equal(t, "draft_revision_conflict", result.Failed[0].Code)
	require.Contains(t, result.Failed[1].Message, "being published")
	require.Equal(t, result.Failed[2].Message, result.Failed[3].Message)
	require.Equal(t, result.Failed[2].Code, result.Failed[3].Code)
	require.True(t, pipelineJobExists(t, srv.db, "busy"))
	var ids []string
	require.NoError(t, srv.db.NewSelect().Model((*models.Publication)(nil)).Column("id").Scan(ctx, &ids))
	require.ElementsMatch(t, []string{stale.ID, pipelinePublicationID, foreign.ID}, ids)
}

func TestBatchDeleteValidatesBeforeDeleting(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)
	server := batchDeleteServer(t, srv)
	a, b := batchDraft(t, srv, "ws-1"), batchDraft(t, srv, "ws-1")
	tooMany := make([]BatchDeletePublicationItem, 0, 101)
	tooMany = append(tooMany, a)
	for i := range 100 {
		tooMany = append(tooMany, BatchDeletePublicationItem{fmt.Sprint(i), 1})
	}
	for _, tc := range []BatchDeletePublicationsBody{
		{"ws-1", false, []BatchDeletePublicationItem{a}},
		{"ws-1", true, []BatchDeletePublicationItem{}},
		{"ws-1", true, tooMany},
		{"ws-1", true, []BatchDeletePublicationItem{a, {a.ID, 2}}},
		{"ws-1", true, []BatchDeletePublicationItem{a, {b.ID, 0}}},
		{"ws-1", true, []BatchDeletePublicationItem{a, {"", 1}}},
	} {
		response := publicationApplicationRequest(t.Context(), t, server, http.MethodPost, batchDeletePath, tc)
		require.Equal(t, 400, response.Code, response.Body.String())
	}
	for _, revision := range []any{1.5, "1", nil} {
		invalid := map[string]any{"workspace_id": "ws-1", "confirm": true, "publications": []any{a, map[string]any{"id": b.ID, "expected_revision": revision}}}
		response := publicationApplicationRequest(t.Context(), t, server, http.MethodPost, batchDeletePath, invalid)
		require.Equal(t, http.StatusBadRequest, response.Code, response.Body.String())
	}
	response := publicationApplicationRequest(t.Context(), t, server, http.MethodPost, batchDeletePath, BatchDeletePublicationsBody{"ws-1", true, []BatchDeletePublicationItem{a, b}})
	require.Equal(t, 200, response.Code, response.Body.String())
	var result BatchDeletePublicationsResult
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &result))
	require.Equal(t, BatchDeletePublicationsResult{2, []string{a.ID, b.ID}, []BatchDeletePublicationFailure{}}, result)
}

func TestBatchDeleteRequiresEditAccess(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)
	server := batchDeleteServer(t, srv)
	ctx := t.Context()
	draft := batchDraft(t, srv, "ws-1")
	for _, role := range []string{models.WorkspaceRoleViewer, ""} {
		var err error
		if role == "" {
			_, err = srv.db.NewDelete().Model((*models.WorkspaceMember)(nil)).Where("workspace_id = ?", "ws-1").Exec(ctx)
		} else {
			_, err = srv.db.NewUpdate().Model((*models.WorkspaceMember)(nil)).Set("role = ?", role).Where("workspace_id = ?", "ws-1").Exec(ctx)
		}
		require.NoError(t, err)
		response := publicationApplicationRequest(ctx, t, server, http.MethodPost, batchDeletePath, BatchDeletePublicationsBody{"ws-1", true, []BatchDeletePublicationItem{draft}})
		require.Equal(t, 403, response.Code, response.Body.String())
	}
}

func TestBatchDeleteRedactsDatabaseFailure(t *testing.T) {
	failure := batchDeleteFailure("post", publicationApplicationError(errors.New("sensitive query")))
	require.Equal(t, 503, failure.Status)
	require.NotContains(t, failure.Message, "sensitive")
}

func TestMCPBatchDeleteReplaysPartialResult(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)
	draft := batchDraft(t, srv, "ws-1")
	args := map[string]any{"workspace_id": "ws-1", "confirm": false, "idempotency_key": "batch-key", "publications": []BatchDeletePublicationItem{{"missing", 1}, draft}}
	call := func(id string) map[string]any {
		return mcpCallToolResult(t, srv, id, "batch_delete_publications", args)
	}
	require.Contains(t, fmt.Sprint(call("unconfirmed")), "confirm")
	args["confirm"] = true
	result := mcpRequireToolSuccess(t, srv, "delete", "batch_delete_publications", args)["structuredContent"].(map[string]any)
	require.Equal(t, []any{draft.ID}, result["deleted_ids"])
	require.Len(t, result["failed"], 1)
	require.Equal(t, result, mcpRequireToolSuccess(t, srv, "retry", "batch_delete_publications", args)["structuredContent"])
	args["publications"] = []BatchDeletePublicationItem{draft}
	require.Contains(t, fmt.Sprint(call("changed")), "different request")
}
