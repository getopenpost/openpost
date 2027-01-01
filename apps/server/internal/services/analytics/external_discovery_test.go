package analytics

import (
	"fmt"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/openpost/backend/internal/services/usage"
	"github.com/stretchr/testify/require"
)

func TestLinkDuringBackfillKeepsCursorAndOriginalWindow(t *testing.T) {
	ctx := t.Context()
	s, a, h := historyFixture(t)
	now := time.Now().UTC().Truncate(time.Second)
	s.now = func() time.Time { return now }
	a.Platform = "threads"
	platformtest.Add(&s.Adapters, "threads", h)
	_, err := s.db.NewUpdate().Model(&a).Column("platform").WherePK().Exec(ctx)
	require.NoError(t, err)
	_, err = s.ConfigureExternal(ctx, Actor{}, a.WorkspaceID, a.ID, ExternalAnalyticsChange{Enabled: true, Automatic: true, HistoryDays: 30})
	require.NoError(t, err)
	cutoff := now.AddDate(0, 0, -30)
	post := historyItem("17891234567890123", now.AddDate(-1, 0, 0))
	post.ExternalURL = "https://www.threads.net/@person/post/CHu4Lk5q9tU"
	calls := 0
	h.page = func(req platform.NativePostRequest) platform.NativePostPage {
		calls++
		switch calls {
		case 1:
			require.True(t, req.PublishedAfter.Equal(cutoff))
			return platform.NativePostPage{NextCursor: "resume", Coverage: platform.NativePostPartial}
		case 2:
			require.Equal(t, "resume", req.Cursor)
			require.True(t, req.PublishedAfter.Equal(cutoff))
			return platform.NativePostPage{Items: []platform.NativePostItem{historyItem("other", now.Add(-time.Hour))}}
		default:
			require.Empty(t, req.Cursor)
			require.Zero(t, req.PublishedAfter)
			return platform.NativePostPage{Items: []platform.NativePostItem{post}}
		}
	}
	require.NoError(t, s.syncExternal(ctx, a.ID))
	_, err = s.TrackExternal(ctx, Actor{}, a.WorkspaceID, a.ID, string(post.ExternalURL))
	require.NoError(t, err)
	for range 2 {
		now = now.Add(sweepInterval)
		require.NoError(t, s.syncExternal(ctx, a.ID))
	}
	st, err := s.ExternalStatus(ctx, Actor{}, a.WorkspaceID, a.ID)
	require.NoError(t, err)
	require.Equal(t, 3, calls)
	require.Len(t, st.Links, 1)
	require.Equal(t, "tracked", st.Links[0].Status)
	require.Equal(t, 2, st.Tracked)
}

func TestRecentPostsWhileHistoryBudgetExhausted(t *testing.T) {
	ctx := t.Context()
	s, a, h := historyFixture(t)
	now := time.Date(2026, 1, 1, 1, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }
	_, err := s.ConfigureExternal(ctx, Actor{}, a.WorkspaceID, a.ID, ExternalAnalyticsChange{Enabled: true, Automatic: true, HistoryDays: -1})
	require.NoError(t, err)
	calls := 0
	h.page = func(req platform.NativePostRequest) platform.NativePostPage {
		calls++
		require.Empty(t, req.Cursor)
		if calls == 1 {
			return platform.NativePostPage{NextCursor: "history", Coverage: platform.NativePostPartial}
		}
		return platform.NativePostPage{Items: []platform.NativePostItem{historyItem("today", now.Add(-time.Hour))}, NextCursor: "ignore", Coverage: platform.NativePostPartial}
	}
	require.NoError(t, s.syncExternal(ctx, a.ID))
	_, err = s.db.ExecContext(ctx, "UPDATE analytics_external_settings SET pages_used=999")
	require.NoError(t, err)
	now = now.Add(sweepInterval)
	require.NoError(t, s.syncExternal(ctx, a.ID))
	now = now.Add(3 * time.Hour)
	require.NoError(t, s.syncExternal(ctx, a.ID))
	var cursor string
	require.NoError(t, s.db.NewRaw("select page_cursor from analytics_external_settings").Scan(ctx, &cursor))
	require.Equal(t, "history", cursor)
	require.Equal(t, 2, calls)
	require.Equal(t, 1, h.contentCalls)
}

func TestConnectDefaultsOnlyOnceAndRespectsOptOut(t *testing.T) {
	ctx := t.Context()
	s, a, h := historyFixture(t)
	now := time.Now().UTC().Truncate(time.Second)
	s.now = func() time.Time { return now }
	payload := "{\"account_id\":\"" + a.ID + "\",\"on_connect\":true}"
	h.page = func(req platform.NativePostRequest) platform.NativePostPage {
		require.True(t, req.PublishedAfter.Equal(now.AddDate(0, 0, -90)))
		return platform.NativePostPage{Items: []platform.NativePostItem{historyItem("before", now.AddDate(0, 0, -5))}}
	}
	require.NoError(t, s.HandleJob(ctx, JobTypeExternalSync, payload))
	state, err := s.ExternalStatus(ctx, Actor{}, a.WorkspaceID, a.ID)
	require.NoError(t, err)
	require.True(t, state.Automatic)
	require.Equal(t, 1, state.Measured)
	_, err = s.ConfigureExternal(ctx, Actor{}, a.WorkspaceID, a.ID, ExternalAnalyticsChange{})
	require.NoError(t, err)
	require.NoError(t, s.HandleJob(ctx, JobTypeExternalSync, payload))
	state, err = s.ExternalStatus(ctx, Actor{}, a.WorkspaceID, a.ID)
	require.NoError(t, err)
	require.False(t, state.Enabled)
}

