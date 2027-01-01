package analytics

import (
	"context"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/stretchr/testify/require"
)

type fakeDailyAnalyticsAdapter struct {
	fakeAnalyticsAdapter
	dailyRows    []platform.AccountDailyReportRow
	dailyErr     error
	dailyCalls   int
	lastDailyReq platform.AccountAnalyticsRequest
}

func (f *fakeDailyAnalyticsAdapter) FetchAccountDailyAnalytics(_ context.Context, _ string, input platform.AccountAnalyticsRequest) ([]platform.AccountDailyReportRow, error) {
	f.dailyCalls++
	f.lastDailyReq = input
	return f.dailyRows, f.dailyErr
}

func youtubeDayMeasurements(day string, views, watchMinutes, gained, lost, likes, comments, shares int64) platform.AnalyticsMeasurements {
	start, _ := time.Parse(time.DateOnly, day)
	start = start.UTC()
	end := start.AddDate(0, 0, 1)
	countMeta := func() platform.AnalyticsMetricMetadata {
		s, e := start, end
		return platform.AnalyticsMetricMetadata{
			Unit:        platform.AnalyticsMetricUnitCount,
			Aggregation: platform.AnalyticsMetricAggregationReportingPeriodTotal,
			Source:      "youtube_analytics_api",
			PeriodStart: &s,
			PeriodEnd:   &e,
		}
	}
	msStart, msEnd := start, end
	return platform.AnalyticsMeasurements{
		platform.MetricReportViews: {Value: views, AnalyticsMetricMetadata: countMeta()},
		platform.MetricEstimatedWatchTime: {
			Value: watchMinutes * 60_000,
			AnalyticsMetricMetadata: platform.AnalyticsMetricMetadata{
				Unit:        platform.AnalyticsMetricUnitMilliseconds,
				Aggregation: platform.AnalyticsMetricAggregationReportingPeriodTotal,
				Source:      "youtube_analytics_api",
				PeriodStart: &msStart,
				PeriodEnd:   &msEnd,
			},
		},
		platform.MetricSubscribersGained: {Value: gained, AnalyticsMetricMetadata: countMeta()},
		platform.MetricSubscribersLost:   {Value: lost, AnalyticsMetricMetadata: countMeta()},
		platform.MetricReportLikes:       {Value: likes, AnalyticsMetricMetadata: countMeta()},
		platform.MetricReportComments:    {Value: comments, AnalyticsMetricMetadata: countMeta()},
		platform.MetricReportShares:      {Value: shares, AnalyticsMetricMetadata: countMeta()},
	}
}

