package analytics

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/require"
)

func TestOverviewKeepsYouTubeMetricsOnIndividualVideosAndChannels(t *testing.T) {
	t.Parallel()
	db := newAnalyticsTestDB(t)
	ctx := t.Context()
	now := time.Now().UTC()
	service := NewService(db, nil)
	service.now = func() time.Time { return now }
	other := seedAnalyticsAccount(t, db, "")
	channel := models.SocialAccount{ID: "channel", WorkspaceID: other.WorkspaceID, Platform: "youtube", AccountUsername: "Creator", IsActive: true, AccessTokenEnc: []byte("fixture")}
	_, err := db.NewInsert().Model(&channel).Exec(ctx)
	require.NoError(t, err)
	post := seedAnalyticsPublication(t, db, other.WorkspaceID, "launch", now.Add(-24*time.Hour))
	for _, account := range []models.SocialAccount{other, channel} {
		video := `{"views":15,"likes":2}`
		followers := `{"followers":7}`
		if account.Platform == "youtube" {
			video = `{"views":9000,"likes":800,"comments":40}`
			followers = `{"followers":600}`
		}
		id := "output-" + account.ID
		for _, row := range []any{
			&models.Rendition{ID: id, PublicationID: post.ID, SocialAccountID: account.ID, Platform: account.Platform, TargetKey: account.ID, Status: models.RenditionStatusPublished},
			&models.AnalyticsSyncState{ID: stateID(subjectRendition, id), WorkspaceID: other.WorkspaceID, SubjectType: subjectRendition, SubjectID: id, SocialAccountID: account.ID, Platform: account.Platform, Status: string(platform.AnalyticsStatusOK), MetricsJSON: video, LastSuccessAt: now},
			&models.AnalyticsSyncState{ID: stateID(subjectAccount, account.ID), WorkspaceID: other.WorkspaceID, SubjectType: subjectAccount, SubjectID: account.ID, SocialAccountID: account.ID, Platform: account.Platform, Status: string(platform.AnalyticsStatusOK), MetricsJSON: followers, LastSuccessAt: now},
			&models.AnalyticsRenditionSnapshot{ID: id, WorkspaceID: other.WorkspaceID, PublicationID: post.ID, RenditionID: id, SocialAccountID: account.ID, Platform: account.Platform, MetricsJSON: video, CapturedAt: now.Add(-time.Hour)},
			&models.AnalyticsAccountSnapshot{ID: id, WorkspaceID: other.WorkspaceID, SocialAccountID: account.ID, Platform: account.Platform, MetricsJSON: followers, CapturedAt: now.Add(-time.Hour)},
		} {
			_, err := db.NewInsert().Model(row).Exec(ctx)
			require.NoError(t, err)
		}
	}
	_, err = db.NewInsert().Model(&models.AnalyticsAccountSnapshot{
		ID: "previous", WorkspaceID: other.WorkspaceID, SocialAccountID: channel.ID, Platform: channel.Platform,
		MetricsJSON: `{"followers":900}`, CapturedAt: now.Add(-48 * time.Hour),
	}).Exec(ctx)
	require.NoError(t, err)
	overview, err := service.OverviewWithOptions(ctx, other.WorkspaceID, 7, OverviewOptions{Sort: "views"})
	require.NoError(t, err)
	require.Equal(t, 2, overview.Summary.Published)
	require.EqualValues(t, 15, overview.Summary.Views.Value)
	require.EqualValues(t, 15, overview.Summary.Visibility.Value)
	require.EqualValues(t, 2, overview.Summary.Engagement.Value)
	require.EqualValues(t, 7, overview.Summary.Followers.Value)
	require.Len(t, overview.FollowerSeries, 1)
	require.EqualValues(t, 7, overview.FollowerSeries[0].Value)
	require.Len(t, overview.Trends.Views, 1)
	require.EqualValues(t, 15, overview.Trends.Views[0].Value)
	require.Len(t, overview.Highlights, 1)
	require.Equal(t, other.ID, overview.Highlights[0].AccountID)
	require.Len(t, overview.Publications, 1)
	require.Len(t, overview.Publications[0].Renditions, 2)
	require.EqualValues(t, 15, overview.Publications[0].Metrics[platform.MetricViews])
	require.Len(t, overview.Content, 2)
	video := overview.Content[1]
	require.Equal(t, channel.ID, video.AccountID)
	require.EqualValues(t, 9000, video.Metrics[platform.MetricViews])
	require.Zero(t, video.Engagement)
	require.Empty(t, overview.Trends.Followers)
	require.Len(t, overview.VisibilityBreakdown, 1)
	require.Len(t, overview.Performance, 2)
	require.Equal(t, channel.ID, overview.Performance[1].AccountID)
	require.Zero(t, overview.Performance[1].Visibility.Measured)
	require.Zero(t, overview.Performance[1].Engagement.Measured)
	require.NotNil(t, overview.Performance[1].Followers)
	require.EqualValues(t, 600, *overview.Performance[1].Followers)
	require.Nil(t, overview.Performance[1].FollowerDelta)
	for _, insight := range overview.Insights {
		require.NotEqual(t, InsightStatusAvailable, insight.Status)
	}

	prepared, err := service.PrepareExport(ctx, other.WorkspaceID, ExportOptions{
		Days: 7, GroupBy: ExportGroupDay, Metrics: []string{platform.MetricViews},
	})
	require.NoError(t, err)
	export := prepared.Dataset()
	require.Len(t, export.Grouped.Rows, 1)
	require.EqualValues(t, 15, export.Grouped.Rows[0][3])
	require.Len(t, export.Posts.Rows, 2)
	postMetrics := map[any][]any{}
	for _, row := range export.Posts.Rows {
		postMetrics[row[2]] = row[6:8]
	}
	require.Equal(t, []any{nil, int64(9000)}, postMetrics["youtube"], "raw views without derived engagement")
	require.Equal(t, []any{int64(2), int64(15)}, postMetrics[other.Platform])

	only, err := service.OverviewWithOptions(ctx, other.WorkspaceID, 7, OverviewOptions{AccountID: channel.ID, Sort: "newest"})
	require.NoError(t, err)
	require.Len(t, only.Content, 1)
	require.Empty(t, only.Highlights)
	require.Zero(t, only.Summary.Views.Measured)
	require.Zero(t, only.Summary.Followers.Measured)
	require.Empty(t, only.Publications[0].Metrics)
}
