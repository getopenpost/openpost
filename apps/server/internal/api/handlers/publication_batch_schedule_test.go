package handlers

import (
	"encoding/json"
	"errors"
	"net/http"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/services/publicationauth"
	publicationservice "github.com/openpost/backend/internal/services/publications"
	"github.com/openpost/backend/internal/services/publicationtracking"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestPublicationMutationErrorsHideInternalCauses(t *testing.T) {
	t.Parallel()
	private := errors.New("private database detail")
	for _, tc := range []struct {
		err    error
		status int
	}{
		{publicationservice.NewError(publicationservice.ErrorTemporaryUnavailable, private), http.StatusServiceUnavailable},
		{errors.Join(publicationauth.ErrReviewRequired, private), http.StatusConflict},
		{publicationApplicationError(errors.Join(publicationauth.ErrReviewRequired, private)), http.StatusConflict},
		{publicationApplicationError(errors.Join(publicationtracking.ErrUnavailable, private)), http.StatusConflict},
	} {
		err := publicationMutationHTTPError(tc.err, "failed to schedule post")
		var problem huma.StatusError
		require.ErrorAs(t, err, &problem)
		require.Equal(t, tc.status, problem.GetStatus())
		assert.NotContains(t, err.Error(), private.Error())
		assert.NotContains(t, publicationMutationMCPError(tc.err, "failed to schedule post").Message, private.Error())
	}
}

func TestBatchScheduleSearchBatchesOccupiedDates(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)
	h := srv.handler.publicationHandler()
	ctx := t.Context()
	start := time.Now().UTC().Truncate(24 * time.Hour).Add(34 * time.Hour)
	selection := &batchScheduleSelection{location: time.UTC}
	for day := range 5 {
		at := start.AddDate(0, 0, day)
		selection.dates = append(selection.dates, at)
		if day == 4 {
			break
		}
		_, err := h.publicationApplication().Create(ctx, "user-1", CreatePublicationBody{
			WorkspaceID: "ws-1", SourceText: "Reserved", SocialAccountIDs: []string{"account-1"}, ScheduledAt: &at,
		})
		require.NoError(t, err)
	}
	draft, err := h.publicationApplication().Create(ctx, "user-1", CreatePublicationBody{
		WorkspaceID: "ws-1", SourceText: "Next", SocialAccountIDs: []string{"account-1"},
	})
	require.NoError(t, err)
	post, err := h.loadPublicationForEdit(ctx, draft.ID, "user-1")
	require.NoError(t, err)
	counter := &countingQueryHook{}
	srv.db.AddQueryHook(counter)
	at, err := h.nextBatchScheduleDate(ctx, post, selection)
	require.NoError(t, err)
	require.Equal(t, start.AddDate(0, 0, 4), at)
	require.LessOrEqual(t, counter.queries.Load(), int32(1))
}

func TestBatchSchedulePreviewKeepsStorageErrorsPrivate(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)
	h := srv.handler.publicationHandler()
	at := time.Now().UTC().Add(24 * time.Hour)
	post := &models.Publication{ID: "missing", Status: models.PublicationStatusDraft, ScheduledAt: at}
	item, err := h.previewBatchScheduleItem(t.Context(), post, "user-1", &batchScheduleSelection{
		location: time.UTC, start: at.Format(time.DateOnly), end: at.Format(time.DateOnly),
	})
	require.NoError(t, err)
	require.NotEmpty(t, item.Error)
	require.NotContains(t, item.Error, "sql:")
}

func TestBatchSchedulePreviewExplainsMissingProviderSetup(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)
	h := srv.handler.publicationHandler()
	ctx := t.Context()
	draft, err := h.publicationApplication().Create(ctx, "user-1", CreatePublicationBody{
		WorkspaceID: "ws-1", SourceText: "Studio tour", SocialAccountIDs: []string{"account-1"},
	})
	require.NoError(t, err)
	post, err := h.loadPublicationForEdit(ctx, draft.ID, "user-1")
	require.NoError(t, err)
	catalog, err := providerreadiness.NewConfigurationCatalog()
	require.NoError(t, err)
	h.readiness = providerreadiness.NewService(
		&oauthReadinessLedger{control: providerreadiness.RuntimeControlStateEnabled},
		providerreadiness.ServiceOptions{Configurations: catalog, DefaultControl: providerreadiness.RuntimeControlStateEnabled},
	)
	tomorrow := time.Now().UTC().AddDate(0, 0, 1)
	item, err := h.previewBatchScheduleItem(ctx, post, "user-1", &batchScheduleSelection{
		dates: []time.Time{tomorrow}, start: tomorrow.Format(time.DateOnly), end: tomorrow.Format(time.DateOnly), location: time.UTC,
	})
	require.NoError(t, err)
	require.Contains(t, item.Error, "administrator")
	require.NotContains(t, item.Error, "reconnect")
}

