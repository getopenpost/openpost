package analytics

import (
	"fmt"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/stretchr/testify/require"
)

const countedViewsAndLikes = `{"views":{"unit":"count","aggregation":"lifetime_total","source":"provider"},"likes":{"unit":"count","aggregation":"lifetime_total","source":"provider"}}`

func TestExternalTrendsKeepGainsOnFirstDayOfTracking(t *testing.T) {
	t.Parallel()
	db := newAnalyticsTestDB(t)
	now := time.Date(2026, 9, 30, 18, 0, 0, 0, time.UTC)
	seedExternalAccounts(t, db, "test-a")
	post := externalPost{"old", "test-a", "test-a", now.AddDate(0, 0, -4), 125, 15}
	seedExternalPost(t, db, post, now)
	seedExternalReading(t, db, post, now.Add(-36*time.Hour), 100, 10)
	seedExternalReading(t, db, post, now.Add(-30*time.Hour), 120, 12)
	seedExternalReading(t, db, post, now.Add(-24*time.Hour), 117, 13)
	seedExternalReading(t, db, post, now.Add(-6*time.Hour), 123, 14)
	seedExternalReading(t, db, post, now.Add(-time.Hour), 125, 15)
	s := externalService(db, now)
	week, err := s.OverviewWithOptions(t.Context(), "workspace-1", 7, OverviewOptions{})
	require.NoError(t, err)
	require.Len(t, week.Trends.Views, 2)
	require.Equal(t, "2026-09-29", week.Trends.Views[0].Date)
	require.EqualValues(t, 17, week.Trends.Views[0].Value)
	require.EqualValues(t, 8, week.Trends.Views[1].Value)
	require.EqualValues(t, 25, week.PeriodTotals.Visibility.Value)
	require.EqualValues(t, 5, week.PeriodTotals.Engagement.Value)

	today, err := s.OverviewWithOptions(t.Context(), "workspace-1", 0, OverviewOptions{From: "2026-09-30", To: "2026-09-30"})
	require.NoError(t, err)
	require.EqualValues(t, 8, today.PeriodTotals.Visibility.Value, "use the prior day’s closing reading when available")
}

