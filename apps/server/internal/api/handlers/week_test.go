package handlers

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"net/http"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/models"
	analyticsservice "github.com/openpost/backend/internal/services/analytics"
	"github.com/stretchr/testify/require"
)

func newWeekTestServer(t *testing.T) (screenshotTestServer, *mediaMemoryStorage) {
	t.Helper()
	db := newMediaTestDB(t, "workspace-1", models.WorkspaceRoleEditor)
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	storage := &mediaMemoryStorage{objects: make(map[string][]byte)}
	media := NewMediaHandler(db, storage, nil, testAuthenticator{}, nil)
	NewWeekHandler(db, testAuthenticator{}, analyticsservice.NewService(db, nil), NewScreenshotTemplateRenderer(db, storage, media)).RegisterRoutes(api)
	return screenshotTestServer{e, db}, storage
}

func (srv screenshotTestServer) sendLastWeek(t *testing.T, posts int) {
	t.Helper()
	for index := range posts {
		at := time.Now().UTC().AddDate(0, 0, -7)
		_, err := srv.db.NewInsert().Model(&models.Publication{ID: fmt.Sprintf("post-%d", index), WorkspaceID: "workspace-1", CreatedByID: "user-1", Status: models.PublicationStatusPublished, ActualRunAt: at}).Exec(t.Context())
		require.NoError(t, err)
	}
}

func weekCardRequest() map[string]any {
	return map[string]any{
		"workspace_id": "workspace-1", "shape": "landscape", "appearance": "light",
		"labels": map[string]any{
			"period": "last week", "seen": "views", "sent": "posts sent", "followers": "followers", "streak": "weeks in a row",
			"answered": "replies", "versus": "on the week before", "days": []string{"M", "T", "W", "T", "F", "S", "S"},
		},
	}
}

func TestWeekCardPostsThePixelsItPreviewed(t *testing.T) {
	t.Parallel()
	srv, storage := newWeekTestServer(t)
	quiet := srv.request(t, http.MethodPost, "/analytics/week/card", weekCardRequest())
	require.Equal(t, http.StatusConflict, quiet.Code, "a week with nothing in it has no picture")

	srv.sendLastWeek(t, 3)
	preview := srv.request(t, http.MethodPost, "/analytics/week/card", weekCardRequest())
	require.Equal(t, http.StatusOK, preview.Code, preview.Body.String())
	var drawn struct {
		DataBase64    string `json:"data_base64"`
		Width, Height int
	}
	require.NoError(t, json.Unmarshal(preview.Body.Bytes(), &drawn))
	pixels, err := base64.StdEncoding.DecodeString(drawn.DataBase64)
	require.NoError(t, err)
	config, format, err := image.DecodeConfig(bytes.NewReader(pixels))
	require.NoError(t, err)
	require.Equal(t, "png", format)
	require.Contains(t, preview.Body.String(), `"facts":["3 posts sent"]`)
	require.Equal(t, [2]int{1600, 900}, [2]int{config.Width, config.Height})

	body := weekCardRequest()
	body["alt_text"] = "3 posts sent last week"
	exported := srv.request(t, http.MethodPost, "/analytics/week/card/exports", body)
	require.Equal(t, http.StatusOK, exported.Code, exported.Body.String())
	var saved struct {
		MediaID string `json:"media_id"`
	}
	require.NoError(t, json.Unmarshal(exported.Body.Bytes(), &saved))
	var media models.MediaAttachment
	require.NoError(t, srv.db.NewSelect().Model(&media).Where("id = ?", saved.MediaID).Scan(t.Context()))
	require.Equal(t, "3 posts sent last week", media.AltText)
	require.Equal(t, "week_card", media.Source)
	require.Equal(t, pixels, storage.objects[media.FilePath])
}

func TestWeekCardCanLeaveTheNameOut(t *testing.T) {
	t.Parallel()
	srv, _ := newWeekTestServer(t)
	srv.sendLastWeek(t, 1)
	draw := func(hide bool) string {
		body := weekCardRequest()
		body["hide_names"] = hide
		response := srv.request(t, http.MethodPost, "/analytics/week/card", body)
		require.Equal(t, http.StatusOK, response.Code, response.Body.String())
		return response.Body.String()
	}
	hidden, shown := draw(true), draw(false)
	require.NotEqual(t, hidden, shown)
	_, err := srv.db.NewUpdate().Table("workspaces").Set("name = 'Another name'").Where("id = 'workspace-1'").Exec(t.Context())
	require.NoError(t, err)
	require.Equal(t, hidden, draw(true), "a hidden name leaves no trace in the pixels")
	require.NotEqual(t, shown, draw(false))
}

func TestWeekIsReadByViewersAndSavedByEditors(t *testing.T) {
	t.Parallel()
	srv, _ := newWeekTestServer(t)
	srv.sendLastWeek(t, 1)
	_, err := srv.db.NewUpdate().Table("workspace_members").Set("role = ?", models.WorkspaceRoleViewer).Where("workspace_id = 'workspace-1'").Exec(t.Context())
	require.NoError(t, err)
	week := srv.request(t, http.MethodGet, "/analytics/week?workspace_id=workspace-1", nil)
	require.Equal(t, http.StatusOK, week.Code, week.Body.String())
	require.Contains(t, week.Body.String(), `"sent":{"value":1`)
	require.NotContains(t, week.Body.String(), `"seen"`)
	require.Equal(t, http.StatusBadRequest, srv.request(t, http.MethodGet, "/analytics/week?workspace_id=workspace-1&date=soon", nil).Code)
	require.Equal(t, http.StatusOK, srv.request(t, http.MethodPost, "/analytics/week/card", weekCardRequest()).Code)
	require.Equal(t, http.StatusForbidden, srv.request(t, http.MethodPost, "/analytics/week/card/exports", weekCardRequest()).Code)

	_, err = srv.db.NewDelete().Table("workspace_members").Where("workspace_id = 'workspace-1'").Exec(t.Context())
	require.NoError(t, err)
	require.Equal(t, http.StatusForbidden, srv.request(t, http.MethodGet, "/analytics/week?workspace_id=workspace-1", nil).Code)
	require.Equal(t, http.StatusForbidden, srv.request(t, http.MethodPost, "/analytics/week/card", weekCardRequest()).Code)
}
