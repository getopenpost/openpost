package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/openpost/backend/internal/services/analytics"
	"github.com/stretchr/testify/require"
)

type externalTestGate struct{}

func (externalTestGate) IsEffectiveEnabled(context.Context, string, string) (bool, error) {
	return true, nil
}

func TestExternalAnalyticsRequiresEditorAndWorkspaceAccount(t *testing.T) {
	t.Parallel()
	db := newAnalyticsHandlerTestDB(t, "ws-1", "ws-2")
	ctx := t.Context()
	_, err := db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "ws-1", UserID: "user-1", Role: models.WorkspaceRoleViewer}).Exec(ctx)
	require.NoError(t, err)
	for _, ws := range []string{"ws-1", "ws-2"} {
		_, err = db.NewInsert().Model(&models.SocialAccount{ID: ws + "-channel", WorkspaceID: ws, Slug: "channel", Platform: "youtube", AccountID: ws, AccountUsername: "example", AccessTokenEnc: []byte("encrypted"), IsActive: true, CreatedAt: time.Now(), GrantedScopes: "https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/yt-analytics.readonly"}).Exec(ctx)
		require.NoError(t, err)
	}
	service := analytics.NewService(db, analyticsHandlerTokenSource{})
	service.SetFeatureGate(externalTestGate{})
	platformtest.Add(&service.Adapters, "youtube", platform.NewYouTubeAdapter("", "", ""))
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0"))
	NewAnalyticsHandler(db, testAuthenticator{}, service).RegisterRoutes(api)
	call := func(method, path, body string, want int) analytics.ExternalAnalyticsState {
		t.Helper()
		req := httptest.NewRequestWithContext(ctx, method, "/api/v1/analytics/external/"+path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer web-token")
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, req)
		require.Equal(t, want, rec.Code, rec.Body.String())
		var st analytics.ExternalAnalyticsState
		if want == http.StatusOK {
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &st))
		}
		return st
	}
	choice := `{"workspace_id":"ws-1","enabled":true,"automatic":true,"history_days":90}`
	link := `{"workspace_id":"ws-1","url":"https://youtu.be/H3lloWoRld1"}`
	state := call(http.MethodGet, "ws-1-channel?workspace_id=ws-1", "", 200)
	require.True(t, state.Supported)
	require.False(t, state.Enabled)
	call(http.MethodPut, "ws-1-channel", choice, 403)
	call(http.MethodPost, "ws-1-channel/track", link, 403)
	_, err = db.NewUpdate().Model((*models.WorkspaceMember)(nil)).Set("role=?", models.WorkspaceRoleEditor).Where("workspace_id='ws-1' AND user_id='user-1'").Exec(ctx)
	require.NoError(t, err)
	call(http.MethodPost, "ws-2-channel/track", link, 404)
	call(http.MethodPut, "ws-1-channel", strings.Replace(choice, "90", "13", 1), 422)
	state = call(http.MethodPut, "ws-1-channel", choice, 200)
	require.True(t, state.Automatic)
	require.Equal(t, 90, state.HistoryDays)
	state = call(http.MethodPost, "ws-1-channel/track", link, 200)
	require.True(t, state.Automatic)
	require.Equal(t, 90, state.HistoryDays)
	require.Len(t, state.Links, 1)
	require.Equal(t, "pending", state.Links[0].Status)
}