// The page draws accounts per day. Naming every post in every day made its
// response megabytes long, so the posts behind a day are a read of their own.
func TestTrendsAddUpAccountsAndTopPostsNamesWhatMovedThem(t *testing.T) {
	t.Parallel()
	db := newAnalyticsTestDB(t)
	now := time.Date(2026, 9, 30, 12, 0, 0, 0, time.UTC)
	for _, id := range []string{"a", "b"} {
		_, err := db.NewInsert().Model(&models.SocialAccount{
			ID: id, WorkspaceID: "workspace-1", Platform: "test-" + id, AccountID: "remote-" + id,
			AccountUsername: "name-" + id, AccessTokenEnc: []byte("token"), IsActive: true,
		}).Exec(t.Context())
		require.NoError(t, err)
	}
	for _, id := range []string{"launch", "tip", "note", "quiet"} {
		_, err := db.NewInsert().Model(&models.Publication{
			ID: id, WorkspaceID: "workspace-1", CreatedByID: "user-1", Status: models.PublicationStatusPublished,
			Title: "The " + id, ActualRunAt: time.Date(2026, 9, 25, 8, 0, 0, 0, time.UTC),
		}).Exec(t.Context())
		require.NoError(t, err)
	}
	// Running totals of views per output on the 26th, 27th and 29th. Nobody read the 28th.
	for _, output := range []struct {
		post, account string
		views         [3]int
	}{
		{"launch", "a", [3]int{40, 41, 43}},
		{"launch", "b", [3]int{15, 15, 15}},
		{"tip", "a", [3]int{5, 25, 26}},
		{"note", "b", [3]int{30, 36, 34}},
		{"quiet", "b", [3]int{0, 0, 0}},
	} {
		id := output.post + "-" + output.account
		_, err := db.NewInsert().Model(&models.Rendition{
			ID: id, PublicationID: output.post, SocialAccountID: output.account, Platform: "test-" + output.account,
			Status: models.RenditionStatusPublished,
		}).Exec(t.Context())
		require.NoError(t, err)
		for index, day := range []int{26, 27, 29} {
			_, err := db.NewInsert().Model(&models.AnalyticsRenditionSnapshot{
				ID: fmt.Sprintf("%s-%d", id, day), WorkspaceID: "workspace-1", PublicationID: output.post, RenditionID: id,
				SocialAccountID: output.account, Platform: "test-" + output.account,
				MetricsJSON:        fmt.Sprintf(`{"views":%d,"likes":%d}`, output.views[index], index),
				MetricMetadataJSON: countedViewsAndLikes, CapturedAt: time.Date(2026, 9, day, 10, 0, 0, 0, time.UTC),
			}).Exec(t.Context())
			require.NoError(t, err)
		}
	}
	service := NewService(db, nil)
	service.now = func() time.Time { return now }
	for _, name := range []string{"test-a", "test-b"} {
		platformtest.Add(&service.Adapters, name, &fakeAnalyticsAdapter{support: platform.AnalyticsSupport{Account: true, Content: true}})
	}

	overview, err := service.OverviewWithOptions(t.Context(), "workspace-1", 7, OverviewOptions{})
	require.NoError(t, err)
	account := func(id string, value int64) DailyBreakdownItem {
		return DailyBreakdownItem{AccountID: id, Key: id, Label: "name-" + id, Platform: "test-" + id, Value: value}
	}
	require.Equal(t, []DailyBreakdownPoint{
		{Date: "2026-09-26", Value: 90, Items: []DailyBreakdownItem{account("a", 45), account("b", 45)}},
		{Date: "2026-09-27", Value: 27, Items: []DailyBreakdownItem{account("a", 21), account("b", 6)}},
		{Date: "2026-09-29", Value: 1, Items: []DailyBreakdownItem{account("a", 3), account("b", -2)}},
	}, overview.Trends.Views)
	require.Len(t, overview.Posts, 4, "each post of the range once")

	top := func(options TopPostsOptions) TopPosts {
		t.Helper()
		options.Days = 7
		result, err := service.TopPosts(t.Context(), "workspace-1", options)
		require.NoError(t, err)
		return result
	}
	bestDay := &TopPostsSpan{From: "2026-09-26", To: "2026-09-26", Gained: 90, Posts: []PostGain{
		{PublicationID: "launch", Platforms: []string{"test-a", "test-b"}, Value: 55},
		{PublicationID: "note", Platforms: []string{"test-b"}, Value: 30},
	}}
	daily := top(TopPostsOptions{Measure: TopPostsByVisibility, Step: 1})
	require.Equal(t, bestDay, daily.BestDay)
	require.Equal(t, []TopPostsSpan{
		*bestDay,
		{From: "2026-09-27", To: "2026-09-27", Gained: 27, Posts: []PostGain{
			{PublicationID: "tip", Platforms: []string{"test-a"}, Value: 20},
			{PublicationID: "note", Platforms: []string{"test-b"}, Value: 6},
		}},
		{From: "2026-09-29", To: "2026-09-29", Gained: 3, Posts: []PostGain{
			{PublicationID: "launch", Platforms: []string{"test-a", "test-b"}, Value: 2},
			{PublicationID: "tip", Platforms: []string{"test-a"}, Value: 1},
		}},
	}, daily.Spans)
	titles := make([]string, 0, len(daily.Posts))
	for _, post := range daily.Posts {
		titles = append(titles, post.Title)
	}
	require.ElementsMatch(t, []string{"The launch", "The tip", "The note"}, titles)

	runs := top(TopPostsOptions{Measure: TopPostsByVisibility, Step: 3})
	require.Equal(t, bestDay, runs.BestDay)
	require.Equal(t, TopPostsSpan{From: "2026-09-26", To: "2026-09-28", Gained: 117, Posts: []PostGain{
		{PublicationID: "launch", Platforms: []string{"test-a", "test-b"}, Value: 56},
		{PublicationID: "note", Platforms: []string{"test-b"}, Value: 36},
	}}, runs.Spans[0], "a run ranks what its days add up to, not its days' winners")
	require.Equal(t, "2026-09-29", runs.Spans[1].To, "the last run ends with the last measured day")

	require.Equal(t, int64(45), top(TopPostsOptions{Measure: TopPostsByVisibility, Step: 1, AccountIDs: []string{"a"}}).BestDay.Gained)
	require.Equal(t, "2026-09-27", top(TopPostsOptions{Measure: TopPostsByEngagement, Step: 1}).BestDay.From)
	empty, err := service.TopPosts(t.Context(), "workspace-2", TopPostsOptions{Days: 7, Step: 1})
	require.NoError(t, err)
	require.Equal(t, TopPosts{Spans: []TopPostsSpan{}, Posts: []TimelinePost{}}, empty)
}
