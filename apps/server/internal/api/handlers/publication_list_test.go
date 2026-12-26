package handlers

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/entitlements"
	publicationservice "github.com/openpost/backend/internal/services/publications"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func TestPublicationListCalendarOrderWithoutDateBounds(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	seedFKWorkspace(t, db, "studio", "", "author")
	day := time.Date(2026, time.December, 15, 0, 0, 0, 0, time.UTC)
	later := day.Add(time.Hour)
	for id, at := range map[string]time.Time{"first": day, "second": day, "later": later, "undated": {}} {
		_, err := db.NewInsert().Model(&models.Publication{
			ID: id, WorkspaceID: "studio", CreatedByID: "author", ContentProfile: models.ContentProfileShortText,
			Status: models.PublicationStatusScheduled, ScheduledAt: at, CreatedAt: day, UpdatedAt: day,
		}).Exec(t.Context())
		require.NoError(t, err)
	}
	handler := &PublicationHandler{db: db}
	input := &ListPublicationsInput{WorkspaceID: "studio", Status: models.PublicationStatusScheduled, CalendarOrder: true, Limit: 2}
	page, err := handler.listPublicationsPage(t.Context(), input, "")
	require.NoError(t, err)
	require.Equal(t, 3, page.TotalCount)
	require.True(t, page.HasMore)
	require.Empty(t, page.NextCursor)
	require.Len(t, page.Body, 2)
	require.Equal(t, "first", page.Body[0].ID)
	require.Equal(t, "second", page.Body[1].ID)

	input.Offset = page.NextOffset
	page, err = handler.listPublicationsPage(t.Context(), input, "")
	require.NoError(t, err)
	require.False(t, page.HasMore)
	require.Len(t, page.Body, 1)
	require.Equal(t, "later", page.Body[0].ID)

	input.Offset = 0
	input.Cursor = encodeTimestampIDCursor(day, "second")
	_, err = handler.listPublicationsPage(t.Context(), input, "")
	require.ErrorContains(t, err, "offset pagination")
}

func TestPublicationListSearchIsWorkspaceScopedAndCursorPaged(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	createdAt := time.Date(2026, time.August, 9, 12, 0, 0, 0, time.UTC)
	seedFKWorkspace(t, db, "workspace-1", "", "user-1")
	seedFKWorkspace(t, db, "workspace-2", "", "user-1")
	publications := make([]models.Publication, 0, 221)
	for index := range 220 {
		id := fmt.Sprintf("matching-%03d", index)
		publications = append(publications, models.Publication{
			ID: id, WorkspaceID: "workspace-1", CreatedByID: "user-1", Title: "Launch note " + id,
			ContentProfile: models.ContentProfileShortText, SourceText: "Release", SourceContent: "Release",
			Status: models.PublicationStatusDraft, CreatedAt: createdAt, UpdatedAt: createdAt,
		})
	}
	publications = append(publications, models.Publication{
		ID: "other-workspace", WorkspaceID: "workspace-2", CreatedByID: "user-1", Title: "Launch note hidden",
		ContentProfile: models.ContentProfileShortText, SourceText: "Release", SourceContent: "Release",
		Status: models.PublicationStatusDraft, CreatedAt: createdAt, UpdatedAt: createdAt,
	})
	_, err := db.NewInsert().Model(&publications).Exec(context.Background())
	require.NoError(t, err)
	handler := &PublicationHandler{db: db}

	seen := map[string]struct{}{}
	cursor := ""
	for {
		page, err := handler.listPublicationsPage(context.Background(), &ListPublicationsInput{
			WorkspaceID: "workspace-1", Search: "launch NOTE", Limit: 43, Cursor: cursor,
		}, "")
		require.NoError(t, err)
		for _, publication := range page.Body {
			require.NotContains(t, seen, publication.ID)
			seen[publication.ID] = struct{}{}
		}
		cursor = page.NextCursor
		if cursor == "" {
			break
		}
	}
	require.Len(t, seen, 220)
	require.NotContains(t, seen, "other-workspace")
}

