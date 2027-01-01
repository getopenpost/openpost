package analytics

import (
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type externalPost struct {
	id, account, provider string
	published             time.Time
	views, likes          int
}

func seedExternalPost(t *testing.T, db *bun.DB, post externalPost, collected time.Time) {
	t.Helper()
	_, err := db.NewRaw(`INSERT INTO analytics_external_posts
		(id, workspace_id, social_account_id, platform, provider_post_id, title, excerpt, external_url, status, published_at, last_seen_at, last_success_at, next_sync_at, metrics_json, metric_metadata_json)
		VALUES (?0, 'workspace-1', ?1, ?2, 'remote-' || ?0, '', 'Words of ' || ?0, 'https://example.com/' || ?0, 'ok', ?3, ?4, ?4, ?5, ?6::jsonb, ?7::jsonb)`,
		post.id, post.account, post.provider, post.published, collected, collected.Add(time.Hour),
		fmt.Sprintf(`{"views":%d,"likes":%d}`, post.views, post.likes), countedViewsAndLikes).Exec(t.Context())
	require.NoError(t, err)
}

func seedExternalReading(t *testing.T, db *bun.DB, post externalPost, at time.Time, views, likes int) {
	t.Helper()
	_, err := db.NewRaw(`INSERT INTO analytics_external_snapshots
		(id, workspace_id, social_account_id, platform, external_post_id, metrics_json, metric_metadata_json, captured_at)
		VALUES (?, 'workspace-1', ?, ?, ?, ?::jsonb, ?::jsonb, ?)`,
		post.id+at.Format(time.RFC3339), post.account, post.provider, post.id,
		fmt.Sprintf(`{"views":%d,"likes":%d}`, views, likes), countedViewsAndLikes, at).Exec(t.Context())
	require.NoError(t, err)
}

func seedExternalAccounts(t *testing.T, db *bun.DB, platforms ...string) {
	t.Helper()
	for _, name := range platforms {
		_, err := db.NewInsert().Model(&models.SocialAccount{
			ID: name, WorkspaceID: "workspace-1", Platform: name, AccountID: "remote-" + name, Slug: name,
			AccountUsername: "name-" + name, AccessTokenEnc: []byte("token"), IsActive: true,
		}).Exec(t.Context())
		require.NoError(t, err)
	}
}

func externalService(db *bun.DB, now time.Time) *Service {
	service := NewService(db, nil)
	service.now = func() time.Time { return now }
	return service
}

func references(content []ContentOverview) []string {
	ids := make([]string, 0, len(content))
	for _, item := range content {
		ids = append(ids, item.Reference.ExternalPostID+item.Reference.RenditionID)
	}
	return ids
}

func TestOverviewReportsPostsPublishedOutsideOpenPost(t *testing.T) {
	t.Parallel()
	db := newAnalyticsTestDB(t)
	now := time.Date(2026, 9, 30, 12, 0, 0, 0, time.UTC)
	seedExternalAccounts(t, db, "test-a", "test-b", "youtube")
	seedAnalyticsPublication(t, db, "workspace-1", "launch", now.AddDate(0, 0, -2))
	_, err := db.NewInsert().Model(&models.Rendition{
		ID: "launch-a", PublicationID: "launch", SocialAccountID: "test-a", Platform: "test-a",
		Status: models.RenditionStatusPublished, ExternalID: "remote-own",
	}).Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.PublicationSegment{ID: "segment", PublicationID: "launch"}).Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.RenditionSegment{ID: "part", RenditionID: "launch-a", PublicationSegmentID: "segment", ExternalID: "remote-reply"}).Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.AnalyticsSyncState{
		ID: stateID(subjectRendition, "launch-a"), WorkspaceID: "workspace-1", SubjectType: subjectRendition, SubjectID: "launch-a",
		SocialAccountID: "test-a", Platform: "test-a", Status: "ok", LastSuccessAt: now.Add(-time.Hour),
		MetricsJSON: `{"views":50,"likes":5}`, MetricMetadataJSON: countedViewsAndLikes,
	}).Exec(t.Context())
	require.NoError(t, err)

	old := externalPost{"old", "test-a", "test-a", now.AddDate(-2, 0, 0), 9000, 900}
	recent := externalPost{"recent", "test-a", "test-a", now.AddDate(0, 0, -5), 1040, 13}
	fresh := externalPost{"fresh", "test-b", "test-b", now.AddDate(0, 0, -1), 30, 3}
	video := externalPost{"video", "youtube", "youtube", now.AddDate(0, 0, -3), 7777, 77}
	for _, post := range []externalPost{
		old, recent, fresh, video,
		{"own", "test-a", "test-a", now.AddDate(0, 0, -2), 50, 5},
		{"reply", "test-a", "test-a", now.AddDate(0, 0, -2), 50, 5},
	} {
		seedExternalPost(t, db, post, now)
	}
	// Tracking began on the 28th, long after "old" and days after "recent".
	seedExternalReading(t, db, old, now.AddDate(0, 0, -2), 8990, 900)
	seedExternalReading(t, db, old, now.Add(-time.Minute), 9000, 900)
	seedExternalReading(t, db, recent, now.AddDate(0, 0, -2), 1000, 10)
	seedExternalReading(t, db, recent, now.AddDate(0, 0, -1), 1040, 13)
	// Read on the day it went out, so everything it had was gained that day.
	seedExternalReading(t, db, fresh, now.AddDate(0, 0, -1).Add(time.Hour), 20, 2)
	seedExternalReading(t, db, fresh, now.Add(-time.Minute), 30, 3)
	seedExternalReading(t, db, video, now.AddDate(0, 0, -3).Add(time.Hour), 7000, 70)
	seedExternalReading(t, db, video, now.Add(-time.Minute), 7777, 77)
	service := externalService(db, now)

	week, err := service.OverviewWithOptions(t.Context(), "workspace-1", 7, OverviewOptions{Sort: "visibility"})
	require.NoError(t, err)
	require.Equal(t, []string{"recent", "launch-a", "fresh", "video"}, references(week.Content),
		"posts OpenPost delivered count once, and YouTube is listed without a rank")
	require.Equal(t, []string{"recent", "launch-a", "fresh"}, references(week.Highlights))
	require.Equal(t, 4, week.ContentTotal)
	require.Equal(t, 4, week.Summary.Published)
	require.EqualValues(t, 1040+50+30, week.Summary.Visibility.Value)
	require.EqualValues(t, 13+5+3, week.Summary.Engagement.Value)
	require.Equal(t, 1, week.PublicationTotal)
	require.Len(t, week.Publications, 1, "an external post is not a publication")

	first := week.Content[0]
	require.Equal(t, ContentReference{Type: "external", ExternalPostID: "recent"}, first.Reference)
	require.Empty(t, first.PublicationID)
	require.Empty(t, first.RenditionID)
	require.EqualValues(t, "https://example.com/recent", first.ExternalURL)
	require.Equal(t, "available", first.MetricAvailability)
	require.EqualValues(t, 1040, first.Measurements["views"].Value)

	require.EqualValues(t, 10+40+30, week.PeriodTotals.Visibility.Value, "only gains, never what a post had before tracking")
	require.Nil(t, week.PeriodTotals.Visibility.Previous)
	require.True(t, now.Equal(week.LastSyncedAt))
	performance := map[string]AccountPerformance{}
	for _, row := range week.Performance {
		performance[row.AccountID] = row
	}
	require.Equal(t, 2, performance["test-a"].Published)
	require.Equal(t, 1, performance["test-a"].PublicationCount)
	named := make([]string, 0, len(week.Posts))
	for _, post := range week.Posts {
		named = append(named, post.ExternalPostID+post.PublicationID)
	}
	require.Equal(t, []string{"recent", "video", "launch", "fresh"}, named, "the timeline is oldest first")

	top, err := service.TopPosts(t.Context(), "workspace-1", TopPostsOptions{Days: 7, Measure: TopPostsByVisibility, Step: 7})
	require.NoError(t, err)
	require.Equal(t, []PostGain{
		{ExternalPostID: "recent", Platforms: []string{"test-a"}, Value: 40},
		{ExternalPostID: "fresh", Platforms: []string{"test-b"}, Value: 30},
	}, top.Spans[0].Posts)
	require.Len(t, top.Posts, 2)
	require.Equal(t, "Words of recent", top.Posts[0].Title)

	scoped, err := service.OverviewWithOptions(t.Context(), "workspace-1", 0, OverviewOptions{AccountIDs: []string{"test-a"}, Sort: "visibility"})
	require.NoError(t, err)
	require.Equal(t, []string{"old", "recent", "launch-a"}, references(scoped.Content), "all time reaches the oldest tracked post")
	require.True(t, old.published.Equal(scoped.RangeStart))
	require.EqualValues(t, 50, scoped.PeriodTotals.Visibility.Value)

	elsewhere, err := service.OverviewWithOptions(t.Context(), "workspace-2", 0, OverviewOptions{})
	require.NoError(t, err)
	require.Empty(t, elsewhere.Content)

	prepared, err := service.PrepareExport(t.Context(), "workspace-1", ExportOptions{Days: 7, GroupBy: ExportGroupPlatform, Metrics: []string{"views"}})
	require.NoError(t, err)
	export := prepared.Dataset()
	require.Len(t, export.Posts.Rows, 4)
	require.Equal(t, []any{"2026-09-25 12:00", "Words of recent", "test-a", "name-test-a", "", "https://example.com/recent", int64(13), int64(1040), "2026-09-30T12:00:00Z"}, export.Posts.Rows[0])
	groups := map[any][]any{}
	for _, row := range export.Grouped.Rows {
		groups[row[0]] = row[1:4]
	}
	require.Equal(t, map[any][]any{
		"test-a": {2, int64(18), int64(1090)}, "test-b": {1, int64(3), int64(30)}, "youtube": {1, nil, nil},
	}, groups)
}

