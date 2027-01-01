package handlers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

func TestImageHistoryReadsOnlyMetadata(t *testing.T) {
	h, ctx := newImageEditorHandlerTest(t)
	create := &CreateImageEditorDesignInput{}
	create.Body.WorkspaceID = "workspace-1"
	create.Body.Title = "Draft"
	create.Body.PresetKey = "instagram-square"
	head, err := h.createDesign(ctx, create)
	require.NoError(t, err)
	checkpoint := &CreateImageEditorCheckpointInput{PathID: head.Body.ID}
	checkpoint.Body.ExpectedRevision = head.Body.Revision
	checkpoint.Body.Name = "Approved"
	saved, err := h.createCheckpoint(ctx, checkpoint)
	require.NoError(t, err)
	page, err := h.listRevisions(ctx, &ListImageEditorRevisionsInput{PathID: head.Body.ID})
	require.NoError(t, err)
	require.Len(t, page.Body.Revisions, 1)
	require.Equal(t, saved.Body.ID, page.Body.Revisions[0].ID)
}

func TestVideoHistoryPagesAndDetails(t *testing.T) {
	s := newVideoProjectTestServer(t)
	now := time.Now().UTC()
	var projects []models.VideoProject
	var revisions []models.VideoProjectRevision
	var conflicts []models.VideoProjectConflict
	for i := 1; i <= 51; i++ {
		id := fmt.Sprintf("p%02d", i)
		projects = append(projects, models.VideoProject{ID: id, Name: id, WorkspaceID: "ws-1", CreatedByUserID: "user-editor", UpdatedByUserID: "user-editor", UpdatedAt: now, HeadRevision: 51, DocumentJSON: `{"name":"head"}`})
		revisions = append(revisions, models.VideoProjectRevision{ID: id, ProjectID: "p01", Revision: int64(i), Kind: "autosave", AuthorUserID: "user-editor", DocumentJSON: fmt.Sprintf(`{"revision":%d}`, i)})
		conflicts = append(conflicts, models.VideoProjectConflict{ID: id, Name: id, MutationID: id, ProjectID: "p01", BaseRevision: 1, HeadRevision: 51, AuthorUserID: "user-editor", CreatedAt: now, DocumentJSON: fmt.Sprintf(`{"name":"%s"}`, id)})
	}
	for _, rows := range []any{&projects, &revisions, &conflicts} {
		_, err := s.db.NewInsert().Model(rows).Exec(t.Context())
		require.NoError(t, err)
	}
	get := func(t *testing.T, path string) []byte {
		r := s.request(t, "viewer-token", http.MethodGet, "/api/v1/"+path+"?workspace_id=ws-1", nil)
		require.Equal(t, 200, r.Code, r.Body.String())
		return r.Body.Bytes()
	}
	for _, item := range []struct{ path, want string }{
		{"revisions/2", `{"revision":2}`}, {"conflicts/p02", `{"name":"p02"}`},
	} {
		t.Run(item.path, func(t *testing.T) {
			var detail struct{ Document json.RawMessage }
			require.NoError(t, json.Unmarshal(get(t, "video-projects/p01/"+item.path), &detail))
			require.JSONEq(t, item.want, string(detail.Document))
			other := s.request(t, "viewer-token", http.MethodGet, "/api/v1/video-projects/p02/"+item.path+"?workspace_id=ws-1", nil)
			require.Equal(t, 404, other.Code)
		})
	}
	for _, tc := range []struct {
		path, key   string
		first, last any
	}{
		{"video-projects", "id", "p01", "p51"}, {"video-project-summaries", "id", "p01", "p51"},
		{"video-projects/p01/revisions", "revision", float64(51), float64(1)}, {"video-projects/p01/conflicts", "id", "p51", "p01"},
	} {
		t.Run(tc.path, func(t *testing.T) {
			path := "/api/v1/" + tc.path + "?workspace_id=ws-1"
			var rows []map[string]any
			first := s.request(t, "viewer-token", http.MethodGet, path, nil)
			require.Equal(t, 200, first.Code, first.Body.String())
			require.NoError(t, json.Unmarshal(first.Body.Bytes(), &rows))
			require.Equal(t, 50, len(rows))
			require.Equal(t, tc.first, rows[0][tc.key])
			for _, row := range rows {
				require.NotContains(t, row, "document")
			}
			cursor := first.Header().Get("X-Next-Cursor")
			require.NotEmpty(t, cursor)
			last := s.request(t, "viewer-token", http.MethodGet, path+"&cursor="+url.QueryEscape(cursor), nil)
			require.Equal(t, 200, last.Code, last.Body.String())
			require.NoError(t, json.Unmarshal(last.Body.Bytes(), &rows))
			require.Len(t, rows, 1)
			require.Equal(t, tc.last, rows[0][tc.key])
			require.Empty(t, last.Header().Get("X-Next-Cursor"))
			require.Equal(t, 400, s.request(t, "viewer-token", http.MethodGet, path+"&cursor=invalid", nil).Code)
		})
	}
}

