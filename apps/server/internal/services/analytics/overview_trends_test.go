package analytics

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/require"
)

// Every day of a chart repeats a post's label, so it is the post's first line
// cut to a title, never its whole text.
func TestOverviewTrendsNamePostsByTheirFirstLine(t *testing.T) {
	t.Parallel()
	db := newAnalyticsTestDB(t)
	now := time.Date(2026, 9, 30, 12, 0, 0, 0, time.UTC)
	account := &models.SocialAccount{
		ID: "account", WorkspaceID: "workspace-1", Platform: "test", AccountID: "remote",
		AccountUsername: strings.Repeat("name_", 40), AccessTokenEnc: []byte("token"), IsActive: true,
	}
	_, err := db.NewInsert().Model(account).Exec(t.Context())
	require.NoError(t, err)

	labels := map[string]string{
		"long":  strings.Repeat("é", 159) + "…",
		"lines": "First line",
		"blank": account.AccountUsername,
	}
	for id, text := range map[string]string{
		"long":  strings.Repeat("é", 400),
		"lines": "\n  First line \nThe rest of the post.",
		"blank": "",
	} {
		_, err := db.NewInsert().Model(&models.Publication{
			ID: id, WorkspaceID: account.WorkspaceID, CreatedByID: "user-1",
			Status: models.PublicationStatusPublished, SourceText: text, ActualRunAt: now.Add(-24 * time.Hour),
		}).Exec(t.Context())
		require.NoError(t, err)
		_, err = db.NewInsert().Model(&models.Rendition{
			ID: id, PublicationID: id, SocialAccountID: account.ID, Platform: account.Platform,
			Status: models.RenditionStatusPublished,
		}).Exec(t.Context())
		require.NoError(t, err)
		_, err = db.NewInsert().Model(&models.AnalyticsRenditionSnapshot{
			ID: id, WorkspaceID: account.WorkspaceID, PublicationID: id, RenditionID: id,
			SocialAccountID: account.ID, Platform: account.Platform, MetricsJSON: `{"views":10,"likes":5}`,
			MetricMetadataJSON: `{"views":{"unit":"count","aggregation":"lifetime_total","source":"provider"},"likes":{"unit":"count","aggregation":"lifetime_total","source":"provider"}}`,
			CapturedAt:         now.Add(-2 * time.Hour),
		}).Exec(t.Context())
		require.NoError(t, err)
	}
	for day, followers := range []int{100, 110} {
		_, err := db.NewInsert().Model(&models.AnalyticsAccountSnapshot{
			ID: fmt.Sprintf("followers-%d", day), WorkspaceID: account.WorkspaceID, SocialAccountID: account.ID,
			Platform: account.Platform, MetricsJSON: fmt.Sprintf(`{"followers":%d}`, followers),
			CapturedAt: now.AddDate(0, 0, day-2),
		}).Exec(t.Context())
		require.NoError(t, err)
	}

	service := NewService(db, nil)
	service.now = func() time.Time { return now }
	service.SetProvider("test", &fakeAnalyticsAdapter{support: platform.AnalyticsSupport{Account: true, Content: true}})
	overview, err := service.OverviewWithOptions(t.Context(), account.WorkspaceID, 7, OverviewOptions{})
	require.NoError(t, err)

	for _, series := range [][]DailyBreakdownPoint{overview.Trends.Engagement, overview.Trends.Views} {
		require.Len(t, series, 1)
		require.Len(t, series[0].Items, len(labels))
		for _, item := range series[0].Items {
			require.Equal(t, labels[item.Key], item.Label, item.Key)
		}
	}
	require.Len(t, overview.Trends.Followers, 1)
	require.Equal(t, account.AccountUsername, overview.Trends.Followers[0].Items[0].Label, "an account keeps its whole name")
}