func TestExternalPostsKeepTheirPlaceAcrossPages(t *testing.T) {
	t.Parallel()
	db := newAnalyticsTestDB(t)
	now := time.Date(2026, 9, 30, 12, 0, 0, 0, time.UTC)
	seedExternalAccounts(t, db, "test-a")
	for _, id := range []string{"c", "a", "b"} {
		seedExternalPost(t, db, externalPost{id, "test-a", "test-a", now.AddDate(0, 0, -1), 10, 1}, now)
	}
	service := externalService(db, now)
	options, seen := OverviewOptions{Limit: 1}, []string{}
	for range 3 {
		page, err := service.OverviewWithOptions(t.Context(), "workspace-1", 7, options)
		require.NoError(t, err)
		seen = append(seen, references(page.Content)...)
		require.Len(t, page.Highlights, 3)
		if len(seen) == 3 {
			require.Empty(t, page.ContentNextCursor)
			break
		}
		require.NotEmpty(t, page.ContentNextCursor)
		options.Cursor = page.ContentNextCursor
	}
	require.Equal(t, []string{"a", "b", "c"}, seen, "equal posts keep one order")

	options.Cursor = ""
	page, err := service.OverviewWithOptions(t.Context(), "workspace-1", 7, options)
	require.NoError(t, err)
	seedExternalPost(t, db, externalPost{"d", "test-a", "test-a", now.AddDate(0, 0, -1), 10, 1}, now)
	options.Cursor = page.ContentNextCursor
	_, err = service.OverviewWithOptions(t.Context(), "workspace-1", 7, options)
	require.ErrorIs(t, err, ErrInvalidOverviewCursor, "a post tracked between pages must not shift them silently")
}

