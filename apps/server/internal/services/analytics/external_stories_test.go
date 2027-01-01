package analytics

import (
	"context"
	"testing"
	"time"

	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/stretchr/testify/require"
)

type storyHistoryAdapter struct {
	*historyAdapter
	stories  func(platform.NativePostRequest) platform.NativePostPage
	measured []platform.ContentAnalyticsRequest
}

func (h *storyHistoryAdapter) CanReadActiveStories(scopes string) bool { return scopes == "read" }

func (h *storyHistoryAdapter) ListActiveStories(_ context.Context, _ string, req platform.NativePostRequest) (platform.NativePostPage, error) {
	return h.stories(req), nil
}

func (h *storyHistoryAdapter) FetchContentAnalytics(_ context.Context, _ string, req platform.ContentAnalyticsRequest) (platform.AnalyticsValues, error) {
	h.measured = append(h.measured, req)
	if len(req.ExternalIDs) == 1 && req.ExternalIDs[0] == "124" {
		return platform.AnalyticsValues{}, nil // Audience was too small.
	}
	return platform.AnalyticsValues{platform.MetricViews: 123}, nil
}

func TestActiveStoriesDuringBackfillStopAtExpiry(t *testing.T) {
	ctx := t.Context()
	s, a, h := historyFixture(t)
	now := time.Date(2026, 3, 19, 14, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }
	a.Platform = "instagram"
	_, err := s.db.NewUpdate().Model(&a).Column("platform").WherePK().Exec(ctx)
	require.NoError(t, err)
	ig := &storyHistoryAdapter{historyAdapter: h}
	platformtest.Add(&s.Adapters, platform.AccountProviderKey(a.Platform, "", ""), ig)
	h.page = func(req platform.NativePostRequest) platform.NativePostPage {
		if req.Cursor == "" {
			return platform.NativePostPage{NextCursor: "feed", Coverage: platform.NativePostPartial}
		}
		require.Equal(t, "feed", req.Cursor)
		return platform.NativePostPage{}
	}
	published := now.Add(-21 * time.Hour)
	pages := 0
	ig.stories = func(req platform.NativePostRequest) platform.NativePostPage {
		pages++
		if pages == 1 {
			require.Empty(t, req.Cursor)
			return platform.NativePostPage{NextCursor: "more-stories", Coverage: platform.NativePostPartial, Items: []platform.NativePostItem{
				{IsStory: true, Origin: "external", ProviderPostID: "123", PublishedAt: published},
			}}
		}
		if pages == 2 {
			require.Equal(t, "more-stories", req.Cursor)
			return platform.NativePostPage{NextCursor: "last-stories", Coverage: platform.NativePostPartial}
		}
		if pages == 3 {
			require.Equal(t, "last-stories", req.Cursor)
			older := published.Add(-time.Hour)
			require.True(t, older.After(req.PublishedAfter), "finishing the feed should not miss an active Story on a later page")
			return platform.NativePostPage{Items: []platform.NativePostItem{
				{IsStory: true, Origin: "external", ProviderPostID: "124", PublishedAt: older},
			}}
		}
		return platform.NativePostPage{}
	}
	_, err = s.ConfigureExternal(ctx, Actor{}, a.WorkspaceID, a.ID, ExternalAnalyticsChange{Enabled: true, Automatic: true, HistoryDays: 30})
	require.NoError(t, err)
	require.NoError(t, s.syncExternal(ctx, a.ID))
	require.Len(t, ig.measured, 1)
	require.Equal(t, "story", ig.measured[0].Profile)
	require.Equal(t, []string{"123"}, ig.measured[0].ExternalIDs)

	now = now.Add(sweepInterval)
	require.NoError(t, s.syncExternal(ctx, a.ID))
	require.Equal(t, 2, pages)
	require.Len(t, ig.measured, 1)

	now = now.Add(sweepInterval)
	require.NoError(t, s.syncExternal(ctx, a.ID))
	require.Len(t, ig.measured, 2)
	require.Equal(t, []string{"124"}, ig.measured[1].ExternalIDs)

	// Let the next measurement come due while no worker is running.
	now = published.Add(24 * time.Hour)
	require.NoError(t, s.syncExternal(ctx, a.ID))
	require.Len(t, ig.measured, 2, "never spend reads on expired Stories")
	state, err := s.ExternalStatus(ctx, Actor{}, a.WorkspaceID, a.ID)
	require.NoError(t, err)
	require.Equal(t, 1, state.Tracked, "an expired never-measured Story cannot keep progress pending")
	require.Equal(t, 1, state.Measured)
	overview, err := s.OverviewWithOptions(ctx, a.WorkspaceID, 7, OverviewOptions{})
	require.NoError(t, err)
	require.Len(t, overview.Content, 2)
	for _, post := range overview.Content {
		require.Equal(t, "story", post.ContentProfile)
		require.False(t, post.Stale)
		require.Zero(t, post.NextSyncAt)
		if post.PublishedAt.Equal(published) {
			require.EqualValues(t, 123, post.Metrics[platform.MetricViews], "keep the last available totals")
		} else {
			require.Equal(t, "unavailable", post.MetricAvailability, "expired Stories cannot receive further measurements")
		}
	}
}