func TestCalendarKeepsFailedPostsOnTheirPlannedDay(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	seedFKWorkspace(t, db, "studio", "", "author")
	day := time.Date(2026, 12, 22, 0, 0, 0, 0, time.UTC)
	_, err := db.NewInsert().Model(&models.Publication{ID: "failed", WorkspaceID: "studio", CreatedByID: "author", ContentProfile: models.ContentProfileShortText, Status: models.PublicationStatusFailed, ScheduledAt: day.Add(9 * time.Hour), ActualRunAt: day.AddDate(0, 0, 1), CreatedAt: day, UpdatedAt: day}).Exec(t.Context())
	require.NoError(t, err)
	h := &PublicationHandler{db: db}
	posts, err := h.listPublicationsPage(t.Context(), &ListPublicationsInput{WorkspaceID: "studio", CalendarFrom: day.Format(time.RFC3339), CalendarBefore: day.AddDate(0, 0, 1).Format(time.RFC3339)}, "")
	require.NoError(t, err)
	require.Len(t, posts.Body, 1)
	require.Equal(t, "failed", posts.Body[0].ID)
}

func TestCalendarIncludesOnlyDatedDraftsWithinRangeAndReviewScope(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	seedFKWorkspace(t, db, "studio", "", "author")
	day := time.Date(2026, 12, 15, 0, 0, 0, 0, time.UTC)
	for id, at := range map[string]time.Time{"planned": day, "tomorrow": day.AddDate(0, 0, 1), "undated": {}} {
		_, err := db.NewInsert().Model(&models.Publication{ID: id, WorkspaceID: "studio", CreatedByID: "author", ContentProfile: models.ContentProfileShortText, Status: models.PublicationStatusDraft, ScheduledAt: at, CreatedAt: day, UpdatedAt: day}).Exec(t.Context())
		require.NoError(t, err)
	}
	h := &PublicationHandler{db: db}
	input := &ListPublicationsInput{WorkspaceID: "studio", CalendarFrom: day.Format(time.RFC3339), CalendarBefore: day.AddDate(0, 0, 1).Format(time.RFC3339)}
	posts, err := h.listPublicationsPage(t.Context(), input, "")
	require.NoError(t, err)
	require.Len(t, posts.Body, 1)
	require.Equal(t, "planned", posts.Body[0].ID)
	require.Equal(t, models.PublicationStatusDraft, posts.Body[0].Status)
	review, err := h.listPublicationsPage(t.Context(), input, "reviewer")
	require.NoError(t, err)
	require.Empty(t, review.Body)
	input.ActivityBucket = "scheduled"
	queue, err := h.listPublicationsPage(t.Context(), input, "")
	require.NoError(t, err)
	require.Empty(t, queue.Body)
}

func TestPublicationListDraftBucketMatchesDraftAndUndatedReady(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	seedFKWorkspace(t, db, "studio", "", "author")
	day := time.Date(2026, time.December, 15, 12, 0, 0, 0, time.UTC)
	rows := []models.Publication{
		{ID: "draft-undated", WorkspaceID: "studio", CreatedByID: "author", ContentProfile: models.ContentProfileShortText, Status: models.PublicationStatusDraft, CreatedAt: day.Add(5 * time.Minute), UpdatedAt: day},
		{ID: "draft-dated", WorkspaceID: "studio", CreatedByID: "author", ContentProfile: models.ContentProfileShortText, Status: models.PublicationStatusDraft, ScheduledAt: day.Add(time.Hour), CreatedAt: day.Add(4 * time.Minute), UpdatedAt: day},
		{ID: "ready-undated", WorkspaceID: "studio", CreatedByID: "author", ContentProfile: models.ContentProfileShortText, Status: models.PublicationStatusReady, CreatedAt: day.Add(3 * time.Minute), UpdatedAt: day},
		{ID: "ready-dated", WorkspaceID: "studio", CreatedByID: "author", ContentProfile: models.ContentProfileShortText, Status: models.PublicationStatusReady, ScheduledAt: day.Add(time.Hour), CreatedAt: day.Add(2 * time.Minute), UpdatedAt: day},
		{ID: "scheduled", WorkspaceID: "studio", CreatedByID: "author", ContentProfile: models.ContentProfileShortText, Status: models.PublicationStatusScheduled, ScheduledAt: day.Add(time.Hour), CreatedAt: day.Add(time.Minute), UpdatedAt: day},
		{ID: "published", WorkspaceID: "studio", CreatedByID: "author", ContentProfile: models.ContentProfileShortText, Status: models.PublicationStatusPublished, ActualRunAt: day, CreatedAt: day, UpdatedAt: day},
		{ID: "failed", WorkspaceID: "studio", CreatedByID: "author", ContentProfile: models.ContentProfileShortText, Status: models.PublicationStatusFailed, ScheduledAt: day, CreatedAt: day.Add(-time.Minute), UpdatedAt: day},
	}
	_, err := db.NewInsert().Model(&rows).Exec(t.Context())
	require.NoError(t, err)

	h := &PublicationHandler{db: db}
	page, err := h.listPublicationsPage(t.Context(), &ListPublicationsInput{WorkspaceID: "studio", ActivityBucket: "draft"}, "")
	require.NoError(t, err)
	require.Equal(t, 3, page.TotalCount)
	require.Equal(t, []string{"draft-undated", "draft-dated", "ready-undated"}, postIDs(page.Body))
}