func TestBatchSchedulePreviewRefusesAnEmptyDraft(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)
	h := srv.handler.publicationHandler()
	ctx := t.Context()
	// The composer titles a draft without words "Post", so the title is no sign of content.
	draft, err := h.publicationApplication().Create(ctx, "user-1", CreatePublicationBody{
		WorkspaceID: "ws-1", Title: "Post", SocialAccountIDs: []string{"account-1"},
	})
	require.NoError(t, err)
	post, err := h.loadPublicationForEdit(ctx, draft.ID, "user-1")
	require.NoError(t, err)
	tomorrow := time.Now().UTC().AddDate(0, 0, 1)
	item, err := h.previewBatchScheduleItem(ctx, post, "user-1", &batchScheduleSelection{
		dates: []time.Time{tomorrow}, start: tomorrow.Format(time.DateOnly), end: tomorrow.Format(time.DateOnly), location: time.UTC,
	})
	require.NoError(t, err)
	require.NotEmpty(t, item.Error)
}

func TestBatchScheduleKeepsSeriesApartAndCommitsOnlyCurrentItems(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)
	h := srv.handler.publicationHandler()
	h.auth = testAuthenticator{}
	server := echo.New()
	api := humaecho.NewV4WithGroup(server, server.Group("/api/v1"), huma.DefaultConfig("Test", "1"))
	h.RegisterRoutes(api)
	ctx := t.Context()
	now := time.Now().UTC()
	at := time.Date(now.Year(), now.Month()+1, 2, 10, 0, 0, 0, time.UTC)
	metadata := map[string]interface{}{"series": map[string]interface{}{"build_id": "shared-source"}}
	first, err := h.publicationApplication().Create(ctx, "user-1", CreatePublicationBody{WorkspaceID: "ws-1", SourceText: "Already planned", SocialAccountIDs: []string{"account-1"}, ScheduledAt: &at, Metadata: metadata})
	require.NoError(t, err)
	second, err := h.publicationApplication().Create(ctx, "user-1", CreatePublicationBody{WorkspaceID: "ws-1", SourceText: "The lesson", SocialAccountIDs: []string{"account-1"}, Metadata: metadata})
	require.NoError(t, err)
	third, err := h.publicationApplication().Create(ctx, "user-1", CreatePublicationBody{WorkspaceID: "ws-1", SourceText: "Another angle", SocialAccountIDs: []string{"account-1"}, Metadata: metadata})
	require.NoError(t, err)
	response := publicationApplicationRequest(ctx, t, server, http.MethodPost, "/api/v1/publications/batch-schedule/preview", map[string]any{"workspace_id": "ws-1", "publication_ids": []string{second.ID, third.ID}, "start_date": at.Format(time.DateOnly), "end_date": at.AddDate(0, 0, 2).Format(time.DateOnly), "hour": 14, "minute": 0, "interval_days": 1, "use_slots": false})
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	var preview struct {
		Items []BatchScheduleItem `json:"items"`
	}
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &preview))
	require.Len(t, preview.Items, 2)
	require.Equal(t, at.AddDate(0, 0, 1).Add(4*time.Hour).Format(time.RFC3339), preview.Items[0].ScheduledAt)
	require.Equal(t, at.AddDate(0, 0, 2).Add(4*time.Hour).Format(time.RFC3339), preview.Items[1].ScheduledAt)
	changed := "Edited elsewhere"
	require.NoError(t, h.publicationApplication().Update(ctx, "user-1", third.ID, PublicationUpdateBody{ExpectedRevision: third.Revision, SourceText: &changed}))
	confirm := map[string]any{"workspace_id": "ws-1", "batch_id": "partial-series", "items": preview.Items}
	for range 2 {
		response = publicationApplicationRequest(ctx, t, server, http.MethodPost, "/api/v1/publications/batch-schedule/confirm", confirm)
		require.Equal(t, http.StatusOK, response.Code, response.Body.String())
		var outcomes []BatchScheduleOutcome
		require.NoError(t, json.Unmarshal(response.Body.Bytes(), &outcomes))
		require.Len(t, outcomes, 2)
		require.Equal(t, "scheduled", outcomes[0].State)
		require.Equal(t, "failed", outcomes[1].State)
	}
	count, err := srv.db.NewSelect().Model((*models.Job)(nil)).Where("scope_id = ?", second.ID).Count(ctx)
	require.NoError(t, err)
	require.EqualValues(t, 1, count)
	unchanged, err := h.publicationApplication().Get(ctx, "user-1", first.ID)
	require.NoError(t, err)
	require.Equal(t, at.Format(time.RFC3339), unchanged.ScheduledAt)
	require.Equal(t, "draft", unchanged.Status)
}