func TestSyncAccountStoresAndUpsertsDailyReports(t *testing.T) {
	t.Parallel()
	db := newAnalyticsTestDB(t)
	ctx := t.Context()
	account := seedAnalyticsAccount(t, db, "https://www.googleapis.com/auth/yt-analytics.readonly")
	account.Platform = "youtube"
	_, err := db.NewUpdate().Model(&account).Column("platform").WherePK().Exec(ctx)
	require.NoError(t, err)

	now := time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC)
	adapter := &fakeDailyAnalyticsAdapter{
		fakeAnalyticsAdapter: fakeAnalyticsAdapter{
			support: platform.AnalyticsSupport{
				Account:               true,
				AccountRequiredScopes: []string{"https://www.googleapis.com/auth/yt-analytics.readonly"},
			},
			account: platform.AnalyticsValues{platform.MetricFollowers: 420},
		},
		dailyRows: []platform.AccountDailyReportRow{
			{Date: "2026-11-18", Measurements: youtubeDayMeasurements("2026-11-18", 100, 30, 5, 1, 10, 2, 1)},
			{Date: "2026-11-19", Measurements: youtubeDayMeasurements("2026-11-19", 0, 0, 0, 0, 0, 0, 0)},
		},
	}

	service := NewService(db, staticTokenSource{})
	platformtest.Add(&service.Adapters, "youtube", adapter)
	service.SetFeatureGate(alwaysEnabledGate{})
	service.now = func() time.Time { return now }

	require.NoError(t, service.syncAccount(ctx, account.ID))
	require.Equal(t, 1, adapter.dailyCalls)
	require.Equal(t, now.AddDate(0, 0, -366), adapter.lastDailyReq.ReportingPeriodStart)
	require.Equal(t, now, adapter.lastDailyReq.ReportingPeriodEnd)

	var stored []models.AnalyticsAccountDailyReport
	require.NoError(t, db.NewSelect().Model(&stored).Where("social_account_id = ?", account.ID).Order("report_date ASC").Scan(ctx))
	require.Len(t, stored, 2)
	require.Equal(t, "2026-11-18", stored[0].ReportDate.UTC().Format(time.DateOnly))
	require.Equal(t, now, stored[0].CapturedAt.UTC())
	require.Equal(t, "2026-11-19", stored[1].ReportDate.UTC().Format(time.DateOnly))

	// Re-sync updates existing days in place and refreshes captured_at.
	later := now.Add(24 * time.Hour)
	service.now = func() time.Time { return later }
	adapter.dailyRows = []platform.AccountDailyReportRow{
		{Date: "2026-11-18", Measurements: youtubeDayMeasurements("2026-11-18", 115, 34, 6, 1, 12, 3, 2)},
		{Date: "2026-11-20", Measurements: youtubeDayMeasurements("2026-11-20", 50, 12, 2, 0, 4, 1, 0)},
	}
	require.NoError(t, service.syncAccount(ctx, account.ID))

	stored = nil
	require.NoError(t, db.NewSelect().Model(&stored).Where("social_account_id = ?", account.ID).Order("report_date ASC").Scan(ctx))
	require.Len(t, stored, 3)
	require.Equal(t, later, stored[0].CapturedAt.UTC())
	require.Equal(t, int64(115), decodeAnalyticsValues(stored[0].MetricsJSON)[platform.MetricReportViews])
	require.Equal(t, "2026-11-20", stored[2].ReportDate.UTC().Format(time.DateOnly))

	// Daily unsupported error does not fail account sync.
	adapter.dailyRows = nil
	adapter.dailyErr = platform.NewAnalyticsError(platform.AnalyticsStatusUnsupported, "daily_unsupported")
	require.NoError(t, service.syncAccount(ctx, account.ID))
	state, err := service.loadState(ctx, subjectAccount, account.ID)
	require.NoError(t, err)
	require.Equal(t, string(platform.AnalyticsStatusOK), state.Status)

	// Daily rate-limit records failure and preserves stored rows.
	adapter.dailyErr = platform.NewAnalyticsError(platform.AnalyticsStatusRateLimited, "quotaExceeded")
	require.NoError(t, service.syncAccount(ctx, account.ID))
	state, err = service.loadState(ctx, subjectAccount, account.ID)
	require.NoError(t, err)
	require.Equal(t, string(platform.AnalyticsStatusRateLimited), state.Status)
	count, err := db.NewSelect().Model((*models.AnalyticsAccountDailyReport)(nil)).Where("social_account_id = ?", account.ID).Count(ctx)
	require.NoError(t, err)
	require.EqualValues(t, 3, count)
}