func TestPublicationListFindsPostsByAccountAndVersion(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	seedFKWorkspace(t, db, "studio", "", "author")
	seedFKWorkspace(t, db, "elsewhere", "", "author")
	for _, account := range []string{"reels", "page"} {
		_, err := db.NewInsert().Model(&models.SocialAccount{ID: account, WorkspaceID: "studio", Platform: "instagram", Slug: account, AccountID: account, AccessTokenEnc: []byte("x")}).Exec(t.Context())
		require.NoError(t, err)
	}
	day := time.Date(2026, time.December, 15, 12, 0, 0, 0, time.UTC)
	for id, account := range map[string]string{"on-reels": "reels", "on-page": "page"} {
		_, err := db.NewInsert().Model(&models.Publication{ID: id, WorkspaceID: "studio", CreatedByID: "author", ContentProfile: models.ContentProfileShortText, Status: models.PublicationStatusPublished, CreatedAt: day, UpdatedAt: day}).Exec(t.Context())
		require.NoError(t, err)
		_, err = db.NewInsert().Model(&models.Rendition{ID: "version-" + id, PublicationID: id, SocialAccountID: account, Platform: "instagram", Status: "published", CreatedAt: day, UpdatedAt: day}).Exec(t.Context())
		require.NoError(t, err)
	}
	h := &PublicationHandler{db: db}

	for name, test := range map[string]struct {
		input ListPublicationsInput
		want  []string
	}{
		"account":                      {ListPublicationsInput{WorkspaceID: "studio", ActivityBucket: "published", AccountID: "reels"}, []string{"on-reels"}},
		"version":                      {ListPublicationsInput{WorkspaceID: "studio", RenditionID: "version-on-page"}, []string{"on-page"}},
		"version that is gone":         {ListPublicationsInput{WorkspaceID: "studio", RenditionID: "deleted"}, []string{}},
		"version of another workspace": {ListPublicationsInput{WorkspaceID: "elsewhere", RenditionID: "version-on-page"}, []string{}},
	} {
		page, err := h.listPublicationsPage(t.Context(), &test.input, "")
		require.NoError(t, err, name)
		require.Equal(t, test.want, postIDs(page.Body), name)
	}
}

