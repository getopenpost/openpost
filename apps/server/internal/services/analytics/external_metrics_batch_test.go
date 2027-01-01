package analytics

import (
	"context"
	"testing"
	"time"

	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/stretchr/testify/require"
)

type batchHistoryAdapter struct {
	*historyAdapter
	fetch func([]string) (map[string]platform.AnalyticsValues, error)
}

func (*batchHistoryAdapter) ContentAnalyticsBatchSize() int { return 2 }
func (b *batchHistoryAdapter) FetchContentAnalyticsBatch(_ context.Context, _ string, ids []string) (map[string]platform.AnalyticsValues, error) {
	return b.fetch(ids)
}

func TestExternalBatchUsesOneReadPerRequestAndMatchesByID(t *testing.T) {
	ctx := t.Context()
	s, a, h := historyFixture(t)
	now := time.Date(2026, 1, 1, 8, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }
	h.page = func(platform.NativePostRequest) platform.NativePostPage {
		return platform.NativePostPage{Items: []platform.NativePostItem{
			historyItem("first", now.Add(-time.Hour)), historyItem("second", now.Add(-2*time.Hour)),
			historyItem("gone", now.Add(-3*time.Hour)), historyItem("fourth", now.Add(-4*time.Hour)),
		}}
	}
	calls := 0
	platformtest.Add(&s.Adapters, "test", &batchHistoryAdapter{h, func(ids []string) (map[string]platform.AnalyticsValues, error) {
		calls++
		var used int
		require.NoError(t, s.db.NewRaw("SELECT reads_used FROM analytics_external_settings").Scan(ctx, &used))
		require.Equal(t, calls, used, "budget must be charged before I/O")
		if calls == 1 {
			require.Equal(t, []string{"first", "second"}, ids)
			return map[string]platform.AnalyticsValues{"second": {"likes": 8}, "first": {"likes": 0}, "other": {"likes": 167}}, nil
		}
		require.Equal(t, []string{"gone", "fourth"}, ids)
		return map[string]platform.AnalyticsValues{"fourth": {"likes": 17}}, nil
	}})
	_, err := s.ConfigureExternal(ctx, Actor{}, a.WorkspaceID, a.ID, ExternalAnalyticsChange{Enabled: true, Automatic: true, HistoryDays: 30})
	require.NoError(t, err)
	require.NoError(t, s.syncExternal(ctx, a.ID))
	require.Equal(t, 2, calls)
	require.Zero(t, h.contentCalls)
	var got []string
	require.NoError(t, s.db.NewRaw(`SELECT e.provider_post_id||':'||e.status||':'||COALESCE(s.metrics_json->>'likes','-')||':'||COALESCE(s.metric_metadata_json->'likes'->>'source','-')
 FROM analytics_external_posts e LEFT JOIN analytics_external_snapshots s ON s.external_post_id=e.id ORDER BY e.published_at DESC`).Scan(ctx, &got))
	require.Equal(t, []string{"first:ok:0:test", "second:ok:8:test", "gone:not_found:-:-", "fourth:ok:17:test"}, got)
}

func TestExternalBatchHonorsBackoffAndFencesResponses(t *testing.T) {
	ctx := t.Context()
	s, a, h := historyFixture(t)
	now := time.Date(2026, 1, 1, 8, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }
	h.page = func(platform.NativePostRequest) platform.NativePostPage {
		return platform.NativePostPage{Items: []platform.NativePostItem{
			historyItem("one", now.Add(-time.Hour)), historyItem("two", now.Add(-2*time.Hour)), historyItem("three", now.Add(-3*time.Hour)),
		}}
	}
	calls := 0
	platformtest.Add(&s.Adapters, "test", &batchHistoryAdapter{h, func(ids []string) (map[string]platform.AnalyticsValues, error) {
		calls++
		if calls == 1 {
			return nil, platform.NewAnalyticsError(platform.AnalyticsStatusRateLimited, "slow_down")
		}
		_, err := s.ConfigureExternal(ctx, Actor{}, a.WorkspaceID, a.ID, ExternalAnalyticsChange{})
		require.NoError(t, err)
		return map[string]platform.AnalyticsValues{ids[0]: {"likes": 33}}, nil
	}})
	_, err := s.ConfigureExternal(ctx, Actor{}, a.WorkspaceID, a.ID, ExternalAnalyticsChange{Enabled: true, Automatic: true, HistoryDays: 30})
	require.NoError(t, err)
	require.NoError(t, s.syncExternal(ctx, a.ID))
	now = now.Add(time.Minute)
	require.NoError(t, s.syncExternal(ctx, a.ID))
	require.Equal(t, 1, calls)
	now = now.Add(time.Hour)
	require.NoError(t, s.syncExternal(ctx, a.ID))
	require.Equal(t, 2, calls)
	var saved int
	require.NoError(t, s.db.NewRaw("SELECT COUNT(*) FROM analytics_external_snapshots").Scan(ctx, &saved))
	require.Zero(t, saved)
}