func TestOverviewAccountDailyReportFilteringAndPolicyBoundaries(t *testing.T) {
	t.Parallel()
	db := newAnalyticsTestDB(t)
	ctx := t.Context()
	now := time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC)

	other := seedAnalyticsAccount(t, db, "")
	yt1 := models.SocialAccount{
		ID: "yt-1", WorkspaceID: other.WorkspaceID, Slug: "yt-1", Platform: "youtube",
		AccountID: "ch-1", AccountUsername: "Channel One", IsActive: true, AccessTokenEnc: []byte("tok"),
	}
	yt2 := models.SocialAccount{
		ID: "yt-2", WorkspaceID: other.WorkspaceID, Slug: "yt-2", Platform: "youtube",
		AccountID: "ch-2", AccountUsername: "Channel Two", IsActive: true, AccessTokenEnc: []byte("tok"),
	}
	for _, acc := range []models.SocialAccount{yt1, yt2} {
		_, err := db.NewInsert().Model(&acc).Exec(ctx)
		require.NoError(t, err)
	}

	syncedAt := now.Add(-time.Hour)
	for _, state := range []models.AnalyticsSyncState{
		{
			ID: stateID(subjectAccount, yt1.ID), WorkspaceID: other.WorkspaceID,
			SubjectType: subjectAccount, SubjectID: yt1.ID, SocialAccountID: yt1.ID, Platform: "youtube",
			Status: string(platform.AnalyticsStatusOK), MetricsJSON: `{"followers":1200}`,
			MetricMetadataJSON: `{"followers":{"unit":"count","aggregation":"current_snapshot","source":"youtube_data_api"}}`,
			LastSuccessAt:      syncedAt,
		},
		{
			ID: stateID(subjectAccount, yt2.ID), WorkspaceID: other.WorkspaceID,
			SubjectType: subjectAccount, SubjectID: yt2.ID, SocialAccountID: yt2.ID, Platform: "youtube",
			Status: string(platform.AnalyticsStatusOK), MetricsJSON: `{"followers":250}`,
			MetricMetadataJSON: `{"followers":{"unit":"count","aggregation":"current_snapshot","source":"youtube_data_api"}}`,
			LastSuccessAt:      syncedAt,
		},
		{
			ID: stateID(subjectAccount, other.ID), WorkspaceID: other.WorkspaceID,
			SubjectType: subjectAccount, SubjectID: other.ID, SocialAccountID: other.ID, Platform: other.Platform,
			Status: string(platform.AnalyticsStatusOK), MetricsJSON: `{"followers":50}`,
			LastSuccessAt: syncedAt,
		},
	} {
		_, err := db.NewInsert().Model(&state).Exec(ctx)
		require.NoError(t, err)
	}

	seedDates := []struct {
		date         string
		views        int64
		watchMinutes int64
		gained       int64
		lost         int64
	}{
		{"2025-11-25", 10, 5, 1, 0},   // ~360d ago (within 365d & all time)
		{"2026-05-10", 40, 20, 3, 1},  // ~194d ago (within 365d & all time)
		{"2026-09-20", 80, 35, 4, 2},  // ~61d ago (within 90d)
		{"2026-11-01", 150, 60, 7, 1}, // ~19d ago (within 30d)
		{"2026-11-16", 0, 0, 0, 0},    // ~4d ago (within 7d, explicit zeros)
		{"2026-11-18", 220, 90, 9, 2}, // ~2d ago (within 7d)
	}
	dailyRows := make([]platform.AccountDailyReportRow, 0, len(seedDates))
	for _, d := range seedDates {
		dailyRows = append(dailyRows, platform.AccountDailyReportRow{
			Date:         d.date,
			Measurements: youtubeDayMeasurements(d.date, d.views, d.watchMinutes, d.gained, d.lost, d.views/10, d.gained, d.lost),
		})
	}
	records, err := prepareAccountDailyReportRows(yt1, dailyRows, now.Add(-time.Hour))
	require.NoError(t, err)
	require.NoError(t, upsertAccountDailyReports(ctx, db, records))

	service := NewService(db, nil)
	service.now = func() time.Time { return now }

	// Unfiltered (3 accounts) -> nil AccountDailyReport.
	allOverview, err := service.OverviewWithOptions(ctx, other.WorkspaceID, 30, OverviewOptions{})
	require.NoError(t, err)
	require.Nil(t, allOverview.AccountDailyReport)

	// Two YouTube channels selected -> nil AccountDailyReport (no cross-channel mixing).
	twoYT, err := service.OverviewWithOptions(ctx, other.WorkspaceID, 30, OverviewOptions{AccountIDs: []string{yt1.ID, yt2.ID}})
	require.NoError(t, err)
	require.Nil(t, twoYT.AccountDailyReport)

	// Mixed YouTube + other network -> nil AccountDailyReport.
	mixed, err := service.OverviewWithOptions(ctx, other.WorkspaceID, 30, OverviewOptions{AccountIDs: []string{yt1.ID, other.ID}})
	require.NoError(t, err)
	require.Nil(t, mixed.AccountDailyReport)

	// Single non-YouTube account with no daily rows -> nil AccountDailyReport.
	onlyOther, err := service.OverviewWithOptions(ctx, other.WorkspaceID, 30, OverviewOptions{AccountID: other.ID})
	require.NoError(t, err)
	require.Nil(t, onlyOther.AccountDailyReport)

	// Single YouTube channel without daily rows yet still returns current_followers and empty slices.
	onlyYT2, err := service.OverviewWithOptions(ctx, other.WorkspaceID, 30, OverviewOptions{AccountID: yt2.ID})
	require.NoError(t, err)
	require.NotNil(t, onlyYT2.AccountDailyReport)
	require.Equal(t, yt2.ID, onlyYT2.AccountDailyReport.AccountID)
	require.Equal(t, "youtube", onlyYT2.AccountDailyReport.Platform)
	require.Equal(t, "youtube_data_api", onlyYT2.AccountDailyReport.Source)
	require.NotNil(t, onlyYT2.AccountDailyReport.CurrentFollowers)
	require.EqualValues(t, 250, *onlyYT2.AccountDailyReport.CurrentFollowers)
	require.NotNil(t, onlyYT2.AccountDailyReport.CurrentFollowersAt)
	require.Equal(t, syncedAt, *onlyYT2.AccountDailyReport.CurrentFollowersAt)
	require.Empty(t, onlyYT2.AccountDailyReport.Metrics)
	require.Empty(t, onlyYT2.AccountDailyReport.Days)

	// Single YouTube channel across every supported range window.
	for _, tc := range []struct {
		name      string
		days      int
		from, to  string
		wantDates []string
	}{
		{"7d", 7, "", "", []string{"2026-11-16", "2026-11-18"}},
		{"30d", 30, "", "", []string{"2026-11-01", "2026-11-16", "2026-11-18"}},
		{"90d", 90, "", "", []string{"2026-09-20", "2026-11-01", "2026-11-16", "2026-11-18"}},
		{"365d", 365, "", "", []string{"2025-11-25", "2026-05-10", "2026-09-20", "2026-11-01", "2026-11-16", "2026-11-18"}},
		{"all_time", 0, "", "", []string{"2025-11-25", "2026-05-10", "2026-09-20", "2026-11-01", "2026-11-16", "2026-11-18"}},
		{"custom", 30, "2026-05-01", "2026-11-05", []string{"2026-05-10", "2026-09-20", "2026-11-01"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			overview, err := service.OverviewWithOptions(ctx, other.WorkspaceID, tc.days, OverviewOptions{
				AccountID: yt1.ID,
				From:      tc.from,
				To:        tc.to,
			})
			require.NoError(t, err)
			// Combined YouTube aggregates remain strictly empty/zero.
			require.Zero(t, overview.Summary.Views.Measured)
			require.Zero(t, overview.Summary.Followers.Measured)
			require.Empty(t, overview.Trends.Views)
			require.Empty(t, overview.Trends.Followers)
			require.Empty(t, overview.FollowerSeries)
			require.Empty(t, overview.Highlights)

			report := overview.AccountDailyReport
			require.NotNil(t, report)
			require.Equal(t, yt1.ID, report.AccountID)
			require.Equal(t, "youtube", report.Platform)
			require.Equal(t, "youtube_analytics_api", report.Source)
			require.NotNil(t, report.CurrentFollowers)
			require.EqualValues(t, 1200, *report.CurrentFollowers)

			gotDates := make([]string, 0, len(report.Days))
			for _, day := range report.Days {
				gotDates = append(gotDates, day.Date)
			}
			require.Equal(t, tc.wantDates, gotDates)
		})
	}

	// Verify exact metric keys, ordering, units, and verbatim zero values on 7d view.
	sevenDay, err := service.OverviewWithOptions(ctx, other.WorkspaceID, 7, OverviewOptions{AccountID: yt1.ID})
	require.NoError(t, err)
	require.Equal(t, []AccountDailyMetric{
		{Key: platform.MetricReportViews, Unit: "count", Source: "youtube_analytics_api"},
		{Key: platform.MetricEstimatedWatchTime, Unit: "milliseconds", Source: "youtube_analytics_api"},
		{Key: platform.MetricSubscribersGained, Unit: "count", Source: "youtube_analytics_api"},
		{Key: platform.MetricSubscribersLost, Unit: "count", Source: "youtube_analytics_api"},
		{Key: platform.MetricReportLikes, Unit: "count", Source: "youtube_analytics_api"},
		{Key: platform.MetricReportComments, Unit: "count", Source: "youtube_analytics_api"},
		{Key: platform.MetricReportShares, Unit: "count", Source: "youtube_analytics_api"},
	}, sevenDay.AccountDailyReport.Metrics)
	require.Equal(t, map[string]int64{
		platform.MetricReportViews:        0,
		platform.MetricEstimatedWatchTime: 0,
		platform.MetricSubscribersGained:  0,
		platform.MetricSubscribersLost:    0,
		platform.MetricReportLikes:        0,
		platform.MetricReportComments:     0,
		platform.MetricReportShares:       0,
	}, sevenDay.AccountDailyReport.Days[0].Values)
	require.EqualValues(t, 220, sevenDay.AccountDailyReport.Days[1].Values[platform.MetricReportViews])
	require.EqualValues(t, 90*60_000, sevenDay.AccountDailyReport.Days[1].Values[platform.MetricEstimatedWatchTime])
}