func TestPublicationActivityBucketCountsMatchBucketsAndReviewScope(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	seedFKWorkspace(t, db, "studio", "", "author", "user-1")
	_, err := db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "studio", UserID: "user-1", Role: models.WorkspaceRoleAdmin}).Exec(t.Context())
	require.NoError(t, err)
	seedFKWorkspace(t, db, "other", "", "author")
	day := time.Date(2026, time.December, 15, 12, 0, 0, 0, time.UTC)
	dismissed := day.Add(10 * time.Minute)
	rows := []models.Publication{
		{ID: "draft-undated", WorkspaceID: "studio", CreatedByID: "author", ContentProfile: models.ContentProfileShortText, Status: models.PublicationStatusDraft, CreatedAt: day, UpdatedAt: day},
		{ID: "draft-dated", WorkspaceID: "studio", CreatedByID: "author", ContentProfile: models.ContentProfileShortText, Status: models.PublicationStatusDraft, ScheduledAt: day.Add(time.Hour), CreatedAt: day, UpdatedAt: day},
		{ID: "ready-undated", WorkspaceID: "studio", CreatedByID: "author", ContentProfile: models.ContentProfileShortText, Status: models.PublicationStatusReady, CreatedAt: day, UpdatedAt: day},
		{ID: "ready-dated", WorkspaceID: "studio", CreatedByID: "author", ContentProfile: models.ContentProfileShortText, Status: models.PublicationStatusReady, ScheduledAt: day.Add(time.Hour), CreatedAt: day, UpdatedAt: day},
		{ID: "scheduled", WorkspaceID: "studio", CreatedByID: "author", ContentProfile: models.ContentProfileShortText, Status: models.PublicationStatusScheduled, ScheduledAt: day.Add(time.Hour), CreatedAt: day, UpdatedAt: day},
		{ID: "publishing", WorkspaceID: "studio", CreatedByID: "author", ContentProfile: models.ContentProfileShortText, Status: models.PublicationStatusPublishing, CreatedAt: day, UpdatedAt: day},
		{ID: "published", WorkspaceID: "studio", CreatedByID: "author", ContentProfile: models.ContentProfileShortText, Status: models.PublicationStatusPublished, ActualRunAt: day, CreatedAt: day, UpdatedAt: day},
		{ID: "failed-active", WorkspaceID: "studio", CreatedByID: "author", ContentProfile: models.ContentProfileShortText, Status: models.PublicationStatusFailed, ScheduledAt: day, CreatedAt: day, UpdatedAt: day},
		{ID: "failed-dismissed", WorkspaceID: "studio", CreatedByID: "author", ContentProfile: models.ContentProfileShortText, Status: models.PublicationStatusFailed, FailureDismissedAt: dismissed, ScheduledAt: day, CreatedAt: day, UpdatedAt: day},
		{ID: "other-ws", WorkspaceID: "other", CreatedByID: "author", ContentProfile: models.ContentProfileShortText, Status: models.PublicationStatusScheduled, ScheduledAt: day, CreatedAt: day, UpdatedAt: day},
	}
	_, err = db.NewInsert().Model(&rows).Exec(t.Context())
	require.NoError(t, err)

	h := &PublicationHandler{db: db}
	counts, err := h.countActivityBuckets(t.Context(), "studio", "")
	require.NoError(t, err)
	require.Equal(t, publicationservice.ListCounts{
		Scheduled: 3,
		Published: 1,
		Failed:    1,
		Draft:     3,
	}, counts)

	for bucket, want := range map[string]int{
		"scheduled": counts.Scheduled,
		"published": counts.Published,
		"failed":    counts.Failed,
		"draft":     counts.Draft,
	} {
		page, err := h.listPublicationsPage(t.Context(), &ListPublicationsInput{WorkspaceID: "studio", ActivityBucket: bucket}, "")
		require.NoError(t, err)
		require.Equal(t, want, page.TotalCount, "bucket %s count should match list query", bucket)
	}

	// Posts reads every tab count from the headers of its first page.
	server := echo.New()
	NewPublicationHandler(db, testAuthenticator{}, entitlements.NewSelfHostedService()).
		RegisterRoutes(humaecho.NewV4WithGroup(server, server.Group("/api/v1"), huma.DefaultConfig("Test", "1")))
	list := func(query string) http.Header {
		request := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/v1/publications?workspace_id=studio"+query, nil)
		request.Header.Set("Authorization", "Bearer web-token")
		response := httptest.NewRecorder()
		server.ServeHTTP(response, request)
		require.Equal(t, http.StatusOK, response.Code, response.Body.String())
		return response.Header()
	}
	first := list("&activity_bucket=failed")
	require.Equal(t, []string{"3"}, first.Values("X-Activity-Count-Scheduled"))
	require.Equal(t, []string{"1"}, first.Values("X-Activity-Count-Published"))
	require.Equal(t, []string{"1"}, first.Values("X-Activity-Count-Failed"))
	require.Equal(t, []string{"3"}, first.Values("X-Activity-Count-Draft"))
	require.Empty(t, list("").Values("X-Activity-Count-Scheduled"), "a read outside Posts carries no tab counts")

	reviewerID := "reviewer-without-assignments"
	reviewerCounts, err := h.countActivityBuckets(t.Context(), "studio", reviewerID)
	require.NoError(t, err)
	require.Zero(t, reviewerCounts.Draft)
	require.Zero(t, reviewerCounts.Failed)
	for bucket, want := range map[string]int{
		"scheduled": reviewerCounts.Scheduled,
		"published": reviewerCounts.Published,
		"failed":    reviewerCounts.Failed,
		"draft":     reviewerCounts.Draft,
	} {
		page, err := h.listPublicationsPage(t.Context(), &ListPublicationsInput{WorkspaceID: "studio", ActivityBucket: bucket}, reviewerID)
		require.NoError(t, err)
		require.Equal(t, want, page.TotalCount, "reviewer bucket %s count should match list query", bucket)
	}
}
