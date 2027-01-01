package analytics

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/openpost/backend/internal/weblink"
	"github.com/stretchr/testify/require"
)

type historyAdapter struct {
	*fakeAnalyticsAdapter
	page func(platform.NativePostRequest) platform.NativePostPage
}

func (h *historyAdapter) NativePostSupport() platform.NativePostSupport {
	return platform.NativePostSupport{Supported: true, RequiredScopes: []string{"read"}}
}
func (h *historyAdapter) ListNativePosts(_ context.Context, _ string, r platform.NativePostRequest) (platform.NativePostPage, error) {
	return h.page(r), nil
}

func historyFixture(t *testing.T) (*Service, models.SocialAccount, *historyAdapter) {
	db := newAnalyticsTestDB(t)
	a := seedAnalyticsAccount(t, db, "read")
	h := &historyAdapter{fakeAnalyticsAdapter: &fakeAnalyticsAdapter{support: platform.AnalyticsSupport{Content: true}, content: platform.AnalyticsValues{platform.MetricLikes: 42}}}
	s := NewService(db, staticTokenSource{})
	s.SetFeatureGate(alwaysEnabledGate{})
	platformtest.Add(&s.Adapters, "test", h)
	return s, a, h
}
func historyItem(id string, at time.Time) platform.NativePostItem {
	return platform.NativePostItem{ProviderPostID: id, PublishedAt: at, Origin: "external", ExternalURL: weblink.Clean("https://network.example/posts/" + id), Text: "Earlier post"}
}
func TestExternalHistoryCollectsOnlyVerifiedMissingPosts(t *testing.T) {
	ctx := t.Context()
	s, a, h := historyFixture(t)
	at := time.Now().UTC().Truncate(time.Second).AddDate(0, 0, -45)
	post := seedAnalyticsPublication(t, s.db, a.WorkspaceID, "managed", at)
	_, err := s.db.NewInsert().Model(&models.Rendition{ID: "stored", PublicationID: post.ID, SocialAccountID: a.ID, Platform: a.Platform, Status: models.RenditionStatusPublished, ExternalID: "ours"}).Exec(ctx)
	require.NoError(t, err)
	h.page = func(r platform.NativePostRequest) platform.NativePostPage {
		require.True(t, r.IncludeReposts)
		require.Equal(t, a.AccountID, r.AccountID)
		return platform.NativePostPage{Items: []platform.NativePostItem{historyItem("old", at), historyItem("old", at), historyItem("ours", at), historyItem("ancient", at.AddDate(-2, 0, 0))}}
	}
	state, err := s.ConfigureExternal(ctx, Actor{}, a.WorkspaceID, a.ID, ExternalAnalyticsChange{Enabled: true, Automatic: true, HistoryDays: 90})
	require.NoError(t, err)
	require.True(t, state.Enabled)
	var jobs []models.Job
	require.NoError(t, s.db.NewSelect().Model(&jobs).Where("type = ?", JobTypeExternalSync).Scan(ctx))
	require.Len(t, jobs, 1)
	require.NoError(t, s.HandleJob(ctx, jobs[0].Type, jobs[0].Payload))
	require.Equal(t, 1, h.contentCalls)
	var id string
	var published time.Time
	var likes int
	require.NoError(t, s.db.NewRaw("select provider_post_id,published_at, (metrics_json->>'likes')::int from analytics_external_posts").Scan(ctx, &id, &published, &likes))
	require.Equal(t, "old", id)
	require.True(t, published.Equal(at))
	require.Equal(t, 42, likes)
	for _, table := range []string{"publications", "renditions", "analytics_external_posts", "analytics_external_snapshots"} {
		var count int
		require.NoError(t, s.db.NewRaw("SELECT count(*) FROM "+table).Scan(ctx, &count))
		require.Equal(t, 1, count, table)
	}
}
func TestExternalProgressAndSweepExcludeLateDelivery(t *testing.T) {
	ctx := t.Context()
	s, a, h := historyFixture(t)
	now := time.Date(2026, 1, 1, 8, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }
	h.page = func(platform.NativePostRequest) platform.NativePostPage {
		return platform.NativePostPage{Items: []platform.NativePostItem{historyItem("late", now.Add(-time.Hour))}}
	}
	_, err := s.ConfigureExternal(ctx, Actor{}, a.WorkspaceID, a.ID, ExternalAnalyticsChange{Enabled: true, Automatic: true, HistoryDays: 30})
	require.NoError(t, err)
	require.NoError(t, s.syncExternal(ctx, a.ID))
	require.Equal(t, 1, h.contentCalls)
	_, err = s.db.NewDelete().Model((*models.Job)(nil)).Where("type = ?", JobTypeExternalSync).Exec(ctx)
	require.NoError(t, err)

	// The receipt arrives after discovery. Its next measurement would be due
	// before the following history scan. Isolate that from recent discovery.
	post := seedAnalyticsPublication(t, s.db, a.WorkspaceID, "published", now)
	_, err = s.db.NewInsert().Model(&models.Rendition{
		ID: "stored", PublicationID: post.ID, SocialAccountID: a.ID, Platform: a.Platform,
		Status: models.RenditionStatusPublished, ExternalID: "late",
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = s.db.ExecContext(ctx, "UPDATE analytics_external_settings SET recent_scan_at=NULL")
	require.NoError(t, err)
	now = now.Add(7 * time.Hour)
	queued, err := s.enqueueExternal(ctx, a.WorkspaceID, now, false)
	require.NoError(t, err)
	state, err := s.ExternalStatus(ctx, Actor{}, a.WorkspaceID, a.ID)
	require.NoError(t, err)
	require.Zero(t, queued)
	require.Zero(t, state.Tracked)
	require.Zero(t, state.Measured)
}

func TestExternalOptOutFencesInFlightDiscovery(t *testing.T) {
	ctx := t.Context()
	s, a, h := historyFixture(t)
	_, err := s.ConfigureExternal(ctx, Actor{}, "other", a.ID, ExternalAnalyticsChange{Enabled: true, Automatic: true})
	require.Error(t, err)
	_, err = s.ConfigureExternal(ctx, Actor{}, a.WorkspaceID, a.ID, ExternalAnalyticsChange{Enabled: true, Automatic: true, HistoryDays: 30})
	require.NoError(t, err)
	h.page = func(platform.NativePostRequest) platform.NativePostPage {
		_, err = s.ConfigureExternal(ctx, Actor{}, a.WorkspaceID, a.ID, ExternalAnalyticsChange{})
		require.NoError(t, err)
		return platform.NativePostPage{Items: []platform.NativePostItem{historyItem("late", time.Now().Add(-time.Hour))}}
	}
	require.NoError(t, s.syncExternal(ctx, a.ID))
	require.Zero(t, h.contentCalls)
	state, err := s.ExternalStatus(ctx, Actor{}, a.WorkspaceID, a.ID)
	require.NoError(t, err)
	require.False(t, state.Enabled)
	require.Zero(t, state.Tracked)
}

func TestExternalBackfillRetainsCursorAcrossRepeatSavesAndBudget(t *testing.T) {
	ctx := t.Context()
	s, a, h := historyFixture(t)
	now := time.Date(2026, 1, 1, 8, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }
	calls := 0
	h.page = func(req platform.NativePostRequest) platform.NativePostPage {
		calls++
		if calls == 1 {
			require.Empty(t, req.Cursor)
			page := platform.NativePostPage{NextCursor: "resume", Coverage: platform.NativePostPartial}
			for i := range 17 {
				page.Items = append(page.Items, historyItem(fmt.Sprint(i), now.AddDate(-1, 0, 0)))
			}
			return page
		}
		if req.Cursor == "" {
			return platform.NativePostPage{}
		}
		require.Equal(t, "resume", req.Cursor)
		return platform.NativePostPage{Items: []platform.NativePostItem{historyItem("old", now.AddDate(-2, 0, 0))}}
	}
	choice := ExternalAnalyticsChange{Enabled: true, Automatic: true, HistoryDays: -1}
	_, err := s.ConfigureExternal(ctx, Actor{}, a.WorkspaceID, a.ID, choice)
	require.NoError(t, err)
	require.NoError(t, s.syncExternal(ctx, a.ID))
	now = now.Add(16 * time.Minute)
	state, err := s.ConfigureExternal(ctx, Actor{}, a.WorkspaceID, a.ID, choice)
	require.NoError(t, err)
	require.Equal(t, "partial", state.Status)
	_, err = s.db.ExecContext(ctx, "UPDATE analytics_external_settings SET pages_used=32")
	require.NoError(t, err)
	require.NoError(t, s.syncExternal(ctx, a.ID))
	now = now.Add(sweepInterval)
	require.NoError(t, s.syncExternal(ctx, a.ID))
	require.Equal(t, 1, calls)
	state, err = s.ExternalStatus(ctx, Actor{}, a.WorkspaceID, a.ID)
	require.NoError(t, err)
	require.Equal(t, "cost_limited", state.Status)
	require.Equal(t, 17, state.Measured, "a listing limit must leave the remaining measurements available")
	now = now.Add(24 * time.Hour)
	require.NoError(t, s.syncExternal(ctx, a.ID))
	state, err = s.ExternalStatus(ctx, Actor{}, a.WorkspaceID, a.ID)
	require.NoError(t, err)
	require.Equal(t, "complete", state.Status)
	require.Equal(t, 18, state.Measured)
	require.Equal(t, 3, calls, "one fresh page and two history pages")
}

func TestExternalMeasurementLimitAllowsRemainingPages(t *testing.T) {
	ctx := t.Context()
	s, a, h := historyFixture(t)
	now := time.Date(2026, 1, 1, 8, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }
	_, err := s.ConfigureExternal(ctx, Actor{}, a.WorkspaceID, a.ID, ExternalAnalyticsChange{Enabled: true, Automatic: true, HistoryDays: 30})
	require.NoError(t, err)
	_, err = s.db.ExecContext(ctx, "UPDATE analytics_external_settings SET budget_day='2026-01-01',reads_used=99")
	require.NoError(t, err)
	at := now.AddDate(0, 0, -10)
	h.page = func(req platform.NativePostRequest) platform.NativePostPage {
		if req.Cursor == "" {
			return platform.NativePostPage{Items: []platform.NativePostItem{historyItem("one", at), historyItem("two", at)}, NextCursor: "more", Coverage: platform.NativePostPartial}
		}
		require.Equal(t, "more", req.Cursor)
		return platform.NativePostPage{Items: []platform.NativePostItem{historyItem("three", at)}}
	}
	require.NoError(t, s.syncExternal(ctx, a.ID))
	now = now.Add(sweepInterval)
	require.NoError(t, s.syncExternal(ctx, a.ID))
	st, err := s.ExternalStatus(ctx, Actor{}, a.WorkspaceID, a.ID)
	require.NoError(t, err)
	require.Equal(t, 3, st.Tracked)
	require.Equal(t, "cost_limited", st.Status)
	require.Equal(t, 1, h.contentCalls)
	require.NotNil(t, st.NextScanAt)
	require.True(t, st.NextScanAt.Equal(time.Date(2026, 1, 1, 11, 0, 0, 0, time.UTC)), "recent discovery still runs independently")
	now = time.Date(2026, 1, 2, 0, 0, 0, 0, time.UTC)

	require.NoError(t, s.syncExternal(ctx, a.ID))
	st, err = s.ExternalStatus(ctx, Actor{}, a.WorkspaceID, a.ID)
	require.NoError(t, err)
	require.Equal(t, 3, st.Measured)
	require.Equal(t, "complete", st.Status)
}

func TestExternalSettingsKeepActiveBackoffVisible(t *testing.T) {
	ctx := t.Context()
	s, a, h := historyFixture(t)
	now := time.Date(2026, 1, 1, 8, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }
	_, err := s.ConfigureExternal(ctx, Actor{}, a.WorkspaceID, a.ID, ExternalAnalyticsChange{Enabled: true, Automatic: true})
	require.NoError(t, err)
	_, err = s.db.ExecContext(ctx, "UPDATE analytics_external_settings SET status='cost_limited',budget_day='2026-01-01',pages_used=32,reads_used=100,retry_at='2026-01-02T00:00:00Z'")
	require.NoError(t, err)
	st, err := s.ConfigureExternal(ctx, Actor{}, a.WorkspaceID, a.ID, ExternalAnalyticsChange{Enabled: true, Automatic: true, HistoryDays: 30})
	require.NoError(t, err)
	require.Equal(t, "cost_limited", st.Status)
	require.NoError(t, s.syncExternal(ctx, a.ID))
	require.Zero(t, h.contentCalls)
}

func TestExternalLinkChecksOnlyTheConnectedAccountsListing(t *testing.T) {
	ctx := t.Context()
	s, a, h := historyFixture(t)
	a.Platform = "youtube"
	platformtest.Add(&s.Adapters, "youtube", h)
	_, err := s.db.NewUpdate().Model(&a).Column("platform").WherePK().Exec(ctx)
	require.NoError(t, err)
	_, err = s.TrackExternal(ctx, Actor{}, a.WorkspaceID, a.ID, "http://127.0.0.1/secret")
	require.ErrorIs(t, err, ErrExternalInput)
	link := "https://youtu.be/H3lloWoRld1"
	state, err := s.TrackExternal(ctx, Actor{}, a.WorkspaceID, a.ID, link+"?token=secret#fragment")
	require.NoError(t, err)
	require.False(t, state.Automatic)
	require.Len(t, state.Links, 1)
	require.Equal(t, weblink.Link(link), state.Links[0].URL)
	_, err = s.TrackExternal(ctx, Actor{}, a.WorkspaceID, a.ID, "https://other.example/posts/H3lloWoRld1")
	require.NoError(t, err)
	h.page = func(req platform.NativePostRequest) platform.NativePostPage {
		require.Equal(t, a.AccountID, req.AccountID)
		at := time.Now().UTC().AddDate(-3, 0, 0)
		return platform.NativePostPage{Items: []platform.NativePostItem{historyItem("unrelated", at), historyItem("H3lloWoRld1", at)}}
	}
	require.NoError(t, s.syncExternal(ctx, a.ID))
	state, err = s.ExternalStatus(ctx, Actor{}, a.WorkspaceID, a.ID)
	require.NoError(t, err)
	require.Equal(t, 1, state.Measured)
	require.Equal(t, 1, state.Tracked)
	_, err = s.db.ExecContext(ctx, "INSERT INTO analytics_external_links (id,social_account_id,url,status) VALUES ('hostile',?,'javascript:alert(1)','not_found')", a.ID)
	require.NoError(t, err)
	withHostile, err := s.ExternalStatus(ctx, Actor{}, a.WorkspaceID, a.ID)
	require.NoError(t, err)
	require.Len(t, withHostile.Links, 3)
	for _, tracked := range withHostile.Links {
		require.NotContains(t, string(tracked.URL), "javascript")
	}
	require.ElementsMatch(t, []ExternalAnalyticsLink{{URL: weblink.Link(link), Status: "tracked"}, {URL: "https://other.example/posts/H3lloWoRld1", Status: "not_found"}}, state.Links)
}

func TestExternalYouTubeRefreshesSelectedMetadataWithoutWideningWindow(t *testing.T) {
	ctx := t.Context()
	s, a, h := historyFixture(t)
	a.Platform = "youtube"
	platformtest.Add(&s.Adapters, "youtube", h)
	_, err := s.db.NewUpdate().Model(&a).Column("platform").WherePK().Exec(ctx)
	require.NoError(t, err)
	now := time.Now().UTC().Truncate(time.Second)
	s.now = func() time.Time { return now }
	past := now.AddDate(0, 0, -12)
	h.page = func(req platform.NativePostRequest) platform.NativePostPage {
		items := []platform.NativePostItem{}
		for _, item := range []platform.NativePostItem{historyItem("selected", past), historyItem("excluded", past.AddDate(-1, 0, 0))} {
			if item.PublishedAt.After(req.PublishedAfter) {
				items = append(items, item)
			}
		}
		return platform.NativePostPage{Items: items}
	}
	_, err = s.ConfigureExternal(ctx, Actor{}, a.WorkspaceID, a.ID, ExternalAnalyticsChange{Enabled: true, Automatic: true, HistoryDays: 30})
	require.NoError(t, err)
	require.NoError(t, s.syncExternal(ctx, a.ID))
	now = now.Add(16 * 24 * time.Hour)
	require.NoError(t, s.syncExternal(ctx, a.ID))
	var seen []time.Time
	require.NoError(t, s.db.NewRaw("SELECT last_seen_at FROM analytics_external_posts").Scan(ctx, &seen))
	require.Len(t, seen, 1)
	require.True(t, seen[0].Equal(now), "metadata must be reverified before YouTube expiry")
}

func TestExternalRateLimitStopsRunAndKeepsLastMetrics(t *testing.T) {
	ctx := t.Context()
	s, a, h := historyFixture(t)
	now := time.Now().UTC().Truncate(time.Second)
	s.now = func() time.Time { return now }
	at := now.Add(-time.Hour)
	h.page = func(platform.NativePostRequest) platform.NativePostPage {
		return platform.NativePostPage{Items: []platform.NativePostItem{historyItem("one", at), historyItem("two", at)}}
	}
	_, err := s.ConfigureExternal(ctx, Actor{}, a.WorkspaceID, a.ID, ExternalAnalyticsChange{Enabled: true, Automatic: true, HistoryDays: 30})
	require.NoError(t, err)
	require.NoError(t, s.syncExternal(ctx, a.ID))
	h.contentErr = &platform.AnalyticsError{Status: platform.AnalyticsStatusRateLimited, RetryAfter: 2 * time.Hour}
	now = now.Add(7 * time.Hour)
	require.NoError(t, s.syncExternal(ctx, a.ID))
	require.Equal(t, 3, h.contentCalls)
	st, err := s.ExternalStatus(ctx, Actor{}, a.WorkspaceID, a.ID)
	require.NoError(t, err)
	require.Equal(t, "rate_limited", st.Status)
	require.Equal(t, 2, st.Measured)
	now = now.Add(time.Hour)
	require.NoError(t, s.syncExternal(ctx, a.ID))
	require.Equal(t, 3, h.contentCalls)
	now = now.Add(time.Hour)
	h.contentErr = nil
	require.NoError(t, s.syncExternal(ctx, a.ID))
	require.Equal(t, 5, h.contentCalls)
	st, err = s.ExternalStatus(ctx, Actor{}, a.WorkspaceID, a.ID)
	require.NoError(t, err)
	require.Equal(t, "complete", st.Status)
}

func TestExternalLinkKeepsPaginationFilterUntilTheEnd(t *testing.T) {
	ctx := t.Context()
	s, a, h := historyFixture(t)
	a.Platform = "threads"
	platformtest.Add(&s.Adapters, "threads", h)
	_, err := s.db.NewUpdate().Model(&a).Column("platform").WherePK().Exec(ctx)
	require.NoError(t, err)
	now := time.Now().UTC().Truncate(time.Second)
	s.now = func() time.Time { return now }
	_, err = s.ConfigureExternal(ctx, Actor{}, a.WorkspaceID, a.ID, ExternalAnalyticsChange{Enabled: true, Automatic: true, HistoryDays: 30})
	require.NoError(t, err)
	post := historyItem("17891234567890123", now.AddDate(-1, 0, 0))
	post.ExternalURL = "https://www.threads.net/@person/post/CHu4Lk5q9tU"
	_, err = s.TrackExternal(ctx, Actor{}, a.WorkspaceID, a.ID, string(post.ExternalURL))
	require.NoError(t, err)
	h.page = func(req platform.NativePostRequest) platform.NativePostPage {
		require.Zero(t, req.PublishedAfter, "same filters required on continuation pages")
		if req.Cursor == "" {
			return platform.NativePostPage{Items: []platform.NativePostItem{post}, NextCursor: "more", Coverage: platform.NativePostPartial}
		}
		return platform.NativePostPage{Items: []platform.NativePostItem{historyItem("too-old", post.PublishedAt)}}
	}
	require.NoError(t, s.syncExternal(ctx, a.ID))
	now = now.Add(sweepInterval)
	require.NoError(t, s.syncExternal(ctx, a.ID))
	state, err := s.ExternalStatus(ctx, Actor{}, a.WorkspaceID, a.ID)
	require.NoError(t, err)
	require.Equal(t, 1, state.Tracked)
	require.Equal(t, "complete", state.Status)
}

func TestExternalHistoryAfterChangingConnection(t *testing.T) {
	for _, network := range []string{"threads", "facebook", "instagram", "linkedin", "mastodon"} {
		t.Run(network, func(t *testing.T) {
			ctx := t.Context()
			s, previous, h := historyFixture(t)
			previous.Platform, previous.IsActive = network, false
			_, err := s.db.NewUpdate().Model(&previous).Column("platform", "is_active").WherePK().Exec(ctx)
			require.NoError(t, err)
			seedExternalAccounts(t, s.db, network)
			_, err = s.db.ExecContext(ctx, "UPDATE social_accounts SET granted_scopes='read' WHERE id=?", network)
			require.NoError(t, err)
			platformtest.Add(&s.Adapters, platform.AccountProviderKey(network, "", ""), h)
			now := time.Now().UTC().Truncate(time.Second)
			at := now.Add(-48 * time.Hour)
			pub := seedAnalyticsPublication(t, s.db, previous.WorkspaceID, "original", at)
			_, err = s.db.NewInsert().Model(&models.Rendition{
				ID: "delivery", PublicationID: pub.ID, SocialAccountID: previous.ID, Platform: network,
				Status: models.RenditionStatusPublished, ExternalID: "remote-first",
			}).Exec(ctx)
			require.NoError(t, err)
			// A backfill already saved the root. The next page includes a thread reply.
			first := externalPost{"first", network, network, at, 40, 5}
			seedExternalPost(t, s.db, first, now)
			seedExternalReading(t, s.db, first, at, 40, 5)
			_, err = s.db.NewInsert().Model(&models.PublicationSegment{ID: "source", PublicationID: pub.ID}).Exec(ctx)
			require.NoError(t, err)
			_, err = s.db.NewInsert().Model(&models.RenditionSegment{ID: "part", RenditionID: "delivery", PublicationSegmentID: "source", ExternalID: "remote-reply"}).Exec(ctx)
			require.NoError(t, err)
			// The same ID in someone else's workspace cannot suppress this post.
			_, err = s.db.NewInsert().Model(&models.Workspace{ID: "other", OrganizationID: "organization-1", Name: "Other", CreatedAt: now}).Exec(ctx)
			require.NoError(t, err)
			other := previous
			other.ID, other.WorkspaceID = "other-account", "other"
			_, err = s.db.NewInsert().Model(&other).Exec(ctx)
			require.NoError(t, err)
			otherPost := seedAnalyticsPublication(t, s.db, other.WorkspaceID, "elsewhere", at)
			_, err = s.db.NewInsert().Model(&models.Rendition{
				ID: "other-delivery", PublicationID: otherPost.ID, SocialAccountID: other.ID, Platform: network,
				Status: models.RenditionStatusPublished, ExternalID: "different",
			}).Exec(ctx)
			require.NoError(t, err)
			h.page = func(platform.NativePostRequest) platform.NativePostPage {
				return platform.NativePostPage{Items: []platform.NativePostItem{historyItem("remote-reply", at), historyItem("different", at)}}
			}
			_, err = s.ConfigureExternal(ctx, Actor{}, previous.WorkspaceID, network, ExternalAnalyticsChange{Enabled: true, Automatic: true, HistoryDays: 30})
			require.NoError(t, err)
			require.NoError(t, s.syncExternal(ctx, network))
			st, err := s.ExternalStatus(ctx, Actor{}, previous.WorkspaceID, network)
			require.NoError(t, err)
			overview, err := s.OverviewWithOptions(ctx, previous.WorkspaceID, 7, OverviewOptions{})
			require.NoError(t, err)
			if network == "mastodon" {
				require.Equal(t, 3, st.Tracked, "instance-local IDs can repeat")
				require.Equal(t, 4, overview.ContentTotal)
				return
			}
			require.Equal(t, 1, st.Tracked)
			require.Equal(t, 1, h.contentCalls)
			require.Equal(t, 2, overview.ContentTotal)
			require.Zero(t, overview.PeriodTotals.Engagement.Value)
			var stored []string
			require.NoError(t, s.db.NewRaw("SELECT provider_post_id FROM analytics_external_posts ORDER BY provider_post_id").Scan(ctx, &stored))
			require.Equal(t, []string{"different", "remote-first"}, stored, "retain old data without storing a duplicate reply")
		})
	}
}