func TestOverviewReturnsAccountDailyReportForSingleYouTubeWorkspaceWithoutFilter(t *testing.T) {
	t.Parallel()
	db := newAnalyticsTestDB(t)
	ctx := t.Context()
	now := time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC)

	account := seedAnalyticsAccount(t, db, "")
	account.Platform = "youtube"
	_, err := db.NewUpdate().Model(&account).Column("platform").WherePK().Exec(ctx)
	require.NoError(t, err)

	records, err := prepareAccountDailyReportRows(account, []platform.AccountDailyReportRow{
		{Date: "2026-11-18", Measurements: youtubeDayMeasurements("2026-11-18", 75, 15, 2, 0, 6, 1, 1)},
	}, now.Add(-time.Hour))
	require.NoError(t, err)
	require.NoError(t, upsertAccountDailyReports(ctx, db, records))

	service := NewService(db, nil)
	service.now = func() time.Time { return now }

	overview, err := service.OverviewWithOptions(ctx, account.WorkspaceID, 7, OverviewOptions{})
	require.NoError(t, err)
	require.NotNil(t, overview.AccountDailyReport)
	require.Equal(t, account.ID, overview.AccountDailyReport.AccountID)
	require.Len(t, overview.AccountDailyReport.Days, 1)
	require.EqualValues(t, 75, overview.AccountDailyReport.Days[0].Values[platform.MetricReportViews])
}