func TestExternalPostsSetTheUsualResultButAreNeverRepurposed(t *testing.T) {
	t.Parallel()
	db := newAnalyticsTestDB(t)
	now := time.Date(2026, 9, 30, 12, 0, 0, 0, time.UTC)
	seedExternalAccounts(t, db, "test-a")
	for index, views := range []int{10, 20, 30, 40, 50, 600} {
		post := externalPost{fmt.Sprint("post-", index), "test-a", "test-a", now.AddDate(0, 0, -2), views, views}
		seedExternalPost(t, db, post, now)
		seedExternalReading(t, db, post, now, views, views)
	}
	service := externalService(db, now)
	overview, err := service.OverviewWithOptions(t.Context(), "workspace-1", 7, OverviewOptions{Sort: "engagement"})
	require.NoError(t, err)
	require.Equal(t, &UsualResult{Value: 30, Posts: 5}, overview.Highlights[0].Usual)
	require.False(t, slices.ContainsFunc(overview.Takeaways, func(item Takeaway) bool { return item.Kind == "repurpose_post" }))
	require.Equal(t, "post-5", overview.Insights[0].Content.Reference.ExternalPostID)

	seedAnalyticsPublication(t, db, "workspace-1", "ours", now)
	_, err = db.NewInsert().Model(&models.Rendition{ID: "ours", PublicationID: "ours", SocialAccountID: "test-a", Platform: "test-a", Status: models.RenditionStatusPublished}).Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.AnalyticsSyncState{
		ID: stateID(subjectRendition, "ours"), WorkspaceID: "workspace-1", SubjectType: subjectRendition, SubjectID: "ours", SocialAccountID: "test-a",
		Platform: "test-a", Status: string(platform.AnalyticsStatusOK), LastSuccessAt: now, MetricsJSON: `{"likes":500}`, MetricMetadataJSON: countedViewsAndLikes,
	}).Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.AnalyticsRenditionSnapshot{
		ID: "ours", WorkspaceID: "workspace-1", PublicationID: "ours", RenditionID: "ours", SocialAccountID: "test-a", Platform: "test-a",
		MetricsJSON: `{"likes":500}`, MetricMetadataJSON: countedViewsAndLikes, CapturedAt: now,
	}).Exec(t.Context())
	require.NoError(t, err)
	overview, err = service.OverviewWithOptions(t.Context(), "workspace-1", 7, OverviewOptions{})
	require.NoError(t, err)
	index := slices.IndexFunc(overview.Takeaways, func(item Takeaway) bool { return item.Kind == "repurpose_post" })
	require.GreaterOrEqual(t, index, 0, "our own strong post is still suggested behind a stronger external one")
	require.Equal(t, "ours", overview.Takeaways[index].Reference.RenditionID)
	require.InDelta(t, 125, *overview.Takeaways[index].Baseline, 0.001)
}

