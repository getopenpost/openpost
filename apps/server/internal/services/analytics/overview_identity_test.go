package analytics

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

func TestOverviewConsolidatesOnlyVerifiedReconnections(t *testing.T) {
	ctx := t.Context()
	db := newAnalyticsTestDB(t)
	now := time.Date(2026, 9, 30, 18, 0, 0, 0, time.UTC)
	s := externalService(db, now)
	add := func(id, providerID, name, instance string, active bool) {
		t.Helper()
		a := &models.SocialAccount{ID: id, WorkspaceID: "workspace-1", Platform: "threads", AccountID: providerID, AccountUsername: name, AccessTokenEnc: []byte("token"), InstanceURL: instance, IsActive: true}
		_, err := db.NewInsert().Model(a).Exec(ctx)
		require.NoError(t, err)
		if !active {
			_, err = db.ExecContext(ctx, "UPDATE social_accounts SET is_active=false WHERE id=?", id)
			require.NoError(t, err)
		}
	}
	add("old", "12345", "former", "", false)
	add("current", "12345", "current", "", true)
	pub := seedAnalyticsPublication(t, db, "workspace-1", "launch", now.Add(-49*time.Hour))
	_, err := db.NewInsert().Model(&models.Rendition{ID: "output", PublicationID: pub.ID, SocialAccountID: "old", Platform: "threads", Status: models.RenditionStatusPublished, ExternalID: "our-post", ExternalURL: "https://www.threads.net/@former/post/123"}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.AnalyticsRenditionSnapshot{ID: "snapshot", WorkspaceID: "workspace-1", PublicationID: pub.ID, RenditionID: "output", SocialAccountID: "old", Platform: "threads", MetricsJSON: `{"views":6,"likes":3}`, MetricMetadataJSON: countedViewsAndLikes, CapturedAt: now.Add(-48 * time.Hour)}).Exec(ctx)
	require.NoError(t, err)
	old := externalPost{"before", "old", "threads", now.Add(-49 * time.Hour), 10, 1}
	current := externalPost{"after", "current", "threads", old.published, 25, 2}
	seedExternalPost(t, db, old, now.Add(-48*time.Hour))
	seedExternalPost(t, db, current, now.Add(-time.Hour))
	_, err = db.ExecContext(ctx, "UPDATE analytics_external_posts SET provider_post_id='external-123'")
	require.NoError(t, err)
	seedExternalReading(t, db, old, now.Add(-48*time.Hour), 10, 1)
	seedExternalReading(t, db, current, now.Add(-time.Hour), 25, 2)
	for _, reading := range []models.AnalyticsAccountSnapshot{
		{ID: "old-followers", WorkspaceID: "workspace-1", SocialAccountID: "old", Platform: "threads", MetricsJSON: `{"followers":40}`, CapturedAt: now.Add(-48 * time.Hour)},
		{ID: "new-followers", WorkspaceID: "workspace-1", SocialAccountID: "current", Platform: "threads", MetricsJSON: `{"followers":50}`, CapturedAt: now.Add(-time.Hour)},
	} {
		_, err = db.NewInsert().Model(&reading).Exec(ctx)
		require.NoError(t, err)
	}
	for _, filter := range []string{"", "current", "old"} {
		report, err := s.OverviewWithOptions(ctx, "workspace-1", 7, OverviewOptions{AccountID: filter})
		require.NoError(t, err)
		require.Len(t, report.Performance, 1)
		require.Len(t, report.Accounts, 1)
		require.Len(t, report.Accounts[0].FollowerSeries, 2)
		require.EqualValues(t, 10, report.PeriodTotals.Followers.Value)
		require.Equal(t, "current", report.Performance[0].AccountID)
		require.ElementsMatch(t, []string{"output", "after"}, references(report.Content))
		require.EqualValues(t, 25, report.Summary.Views.Value)
		require.EqualValues(t, 31, report.PeriodTotals.Visibility.Value)
		require.Len(t, report.Trends.Views, 2)
		require.EqualValues(t, 15, report.Trends.Views[1].Value)
		for _, day := range report.Trends.Views {
			require.Len(t, day.Items, 1)
			require.Equal(t, "current", day.Items[0].AccountID)
		}
		for _, post := range report.Content {
			require.Equal(t, "current", post.AccountID)
			if post.RenditionID == "output" {
				require.EqualValues(t, "https://www.threads.net/@former/post/123", post.ExternalURL)
			}
		}
	}
	oneDay, err := s.OverviewWithOptions(ctx, "workspace-1", 0, OverviewOptions{AccountID: "current", From: "2026-09-30", To: "2026-09-30"})
	require.NoError(t, err)
	require.EqualValues(t, 15, oneDay.PeriodTotals.Visibility.Value)
	top, err := s.TopPosts(ctx, "workspace-1", TopPostsOptions{Days: 7, AccountIDs: []string{"old"}, Measure: TopPostsByVisibility})
	require.NoError(t, err)
	require.NotNil(t, top.BestDay)
	require.EqualValues(t, 16, top.BestDay.Gained)
	require.Len(t, top.Posts, 2)
	missing, err := s.OverviewWithOptions(ctx, "workspace-1", 7, OverviewOptions{AccountID: "other-workspace"})
	require.NoError(t, err)
	require.Empty(t, missing.Content)
	_, err = db.NewInsert().Model(&models.AnalyticsRenditionSnapshot{ID: "after-reconnect", WorkspaceID: "workspace-1", PublicationID: pub.ID, RenditionID: "output", SocialAccountID: "current", Platform: "threads", MetricsJSON: `{"views":11,"likes":3}`, MetricMetadataJSON: countedViewsAndLikes, CapturedAt: now.Add(-time.Hour)}).Exec(ctx)
	require.NoError(t, err)
	oneDay, err = s.OverviewWithOptions(ctx, "workspace-1", 0, OverviewOptions{AccountID: "current", From: "2026-09-30", To: "2026-09-30"})
	require.NoError(t, err)
	require.EqualValues(t, 20, oneDay.PeriodTotals.Visibility.Value)
	add("same-name", "98765", "current", "", false)
	add("other-instance", "12345", "current", "https://elsewhere.example", false)
	for _, id := range []string{"same-name", "other-instance"} {
		seedExternalPost(t, db, externalPost{id, id, "threads", old.published, 20, 1}, now)
	}
	report, err := s.OverviewWithOptions(ctx, "workspace-1", 7, OverviewOptions{})
	require.NoError(t, err)
	require.Len(t, report.Performance, 3)
	add("ambiguous", "12345", "another", "", true)
	report, err = s.OverviewWithOptions(ctx, "workspace-1", 7, OverviewOptions{})
	require.NoError(t, err)
	require.Len(t, report.Performance, 5)
	require.Len(t, report.Content, 5)
}
