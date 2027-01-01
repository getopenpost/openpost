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

func TestOverviewExplainsAPeriodWithItsPostsUsualResultAndPreviousPeriod(t *testing.T) {
	t.Parallel()
	db := newAnalyticsTestDB(t)
	account := seedAnalyticsAccount(t, db, "")
	now := time.Date(2026, 9, 30, 12, 0, 0, 0, time.UTC)
	metadata := `{"views":{"unit":"count","aggregation":"lifetime_total","source":"provider"}}`
	insert := func(row any) {
		t.Helper()
		_, err := db.NewInsert().Model(row).Exec(t.Context())
		require.NoError(t, err)
	}
	snapshots := 0
	measure := func(id string, daysAgo int, views int64) {
		t.Helper()
		snapshots++
		insert(&models.AnalyticsRenditionSnapshot{
			ID: fmt.Sprintf("snapshot-%d", snapshots), WorkspaceID: account.WorkspaceID, PublicationID: id, RenditionID: id,
			SocialAccountID: account.ID, Platform: account.Platform, MetricsJSON: fmt.Sprintf(`{"views":%d}`, views),
			MetricMetadataJSON: metadata, CapturedAt: now.AddDate(0, 0, -daysAgo),
		})
	}
	post := func(id string, daysAgo int, views int64) {
		t.Helper()
		seedAnalyticsPublication(t, db, account.WorkspaceID, id, now.AddDate(0, 0, -daysAgo).Add(time.Hour))
		insert(&models.Rendition{ID: id, PublicationID: id, SocialAccountID: account.ID, Platform: account.Platform, Status: models.RenditionStatusPublished})
		insert(&models.AnalyticsSyncState{
			ID: stateID(subjectRendition, id), WorkspaceID: account.WorkspaceID, SubjectType: subjectRendition, SubjectID: id,
			SocialAccountID: account.ID, Platform: account.Platform, Status: string(platform.AnalyticsStatusOK),
			MetricsJSON: fmt.Sprintf(`{"views":%d}`, views), MetricMetadataJSON: metadata, LastSuccessAt: now,
		})
	}
	post("a", 20, 10)
	post("b", 18, 30)
	post("c", 12, 50)
	post("d", 6, 70)
	post("e", 5, 90)
	post("winner", 3, 900)
	insert(&models.PublicationSegment{ID: "segment", PublicationID: "winner"})
	insert(&models.MediaAttachment{ID: "clip", WorkspaceID: account.WorkspaceID, FilePath: "clip.mp4", MimeType: "video/mp4"})
	insert(&models.PublicationSegmentMedia{SegmentID: "segment", MediaID: "clip"})

	measure("a", 19, 4)
	measure("a", 10, 10) // +6 in the previous week
	measure("b", 9, 30)
	measure("b", 2, 41)       // +11 this week, from a post published before it
	measure("winner", 2, 600) // +600
	measure("winner", 1, 900) // +300

	service := NewService(db, nil)
	service.now = func() time.Time { return now }
	platformtest.Add(&service.Adapters, "test", &fakeAnalyticsAdapter{support: platform.AnalyticsSupport{Account: true, Content: true}})
	// One row per page: the timeline and usual result must not depend on it.
	options := OverviewOptions{Sort: "visibility", Limit: 1}
	week, err := service.OverviewWithOptions(t.Context(), account.WorkspaceID, 7, options)
	require.NoError(t, err)

	require.EqualValues(t, 911, week.PeriodTotals.Visibility.Value)
	require.NotNil(t, week.PeriodTotals.Visibility.Previous)
	require.EqualValues(t, 6, *week.PeriodTotals.Visibility.Previous)
	require.Nil(t, week.PeriodTotals.Engagement.Previous, "nothing measured is unknown, not zero")

	require.Len(t, week.Content, 1)
	ids := make([]string, 0, len(week.Posts))
	for _, item := range week.Posts {
		ids = append(ids, item.PublicationID)
	}
	require.Equal(t, []string{"d", "e", "winner"}, ids, "every post published in the week")
	winner := week.Posts[2]
	require.Equal(t, "clip", winner.MediaID)
	require.Equal(t, "video", winner.MediaType)
	require.Equal(t, []string{"test"}, winner.Platforms)
	top, err := service.TopPosts(t.Context(), account.WorkspaceID, TopPostsOptions{Days: 7, Measure: TopPostsByVisibility, Step: 7})
	require.NoError(t, err)
	require.Len(t, top.Spans, 1)
	require.Equal(t, []PostGain{
		{PublicationID: "winner", Platforms: []string{"test"}, Value: 900},
		{PublicationID: "b", Platforms: []string{"test"}, Value: 11},
	}, top.Spans[0].Posts, "an older post that still grew is named too")
	require.Len(t, top.Posts, 2)

	require.Equal(t, "winner", week.Highlights[0].PublicationID)
	require.Equal(t, &UsualResult{Value: 50, Posts: 5}, week.Highlights[0].Usual, "median of 10, 30, 50, 70 and 90")

	results, err := service.PostResults(t.Context(), account.WorkspaceID, "winner")
	require.NoError(t, err)
	require.Len(t, results, 1)
	require.EqualValues(t, 900, results[0].Visibility.Value)
	require.Equal(t, week.Highlights[0].Usual, results[0].Usual, "the post's own page and Analytics must agree")
	elsewhere, err := service.PostResults(t.Context(), "another-workspace", "winner")
	require.NoError(t, err)
	require.Empty(t, elsewhere)

	// Measurements start 19 days ago, so a 30 day range has nothing to compare with.
	month, err := service.OverviewWithOptions(t.Context(), account.WorkspaceID, 30, options)
	require.NoError(t, err)
	require.Nil(t, month.PeriodTotals.Visibility.Previous)
}

func TestUsualResultNeedsEnoughComparablePosts(t *testing.T) {
	t.Parallel()
	viewed := func(id string, value int64, metric, basis string) ContentOverview {
		return ContentOverview{RenditionID: id, AccountID: "account", Visibility: &ContentVisibility{Value: value, Metric: metric, Basis: basis}}
	}
	best := viewed("best", 100, "views", "content_views")
	population := append(make([]ContentOverview, 0, 7), best)
	for index := range 4 {
		population = append(population, viewed(fmt.Sprint(index), 10, "views", "content_views"))
	}
	population = append(population, viewed("other", 10, "impressions", "post_displays"))
	require.Nil(t, usualResult(best, population, "visibility"), "four like for like posts are too few")
	population = append(population, viewed("fifth", 10, "views", "content_views"))
	require.Equal(t, &UsualResult{Value: 10, Posts: 5}, usualResult(best, population, "visibility"))
}