func TestOverviewAllTimeDoesNotLeakYouTubeDailyRangeIntoMixedWorkspace(t *testing.T) {
	t.Parallel()
	db := newAnalyticsTestDB(t)
	ctx := t.Context()
	now := time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC)

	other := seedAnalyticsAccount(t, db, "")
	yt := models.SocialAccount{
		ID:              "yt-all-time",
		WorkspaceID:     other.WorkspaceID,
		Platform:        "youtube",
		AccountID:       "UC-ALL-TIME",
		AccountUsername: "Creator",
		IsActive:        true,
		AccessTokenEnc:  []byte("fixture"),
	}
	_, err := db.NewInsert().Model(&yt).Exec(ctx)
	require.NoError(t, err)

	recentSnap := now.Add(-5 * 24 * time.Hour)
	_, err = db.NewInsert().Model(&models.AnalyticsAccountSnapshot{
		ID:              "snap-other-recent",
		WorkspaceID:     other.WorkspaceID,
		SocialAccountID: other.ID,
		Platform:        other.Platform,
		MetricsJSON:     `{"followers":50}`,
		CapturedAt:      recentSnap,
	}).Exec(ctx)
	require.NoError(t, err)

	records, err := prepareAccountDailyReportRows(yt, []platform.AccountDailyReportRow{
		{Date: "2025-11-25", Measurements: youtubeDayMeasurements("2025-11-25", 10, 5, 1, 0, 1, 0, 0)},
	}, now.Add(-time.Hour))
	require.NoError(t, err)
	require.NoError(t, upsertAccountDailyReports(ctx, db, records))

	service := NewService(db, nil)
	service.now = func() time.Time { return now }

	// All-accounts and non-YouTube all-time views must NOT be pulled back to 2025-11-25.
	allOverview, err := service.OverviewWithOptions(ctx, other.WorkspaceID, 0, OverviewOptions{})
	require.NoError(t, err)
	require.Nil(t, allOverview.AccountDailyReport)
	require.False(t, allOverview.RangeStart.Before(recentSnap), "mixed all-time RangeStart must ignore YouTube daily history: got %s", allOverview.RangeStart)

	otherOnly, err := service.OverviewWithOptions(ctx, other.WorkspaceID, 0, OverviewOptions{AccountID: other.ID})
	require.NoError(t, err)
	require.Nil(t, otherOnly.AccountDailyReport)
	require.False(t, otherOnly.RangeStart.Before(recentSnap), "non-YouTube all-time RangeStart must ignore YouTube daily history: got %s", otherOnly.RangeStart)

	// Single-YouTube all-time view clamps RangeStart cleanly to its first daily report date.
	ytOnly, err := service.OverviewWithOptions(ctx, other.WorkspaceID, 0, OverviewOptions{AccountID: yt.ID})
	require.NoError(t, err)
	require.NotNil(t, ytOnly.AccountDailyReport)
	require.Equal(t, "2025-11-25", ytOnly.RangeStart.UTC().Format(time.DateOnly))
}