func TestVideoHistorySavePrunesOnlyUnprotectedRevisions(t *testing.T) {
	s := newVideoProjectTestServer(t)
	ctx := t.Context()
	project := models.VideoProject{ID: "cut", Name: "Cut", WorkspaceID: "ws-1", CreatedByUserID: "user-editor", UpdatedByUserID: "user-editor", HeadRevision: 134, DocumentJSON: `{"name":"cut"}`}
	_, err := s.db.NewInsert().Model(&project).Exec(ctx)
	require.NoError(t, err)
	var revisions []models.VideoProjectRevision
	for i := 1; i <= 134; i++ {
		revisions = append(revisions, models.VideoProjectRevision{ID: fmt.Sprint(i), ProjectID: "cut", Revision: int64(i), Kind: "autosave", AuthorUserID: "user-editor", DocumentJSON: `{"name":"cut"}`, ExpiresAt: time.Now().Add(time.Hour)})
	}
	_, err = s.db.NewInsert().Model(&revisions).Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.VideoProjectCheckpoint{ID: "saved", ProjectID: "cut", Name: "Approved", Revision: 1, CreatedByUserID: "user-editor"}).Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.VideoProjectConflict{ID: "phone", ProjectID: "cut", Name: "Phone", BaseRevision: 2, HeadRevision: 3, MutationID: "phone", AuthorUserID: "user-editor"}).Exec(ctx)
	require.NoError(t, err)
	save := func(id string, base int) int {
		return s.request(t, "editor-token", http.MethodPost, "/api/v1/video-projects/cut/mutations", map[string]any{
			"workspace_id": "ws-1", "mutation_id": id, "base_revision": base,
			"operations": []map[string]any{{"kind": "set", "target": "project:title", "path": "/title", "value": id}},
		}).Code
	}
	require.Equal(t, 200, save("new", 134))
	var kept []int64
	require.NoError(t, s.db.NewSelect().Model((*models.VideoProjectRevision)(nil)).Column("revision").Where("project_id = 'cut'").Order("revision").Scan(ctx, &kept))
	require.Equal(t, 132, len(kept))
	require.Equal(t, []int64{1, 2, 3, 7}, kept[:4])
	require.Equal(t, int64(135), kept[len(kept)-1])
	require.Equal(t, 200, save("new", 134))
	require.Equal(t, 409, save("stale", 4))
	require.Equal(t, 200, save("from-checkpoint", 1))
	var branch models.VideoProjectConflict
	require.NoError(t, s.db.NewSelect().Model(&branch).Where("mutation_id = 'from-checkpoint'").Scan(ctx))
	require.JSONEq(t, `{"name":"cut","title":"from-checkpoint"}`, branch.DocumentJSON)
	require.Equal(t, 200, save("from-history", 7))
	require.NoError(t, s.db.NewSelect().Model(&branch).Where("mutation_id = 'from-history'").Scan(ctx))
	require.Equal(t, int64(135), branch.HeadRevision, "the overlapping edit was on the last page")
}

func TestVideoHistoryAccessAndRetention(t *testing.T) {
	s := newVideoProjectTestServer(t)
	ctx := t.Context()
	_, err := s.db.NewInsert().Model(&models.VideoProject{ID: "cut", Name: "Cut", WorkspaceID: "ws-1", CreatedByUserID: "user-editor", UpdatedByUserID: "user-editor", HeadRevision: 4}).Exec(ctx)
	require.NoError(t, err)
	for i := 1; i <= 4; i++ {
		_, err = s.db.NewInsert().Model(&models.VideoProjectRevision{ID: fmt.Sprint(i), ProjectID: "cut", Revision: int64(i), Kind: "autosave", AuthorUserID: "user-editor", ExpiresAt: time.Now().Add(-time.Hour)}).Exec(ctx)
		require.NoError(t, err)
	}
	_, err = s.db.NewInsert().Model(&models.VideoProjectConflict{ID: "phone", ProjectID: "cut", Name: "Phone", BaseRevision: 1, HeadRevision: 2, MutationID: "phone", AuthorUserID: "user-editor"}).Exec(ctx)
	require.NoError(t, err)
	get := func(path string) int {
		return s.request(t, "viewer-token", http.MethodGet, "/api/v1/video-projects"+path, nil).Code
	}
	t.Run("authorize first", func(t *testing.T) {
		require.Equal(t, 403, get("/missing/revisions?workspace_id=ws-2"))
	})
	t.Run("invalid cursor", func(t *testing.T) {
		require.Equal(t, 400, get("?workspace_id=ws-1&cursor="+encodeEditorRevisionCursor(time.Now(), "bad\x00id")))
	})
	t.Run("pinned revisions", func(t *testing.T) {
		r := s.request(t, "viewer-token", http.MethodGet, "/api/v1/video-projects/cut/revisions?workspace_id=ws-1", nil)
		var list []VideoProjectRevisionResponse
		require.NoError(t, json.Unmarshal(r.Body.Bytes(), &list))
		require.Len(t, list, 3)
		for _, id := range []string{"1", "2", "4"} {
			require.Equal(t, 200, get("/cut/revisions/"+id+"?workspace_id=ws-1"))
		}
		require.Equal(t, 404, get("/cut/revisions/3?workspace_id=ws-1"))
	})
}

func TestImageHistoryTemplatesPage(t *testing.T) {
	h, ctx := newImageEditorHandlerTest(t)
	var templates []models.DesignTemplate
	for i := 1; i <= 51; i++ {
		templates = append(templates, models.DesignTemplate{ID: fmt.Sprintf("t%02d", i), WorkspaceID: "workspace-1", CreatedByID: "user-1", Name: "Launch", SnapshotJSON: "{}"})
	}
	_, err := h.db.NewInsert().Model(&templates).Exec(ctx)
	require.NoError(t, err)
	page, err := h.listTemplates(ctx, &ListImageEditorTemplatesInput{WorkspaceID: "workspace-1"})
	require.NoError(t, err)
	require.Equal(t, len(builtinImageEditorTemplates())+50, len(page.Body.Templates))
	require.NotEmpty(t, page.NextCursor)
	last, err := h.listTemplates(ctx, &ListImageEditorTemplatesInput{WorkspaceID: "workspace-1", Cursor: page.NextCursor})
	require.NoError(t, err)
	require.Empty(t, last.NextCursor)
	require.Len(t, last.Body.Templates, 1)
	require.Equal(t, "t01", last.Body.Templates[0].ID)
}