func TestPaidTimelineCapsBackfillAndRefresh(t *testing.T) {
	ctx := t.Context()
	s, a, x := externalXFixture(t)
	meter := usage.NewService(s.db)
	require.NoError(t, meter.SetProviderCostPolicy(usage.NewXProviderCostPolicy(5_000_000, 15_000, 200_000)))
	s.SetUsage(meter)
	now := s.now()
	s.now = func() time.Time { return now }
	_, err := s.ConfigureExternal(ctx, Actor{}, a.WorkspaceID, a.ID, ExternalAnalyticsChange{Enabled: true, Automatic: true, HistoryDays: 90, AllowPaidReads: true})
	require.NoError(t, err)
	calls := 0
	x.list = func() (platform.NativePostPage, map[string]platform.AnalyticsValues, error) {
		calls++
		id := fmt.Sprint(calls)
		return platform.NativePostPage{Items: []platform.NativePostItem{historyItem(id, now.Add(-time.Hour))}, NextCursor: id, Coverage: platform.NativePostPartial}, map[string]platform.AnalyticsValues{id: {"likes": 2}}, nil
	}
	for range 5 {
		require.NoError(t, s.syncExternal(ctx, a.ID))
		now = now.Add(sweepInterval)
	}
	require.Equal(t, 4, calls)
	var refresh time.Time
	require.NoError(t, s.db.NewRaw("SELECT min(next_sync_at) FROM analytics_external_posts").Scan(ctx, &refresh))
	require.True(t, refresh.After(now.Add(20*time.Hour)))
}

func TestPreviousDeliveriesAcrossAccountConnections(t *testing.T) {
	for _, tc := range []struct {
		network, instance, previousInstance string
		want                                int
	}{
		{"x", "", "", 0},
		{"pinterest", "", "", 0},
		{"youtube", "", "", 0},
		{"mastodon", "https://social.example", "https://social.example", 0},
		{"mastodon", "https://social.example", "https://other.example", 1},
	} {
		t.Run(tc.network+tc.previousInstance, func(t *testing.T) {
			ctx := t.Context()
			s, previous, _ := historyFixture(t)
			now := time.Now().UTC()
			_, err := s.db.ExecContext(ctx, "UPDATE social_accounts SET platform=?,account_id='12345',instance_url=?, is_active=false WHERE id=?", tc.network, tc.previousInstance, previous.ID)
			require.NoError(t, err)
			seedExternalAccounts(t, s.db, tc.network)
			_, err = s.db.ExecContext(ctx, "UPDATE social_accounts SET account_id='12345',instance_url=? WHERE id=?", tc.instance, tc.network)
			require.NoError(t, err)
			pub := seedAnalyticsPublication(t, s.db, previous.WorkspaceID, "managed", now.Add(-time.Hour))
			_, err = s.db.NewInsert().Model(&models.Rendition{ID: "output", PublicationID: pub.ID, SocialAccountID: previous.ID, Platform: tc.network, Status: models.RenditionStatusPublished, ExternalID: "remote-first"}).Exec(ctx)
			require.NoError(t, err)
			seedExternalPost(t, s.db, externalPost{"first", tc.network, tc.network, now.Add(-time.Hour), 22, 7}, now.Add(-2*time.Hour))
			r := externalRun{SocialAccountID: tc.network, now: now}
			due, err := r.dueMeasurements(ctx, s.db, 10)
			require.NoError(t, err)
			require.Len(t, due, tc.want)
		})
	}
}

func TestRecentScanRecoversWithoutAnyNewPosts(t *testing.T) {
	ctx := t.Context()
	s, a, h := historyFixture(t)
	now := time.Date(2026, 1, 1, 1, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }
	_, err := s.ConfigureExternal(ctx, Actor{}, a.WorkspaceID, a.ID, ExternalAnalyticsChange{Enabled: true, Automatic: true, HistoryDays: 90})
	require.NoError(t, err)
	page := platform.NativePostPage{}
	h.page = func(platform.NativePostRequest) platform.NativePostPage { return page }
	require.NoError(t, s.syncExternal(ctx, a.ID))
	now = now.Add(3 * time.Hour)
	page.Coverage = platform.NativePostPartial // Invalid without a continuation.
	require.NoError(t, s.syncExternal(ctx, a.ID))
	st, err := s.ExternalStatus(ctx, Actor{}, a.WorkspaceID, a.ID)
	require.NoError(t, err)
	require.Equal(t, "failed", st.Status)
	now = now.Add(time.Hour)
	page = platform.NativePostPage{}
	require.NoError(t, s.syncExternal(ctx, a.ID))
	st, err = s.ExternalStatus(ctx, Actor{}, a.WorkspaceID, a.ID)
	require.NoError(t, err)
	require.Equal(t, "complete", st.Status)
}