func TestOverviewUnfilteredExcludesDailyReportWhenInactiveOtherAccountInScope(t *testing.T) {
	t.Parallel()
	db := newAnalyticsTestDB(t)
	ctx := t.Context()
	now := time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC)

	inactive := seedAnalyticsAccount(t, db, "")
	inactive.IsActive = false
	_, err := db.NewUpdate().Model(&inactive).Column("is_active").WherePK().Exec(ctx)
	require.NoError(t, err)

	yt := models.SocialAccount{
		ID:              "yt-only-active",
		WorkspaceID:     inactive.WorkspaceID,
		Platform:        "youtube",
		AccountID:       "UC-ACTIVE",
		AccountUsername: "Creator",
		IsActive:        true,
		AccessTokenEnc:  []byte("fixture"),
	}
	_, err = db.NewInsert().Model(&yt).Exec(ctx)
	require.NoError(t, err)

	post := seedAnalyticsPublication(t, db, inactive.WorkspaceID, "old-post", now.Add(-24*time.Hour))
	rendition := models.Rendition{
		ID:              "rend-inactive",
		PublicationID:   post.ID,
		SocialAccountID: inactive.ID,
		Platform:        inactive.Platform,
		TargetKey:       inactive.ID,
		Status:          models.RenditionStatusPublished,
	}
	_, err = db.NewInsert().Model(&rendition).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.AnalyticsRenditionSnapshot{
		ID:              "snap-inactive",
		WorkspaceID:     inactive.WorkspaceID,
		PublicationID:   post.ID,
		RenditionID:     rendition.ID,
		SocialAccountID: inactive.ID,
		Platform:        inactive.Platform,
		MetricsJSON:     `{"views":42}`,
		CapturedAt:      now.Add(-2 * time.Hour),
	}).Exec(ctx)
	require.NoError(t, err)

	records, err := prepareAccountDailyReportRows(yt, []platform.AccountDailyReportRow{
		{Date: "2026-11-18", Measurements: youtubeDayMeasurements("2026-11-18", 75, 15, 2, 0, 6, 1, 1)},
	}, now.Add(-time.Hour))
	require.NoError(t, err)
	require.NoError(t, upsertAccountDailyReports(ctx, db, records))

	service := NewService(db, nil)
	service.now = func() time.Time { return now }

	// Unfiltered view has inactive non-YouTube account in performance/trends, so daily report must stay nil.
	unfiltered, err := service.OverviewWithOptions(ctx, inactive.WorkspaceID, 7, OverviewOptions{})
	require.NoError(t, err)
	require.Nil(t, unfiltered.AccountDailyReport)

	// Explicitly selecting the single YouTube channel returns its daily report.
	selected, err := service.OverviewWithOptions(ctx, inactive.WorkspaceID, 7, OverviewOptions{AccountID: yt.ID})
	require.NoError(t, err)
	require.NotNil(t, selected.AccountDailyReport)
	require.Equal(t, yt.ID, selected.AccountDailyReport.AccountID)
}