func TestWeekNamesAnExternalPostThatGainedMost(t *testing.T) {
	t.Parallel()
	db := newAnalyticsTestDB(t)
	now := time.Date(2026, 9, 30, 12, 0, 0, 0, time.UTC)
	seedExternalAccounts(t, db, "test-a")
	post := externalPost{"hit", "test-a", "test-a", now.AddDate(0, -3, 0), 1500, 5}
	seedExternalPost(t, db, post, now)
	seedExternalReading(t, db, post, now.AddDate(0, 0, -15), 1000, 5)
	seedExternalReading(t, db, post, now.AddDate(0, 0, -11), 1100, 5)
	seedExternalReading(t, db, post, now.AddDate(0, 0, -7), 1400, 5)

	week, err := externalService(db, now).Week(t.Context(), "workspace-1", "2026-09-23")
	require.NoError(t, err)
	require.EqualValues(t, 300, week.Seen.Value)
	require.Equal(t, "hit", week.Best.ExternalPostID)
	require.Empty(t, week.Best.PublicationID)
	require.Empty(t, week.Best.RenditionID)
	require.EqualValues(t, "https://example.com/hit", week.Best.ExternalURL)
	require.EqualValues(t, 300, week.Best.Gained)
	require.Zero(t, week.Sent.Value, "OpenPost sent nothing")
	require.Zero(t, week.Streak.Longest)
}
