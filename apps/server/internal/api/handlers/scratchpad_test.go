package handlers

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/scratchpad"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func TestScratchpadCapturePlanAndHandoff(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	db.SetMaxOpenConns(1)
	ctx := t.Context()
	for _, workspace := range []string{"studio", "outside"} {
		seedFKWorkspace(t, db, workspace, "", "user-1")
		_, err := db.NewInsert().Model(&models.WorkspaceMember{
			WorkspaceID: workspace, UserID: "user-1", Role: models.WorkspaceRoleEditor, Status: models.WorkspaceMemberStatusActive,
		}).Exec(ctx)
		require.NoError(t, err)
		_, err = db.NewInsert().Model(&models.MediaAttachment{
			ID: "photo-" + workspace, WorkspaceID: workspace, FilePath: "image.png", MimeType: "image/png", FileHash: "hash",
		}).Exec(ctx)
		require.NoError(t, err)
	}
	server := echo.New()
	api := humaecho.NewV4WithGroup(server, server.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	h := NewPublicationHandler(db, testAuthenticator{}, nil)
	h.RegisterScratchpadRoutes(api)
	call := func(method, path string, input any, status int, out any) {
		t.Helper()
		res := publicationApplicationRequest(ctx, t, server, method, "/api/v1/scratchpad"+path, input)
		require.Equal(t, status, res.Code, "%s %s: %s", method, path, res.Body)
		if out != nil {
			require.NoError(t, json.Unmarshal(res.Body.Bytes(), out))
		}
	}
	var source, note scratchpad.ScratchpadItem
	call(http.MethodPost, "", map[string]any{"workspace_id": "studio", "source_url": "https://unavailable.invalid/story", "source_author": "José"}, 200, &source)
	require.NotEmpty(t, source.ID)
	require.Equal(t, 1, source.Revision)
	require.NotNil(t, source.MediaIDs)
	var page scratchpad.Page
	call(http.MethodGet, "?workspace_id=studio&search=jose", nil, 200, &page)
	require.Equal(t, 1, page.Total)
	require.Equal(t, []scratchpad.ScratchpadItem{source}, page.Items)
	call(http.MethodGet, "/"+source.ID+"?workspace_id=outside", nil, 404, nil)
	call(http.MethodPost, "", map[string]any{"workspace_id": "outside", "reference_ids": []string{source.ID}}, 400, nil)
	call(http.MethodPost, "", map[string]any{"workspace_id": "studio", "media_ids": []string{"photo-outside"}}, 400, nil)
	call(http.MethodPost, "/"+source.ID+"/draft", map[string]any{"workspace_id": "studio", "expected_revision": 1}, 400, nil)
	body := map[string]any{"workspace_id": "studio", "text": "private launch metrics", "reference_ids": []string{source.ID}, "media_ids": []string{"photo-studio"}, "source_excerpt": "Someone else's words", "source_url": "https://example.org/ref"}
	call(http.MethodPost, "", body, 200, &note)
	require.Equal(t, []string{source.ID}, note.ReferenceIDs)
	require.Equal(t, []string{"photo-studio"}, note.MediaIDs)
	service := scratchpad.New(db)
	actor := workspaceActor(ctx, "user-1")
	selected, err := service.GetMany(ctx, actor, "studio", []string{note.ID, source.ID})
	require.NoError(t, err)
	require.Equal(t, []scratchpad.ScratchpadItem{note, source}, selected)
	_, err = service.GetMany(ctx, actor, "outside", []string{note.ID})
	require.ErrorIs(t, err, scratchpad.ErrNotFound)
	body["draft_text"] = "Our first launch"
	body["expected_revision"] = 1
	call(http.MethodPut, "/"+note.ID, body, 200, &note)
	require.Equal(t, 2, note.Revision)
	call(http.MethodPut, "/"+note.ID, body, 409, nil)

	changes := []scratchpad.ScratchpadPlanChange{
		{ID: source.ID, ExpectedRevision: 1, PlannedDate: "2026-12-17"},
		{ID: note.ID, ExpectedRevision: 1, PlannedDate: "2026-12-18"},
	}
	plan := map[string]any{"workspace_id": "studio", "items": changes}
	call(http.MethodPut, "/plan", plan, 409, nil)
	call(http.MethodGet, "?workspace_id=studio&planned_from=2026-12-17", nil, 200, &page)
	require.Zero(t, page.Total)
	changes[1].ExpectedRevision = 2
	call(http.MethodPut, "/plan", plan, 200, &page)
	require.Len(t, page.Items, 2)
	require.Equal(t, source.ID, page.Items[0].ID)
	require.Equal(t, 3, page.Items[1].Revision)
	call(http.MethodGet, "?workspace_id=studio&planned_from=2026-12-18&planned_to=2026-12-18", nil, 200, &page)
	require.Len(t, page.Items, 1)
	require.Equal(t, note.ID, page.Items[0].ID)
	for _, table := range []string{"publications", "jobs"} {
		count, err := db.NewSelect().Table(table).Count(ctx)
		require.NoError(t, err)
		require.Zero(t, count)
	}

	draft := map[string]any{"workspace_id": "studio", "expected_revision": 3}
	call(http.MethodPost, "/"+note.ID+"/draft", draft, 200, &note)
	require.NotEmpty(t, note.PublicationID)
	var replay scratchpad.ScratchpadItem
	call(http.MethodPost, "/"+note.ID+"/draft", draft, 200, &replay)
	require.Equal(t, note, replay)
	count, err := db.NewSelect().Table("publications").Count(ctx)
	require.NoError(t, err)
	require.EqualValues(t, 1, count)
	post, err := h.publicationApplication().Get(ctx, "user-1", note.PublicationID)
	require.NoError(t, err)
	require.Equal(t, "Our first launch", post.SourceText)
	require.Empty(t, post.SourceURL)
	require.Empty(t, post.Media)
	require.Empty(t, post.Renditions)
	require.Empty(t, post.ScheduledAt)
	require.Equal(t, "draft", post.Status)
	encoded, err := json.Marshal(post)
	require.NoError(t, err)
	for _, private := range []string{"metrics", "example.org", "Someone else's words", "photo-studio", source.ID} {
		require.NotContains(t, string(encoded), private)
	}
	call(http.MethodDelete, "/"+note.ID+"?workspace_id=studio&expected_revision=3", nil, 409, nil)
	call(http.MethodDelete, "/"+note.ID+"?workspace_id=studio&expected_revision=4", nil, 204, nil)
	_, err = h.publicationApplication().Get(ctx, "user-1", note.PublicationID)
	require.NoError(t, err)
	linkPath := "/drafts/" + note.PublicationID
	linkBody := map[string]any{"workspace_id": "outside", "planned_date": "2026-12-19"}
	call(http.MethodPost, linkPath, linkBody, 404, nil)
	linkBody["workspace_id"] = "studio"
	// Choosing a generated draft retains the original item's planned day and
	// attribution. The saved source cannot be replaced by a stale session.
	attach := map[string]any{"workspace_id": "studio", "planned_date": "", "item_id": source.ID, "expected_revision": 1}
	call(http.MethodPost, linkPath, attach, 409, nil)
	attach["expected_revision"] = 2
	var joined scratchpad.ScratchpadItem
	call(http.MethodPost, linkPath, attach, 200, &joined)
	require.Equal(t, source.ID, joined.ID)
	require.Equal(t, "2026-12-17", joined.PlannedDate)
	require.Equal(t, source.SourceURL, joined.SourceURL)
	require.Equal(t, note.PublicationID, joined.PublicationID)
	call(http.MethodPost, linkPath, attach, 200, &replay)
	require.Equal(t, joined, replay)
	call(http.MethodDelete, "/"+joined.ID+"?workspace_id=studio&expected_revision=3", nil, 204, nil)
	var linked scratchpad.ScratchpadItem
	call(http.MethodPost, linkPath, linkBody, 200, &linked)
	require.Equal(t, note.PublicationID, linked.PublicationID)
	require.Equal(t, "2026-12-19", linked.PlannedDate)
	require.Empty(t, linked.DraftText)
	linkBody["planned_date"] = "2026-12-21"
	linkBody["require_unlinked"] = true
	call(http.MethodPost, linkPath, linkBody, 409, nil)
	delete(linkBody, "require_unlinked")
	call(http.MethodPost, linkPath, linkBody, 200, &replay)
	require.Equal(t, linked, replay)
	unchanged, err := h.publicationApplication().Get(ctx, "user-1", note.PublicationID)
	require.NoError(t, err)
	require.Equal(t, post, unchanged)
	_, err = db.NewUpdate().Model((*models.Publication)(nil)).Set("status=?", models.PublicationStatusPublished).Where("id=?", note.PublicationID).Exec(ctx)
	require.NoError(t, err)
	call(http.MethodPost, linkPath, linkBody, 404, nil)
	require.NoError(t, h.publicationApplication().Delete(ctx, "user-1", post.ID, post.Revision))
	call(http.MethodGet, "/"+linked.ID+"?workspace_id=studio", nil, 404, nil)
	// A note with its own content survives removal of the derived post.
	var original scratchpad.ScratchpadItem
	call(http.MethodPost, "", map[string]any{"workspace_id": "studio", "text": "Keep this thought", "draft_text": "Public copy"}, 200, &original)
	call(http.MethodPost, "/"+original.ID+"/draft", map[string]any{"workspace_id": "studio", "expected_revision": 1}, 200, &original)
	require.NoError(t, h.publicationApplication().Delete(ctx, "user-1", original.PublicationID, 1))
	var retained scratchpad.ScratchpadItem
	call(http.MethodGet, "/"+original.ID+"?workspace_id=studio", nil, 200, &retained)
	require.Empty(t, retained.PublicationID)
	require.Equal(t, original.Revision+1, retained.Revision)
	require.Equal(t, "Keep this thought", retained.Text)
	require.Equal(t, "Public copy", retained.DraftText)
	_, err = db.NewUpdate().Model((*models.WorkspaceMember)(nil)).Set("role=?", models.WorkspaceRoleViewer).Where("workspace_id=?", "studio").Exec(ctx)
	require.NoError(t, err)
	call(http.MethodGet, "?workspace_id=studio", nil, 403, nil)
	call(http.MethodGet, "/"+source.ID+"?workspace_id=studio", nil, 403, nil)
	call(http.MethodPost, "", map[string]any{"workspace_id": "studio", "text": "denied"}, 403, nil)
}