func TestSyncAccountDailyNotFoundKeepsLifetimeSnapshotAndRetrySchedule(t *testing.T) {
	t.Parallel()
	db := newAnalyticsTestDB(t)
	ctx := t.Context()
	now := time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC)

	account := seedAnalyticsAccount(t, db, "")
	account.Platform = "youtube"
	account.GrantedScopes = "https://www.googleapis.com/auth/yt-analytics.readonly"
	_, err := db.NewUpdate().Model(&account).Column("platform", "granted_scopes").WherePK().Exec(ctx)
	require.NoError(t, err)

	adapter := &fakeDailyAnalyticsAdapter{
		fakeAnalyticsAdapter: fakeAnalyticsAdapter{
			support: platform.AnalyticsSupport{
				Account:               true,
				AccountRequiredScopes: []string{"https://www.googleapis.com/auth/yt-analytics.readonly"},
			},
			account: platform.AnalyticsValues{platform.MetricFollowers: 250},
		},
		dailyErr: platform.NewAnalyticsError(platform.AnalyticsStatusNotFound, "report_not_found"),
	}
	service := NewService(db, staticTokenSource{})
	platformtest.Add(&service.Adapters, "youtube", adapter)
	service.SetFeatureGate(alwaysEnabledGate{})
	service.now = func() time.Time { return now }

	require.NoError(t, service.syncAccount(ctx, account.ID))
	require.Equal(t, now.AddDate(0, 0, -366), adapter.lastDailyReq.ReportingPeriodStart)

	var state models.AnalyticsSyncState
	require.NoError(t, db.NewSelect().Model(&state).Where("id = ?", stateID(subjectAccount, account.ID)).Scan(ctx))
	require.Equal(t, string(platform.AnalyticsStatusOK), state.Status)
	require.False(t, state.NextSyncAt.IsZero(), "404 from daily report must not permanently stop account syncs")
}

func TestIndependentLinkedInReports(t *testing.T) {
	ctx := t.Context()
	s, a, _ := historyFixture(t)
	a.Platform = "linkedin"
	_, err := s.db.NewUpdate().Model(&a).Column("platform").WherePK().Exec(ctx)
	require.NoError(t, err)
	now := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }
	adapter := &fakeDailyAnalyticsAdapter{fakeAnalyticsAdapter: fakeAnalyticsAdapter{support: platform.AnalyticsSupport{Account: true}, account: platform.AnalyticsValues{platform.MetricFollowers: 123}}, dailyErr: platform.NewAnalyticsError(platform.AnalyticsStatusFailed, "bad_daily")}
	platformtest.Add(&s.Adapters, "linkedin", adapter)
	require.NoError(t, s.syncAccount(ctx, a.ID))
	var followers int
	require.NoError(t, s.db.NewRaw("SELECT (metrics_json->>'followers')::int FROM analytics_account_snapshots").Scan(ctx, &followers))
	require.Equal(t, 123, followers)
	now = now.Add(24 * time.Hour)
	adapter.dailyErr = nil
	adapter.accountErr = platform.NewAnalyticsError(platform.AnalyticsStatusFailed, "bad_followers")
	start, end := now.Add(-34*time.Hour), now.Add(-10*time.Hour)
	adapter.dailyRows = []platform.AccountDailyReportRow{{Date: "2026-12-10", Measurements: platform.AnalyticsMeasurements{platform.MetricImpressions: {Value: 76, AnalyticsMetricMetadata: platform.AnalyticsMetricMetadata{Unit: platform.AnalyticsMetricUnitCount, Aggregation: platform.AnalyticsMetricAggregationReportingPeriodTotal, PeriodStart: &start, PeriodEnd: &end}}}}}
	require.NoError(t, s.syncAccount(ctx, a.ID))
	var reports []models.AnalyticsAccountDailyReport
	require.NoError(t, s.db.NewSelect().Model(&reports).Scan(ctx))
	require.Len(t, reports, 1)
	require.JSONEq(t, `{"impressions":76}`, reports[0].MetricsJSON)
	now = now.Add(24 * time.Hour)
	adapter.accountErr = platform.NewAnalyticsError(platform.AnalyticsStatusNotFound, "no_followers")
	require.NoError(t, s.syncAccount(ctx, a.ID))
	state, err := s.loadState(ctx, subjectAccount, a.ID)
	require.NoError(t, err)
	require.NotNil(t, state)
	require.True(t, state.NextSyncAt.Equal(now.Add(24*time.Hour)))
}