func TestExternalRejectedBatchFallsBackWithinRequestBudget(t *testing.T) {
	ctx := t.Context()
	s, a, h := historyFixture(t)
	now := time.Date(2026, 1, 1, 8, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }
	h.page = func(platform.NativePostRequest) platform.NativePostPage {
		page := platform.NativePostPage{}
		for _, id := range []string{"a", "b", "c", "d", "e", "f", "g", "h", "i"} {
			page.Items = append(page.Items, historyItem(id, now.Add(-time.Hour)))
		}
		return page
	}
	platformtest.Add(&s.Adapters, "test", &batchHistoryAdapter{h, func([]string) (map[string]platform.AnalyticsValues, error) {
		return nil, platform.NewAnalyticsError(platform.AnalyticsStatusNotFound, "one_video_missing")
	}})
	_, err := s.ConfigureExternal(ctx, Actor{}, a.WorkspaceID, a.ID, ExternalAnalyticsChange{Enabled: true, Automatic: true, HistoryDays: 30})
	require.NoError(t, err)
	require.NoError(t, s.syncExternal(ctx, a.ID))
	var reads, measured int
	require.NoError(t, s.db.NewRaw("SELECT reads_used,(SELECT COUNT(*) FROM analytics_external_snapshots) FROM analytics_external_settings").Scan(ctx, &reads, &measured))
	require.Equal(t, 8, reads)
	require.Equal(t, 7, h.contentCalls)
	require.Equal(t, 7, measured)
}

func TestExternalRecentMeasurementsPrecedeBacklog(t *testing.T) {
	ctx := t.Context()
	s, a, h := historyFixture(t)
	now := time.Date(2026, 1, 1, 8, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }
	_, err := s.ConfigureExternal(ctx, Actor{}, a.WorkspaceID, a.ID, ExternalAnalyticsChange{Enabled: true, Automatic: true, HistoryDays: 30})
	require.NoError(t, err)
	// A full job of overdue history should leave room for a new post and a
	// final reading for a Story before it expires.
	_, err = s.db.ExecContext(ctx, `INSERT INTO analytics_external_posts
 (id,workspace_id,social_account_id,platform,provider_post_id,published_at,next_sync_at,is_story)
 SELECT id,?,?,'test',id,?::timestamptz-age,?::timestamptz-overdue,id='story'
 FROM (
 SELECT i::text AS id,interval '10 days' AS age,interval '2 hours' AS overdue FROM generate_series(1,8) i
 UNION ALL VALUES ('story',interval '21 hours',interval '0'),('recent',interval '1 hour',interval '0')) posts`, a.WorkspaceID, a.ID, now, now)
	require.NoError(t, err)
	h.page = func(platform.NativePostRequest) platform.NativePostPage { return platform.NativePostPage{} }
	require.NoError(t, s.syncExternal(ctx, a.ID))
	require.Equal(t, 8, h.contentCalls)
	var measured []string
	require.NoError(t, s.db.NewRaw("SELECT provider_post_id FROM analytics_external_posts WHERE last_success_at IS NOT NULL AND provider_post_id IN ('story','recent')").Scan(ctx, &measured))
	require.ElementsMatch(t, []string{"story", "recent"}, measured)
	var next time.Time
	require.NoError(t, s.db.NewRaw("SELECT next_sync_at FROM analytics_external_posts WHERE id='story'").Scan(ctx, &next))
	require.True(t, next.Equal(now.Add(2*time.Hour)))
}
