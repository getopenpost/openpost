package analytics

import (
	"context"
	"net/http"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/openpost/backend/internal/weblink"
	"github.com/stretchr/testify/require"
)

func TestRemoteAvailabilityPreservesPublishedHistory(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := newAnalyticsTestDB(t)
	account := seedAnalyticsAccount(t, db, "")
	now := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	post := seedAnalyticsPublication(t, db, account.WorkspaceID, "published", now)
	r := models.Rendition{
		ID: "output", PublicationID: post.ID, SocialAccountID: account.ID, Platform: account.Platform,
		Status: models.RenditionStatusPublished, ExternalID: "123", ExternalURL: "https://social.example/post/123",
	}
	_, err := db.NewInsert().Model(&r).Exec(ctx)
	require.NoError(t, err)
	service := NewService(db, staticTokenSource{})
	service.now = func() time.Time { return now }
	service.SetFeatureGate(alwaysEnabledGate{})
	adapter := &fakeAnalyticsAdapter{support: platform.AnalyticsSupport{Content: true}, content: platform.AnalyticsValues{"likes": 4}}
	platformtest.Add(&service.Adapters, account.Platform, adapter)

	check := func(failure error, expectedURL weblink.Link) {
		t.Helper()
		now = now.Add(time.Minute)
		adapter.contentErr = failure
		calls := adapter.contentCalls
		require.NoError(t, service.syncRendition(ctx, r.ID))
		overview, err := service.OverviewWithOptions(ctx, account.WorkspaceID, 30, OverviewOptions{})
		require.NoError(t, err)
		require.Equal(t, calls+1, adapter.contentCalls)
		require.Equal(t, 1, overview.Summary.Published)
		require.Len(t, overview.Content, 1)
		require.Equal(t, expectedURL, overview.Content[0].ExternalURL)
		require.Equal(t, int64(4), overview.Content[0].Metrics["likes"])
		var stored models.Rendition
		require.NoError(t, db.NewSelect().Model(&stored).Where("id = ?", r.ID).Scan(ctx))
		require.Equal(t, models.RenditionStatusPublished, stored.Status)
		require.Equal(t, expectedURL != "", stored.RemoteUnavailableAt.IsZero())
		require.Equal(t, stored.RemoteUnavailableAt, overview.Content[0].RemoteUnavailableAt)
		require.EqualValues(t, r.ExternalURL, stored.ExternalURL)
		require.Equal(t, r.ExternalID, stored.ExternalID)
	}
	check(nil, r.ExternalURL)
	check(context.DeadlineExceeded, r.ExternalURL)
	check(&platform.HTTPError{StatusCode: http.StatusForbidden}, r.ExternalURL)
	check(&platform.HTTPError{StatusCode: http.StatusNotFound}, r.ExternalURL)
	check(platform.NewAnalyticsError(platform.AnalyticsStatusNotFound, "missing_external_id"), r.ExternalURL)
	check(platform.NewAnalyticsError(platform.AnalyticsStatusNotFound, "content_not_found"), r.ExternalURL)
	check(&platform.AnalyticsError{Status: platform.AnalyticsStatusNotFound, Code: "remote_post_unavailable", UnavailableExternalID: "different"}, r.ExternalURL)
	check(&platform.AnalyticsError{Status: platform.AnalyticsStatusNotFound, Code: "remote_post_unavailable", UnavailableExternalID: "123"}, "")
	check(&platform.HTTPError{StatusCode: http.StatusTooManyRequests}, "")
	check(nil, r.ExternalURL)
}
