package analytics

import (
	"fmt"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

type zoneMeasurement struct {
	at        string
	followers int64
	views     int64
}

// seedZoneWorkspace stores one account and one published rendition whose
// follower and view measurements fall on the given instants.
func seedZoneWorkspace(t *testing.T, timezone string, publishedAt time.Time, measurements []zoneMeasurement) *Service {
	t.Helper()
	db := testdb.New(t)
	ctx := t.Context()
	contentMetadata := `{"views":{"unit":"count","aggregation":"lifetime_total","source":"provider"}}`
	rows := make([]any, 0, 5+2*len(measurements))
	rows = append(rows,
		&models.Organization{ID: "org", Name: "Zones", CreatedByID: "user"},
		&models.Workspace{ID: "ws", OrganizationID: "org", Name: "Zones", Timezone: timezone},
		&models.SocialAccount{ID: "account", WorkspaceID: "ws", Slug: "account", Platform: "test", AccountID: "remote", AccountUsername: "person", AccessTokenEnc: []byte("token"), IsActive: true},
		&models.Publication{ID: "post", WorkspaceID: "ws", CreatedByID: "user", Status: models.PublicationStatusPublished, ActualRunAt: publishedAt, Title: "Launch"},
		&models.Rendition{ID: "rendition", PublicationID: "post", SocialAccountID: "account", Platform: "test", Status: models.RenditionStatusPublished},
	)
	for index, measurement := range measurements {
		at, err := time.Parse(time.RFC3339, measurement.at)
		require.NoError(t, err)
		rows = append(rows,
			&models.AnalyticsAccountSnapshot{ID: fmt.Sprintf("account-%d", index), WorkspaceID: "ws", SocialAccountID: "account", Platform: "test", MetricsJSON: fmt.Sprintf(`{"followers":%d}`, measurement.followers), CapturedAt: at},
			&models.AnalyticsRenditionSnapshot{ID: fmt.Sprintf("rendition-%d", index), WorkspaceID: "ws", PublicationID: "post", RenditionID: "rendition", SocialAccountID: "account", Platform: "test", MetricsJSON: fmt.Sprintf(`{"views":%d}`, measurement.views), MetricMetadataJSON: contentMetadata, CapturedAt: at},
		)
	}
	for _, row := range rows {
		_, err := db.NewInsert().Model(row).Exec(ctx)
		require.NoError(t, err)
	}
	service := NewService(db, nil)
	platformtest.Add(&service.Adapters, "test", &fakeAnalyticsAdapter{support: platform.AnalyticsSupport{Account: true, Content: true}})
	return service
}

func seriesPoints(points []DailyBreakdownPoint) []SeriesPoint {
	result := make([]SeriesPoint, 0, len(points))
	for _, point := range points {
		result = append(result, SeriesPoint{Date: point.Date, Value: point.Value})
	}
	return result
}

func TestOverviewBucketsDaysInTheWorkspaceZoneAcrossDaylightSavingTransitions(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name, zone, from, to string
		measurements         []zoneMeasurement
		followers            []SeriesPoint
		followerChanges      []SeriesPoint
		views                []SeriesPoint
	}{
		{
			// US clocks spring forward on 2026-03-08 at 07:00 UTC.
			name: "new york march", zone: "America/New_York", from: "2026-03-06", to: "2026-03-10",
			measurements: []zoneMeasurement{
				{"2026-03-07T12:00:00Z", 100, 10}, // Mar 7 07:00 EST
				{"2026-03-08T04:30:00Z", 110, 15}, // Mar 7 23:30 EST, already Mar 8 in UTC
				{"2026-03-09T03:30:00Z", 130, 40}, // Mar 8 23:30 EDT, already Mar 9 in UTC
				{"2026-03-09T05:00:00Z", 135, 50}, // Mar 9 01:00 EDT
			},
			followers:       []SeriesPoint{{"2026-03-07", 110}, {"2026-03-08", 130}, {"2026-03-09", 135}},
			followerChanges: []SeriesPoint{{"2026-03-08", 20}, {"2026-03-09", 5}},
			views:           []SeriesPoint{{"2026-03-07", 15}, {"2026-03-08", 25}, {"2026-03-09", 10}},
		},
		{
			// US clocks fall back on 2026-11-01 at 06:00 UTC.
			name: "new york november", zone: "America/New_York", from: "2026-10-30", to: "2026-11-03",
			measurements: []zoneMeasurement{
				{"2026-10-31T12:00:00Z", 200, 5},  // Oct 31 08:00 EDT
				{"2026-11-01T03:30:00Z", 205, 9},  // Oct 31 23:30 EDT, already Nov 1 in UTC
				{"2026-11-02T04:30:00Z", 215, 20}, // Nov 1 23:30 EST, already Nov 2 in UTC
				{"2026-11-02T05:30:00Z", 216, 21}, // Nov 2 00:30 EST
			},
			followers:       []SeriesPoint{{"2026-10-31", 205}, {"2026-11-01", 215}, {"2026-11-02", 216}},
			followerChanges: []SeriesPoint{{"2026-11-01", 10}, {"2026-11-02", 1}},
			views:           []SeriesPoint{{"2026-10-31", 9}, {"2026-11-01", 11}, {"2026-11-02", 1}},
		},
		{
			// Lisbon moves to WEST (UTC+1) on 2026-03-29 at 01:00 UTC.
			name: "lisbon march", zone: "Europe/Lisbon", from: "2026-03-27", to: "2026-03-31",
			measurements: []zoneMeasurement{
				{"2026-03-28T23:30:00Z", 50, 1}, // Mar 28 23:30 WET
				{"2026-03-29T00:30:00Z", 52, 3}, // Mar 29 00:30 WET
				{"2026-03-29T23:30:00Z", 55, 7}, // Mar 30 00:30 WEST, still Mar 29 in UTC
			},
			followers:       []SeriesPoint{{"2026-03-28", 50}, {"2026-03-29", 52}, {"2026-03-30", 55}},
			followerChanges: []SeriesPoint{{"2026-03-29", 2}, {"2026-03-30", 3}},
			views:           []SeriesPoint{{"2026-03-28", 1}, {"2026-03-29", 2}, {"2026-03-30", 4}},
		},
		{
			// Lisbon returns to WET (UTC+0) on 2026-10-25 at 01:00 UTC.
			name: "lisbon october", zone: "Europe/Lisbon", from: "2026-10-23", to: "2026-10-27",
			measurements: []zoneMeasurement{
				{"2026-10-24T22:30:00Z", 70, 2}, // Oct 24 23:30 WEST
				{"2026-10-24T23:30:00Z", 71, 4}, // Oct 25 00:30 WEST, still Oct 24 in UTC
				{"2026-10-25T23:30:00Z", 74, 9}, // Oct 25 23:30 WET
			},
			followers:       []SeriesPoint{{"2026-10-24", 70}, {"2026-10-25", 74}},
			followerChanges: []SeriesPoint{{"2026-10-25", 4}},
			views:           []SeriesPoint{{"2026-10-24", 2}, {"2026-10-25", 7}},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			location, err := time.LoadLocation(tc.zone)
			require.NoError(t, err)
			from, err := time.ParseInLocation(time.DateOnly, tc.from, location)
			require.NoError(t, err)
			service := seedZoneWorkspace(t, tc.zone, from.Add(time.Hour), tc.measurements)
			service.now = func() time.Time { return from.AddDate(0, 1, 0) }

			overview, err := service.OverviewWithOptions(t.Context(), "ws", 30, OverviewOptions{From: tc.from, To: tc.to})
			require.NoError(t, err)
			require.True(t, overview.RangeStart.Equal(from), "custom ranges start at local midnight")
			require.Equal(t, tc.followers, overview.FollowerSeries)
			require.Equal(t, tc.followerChanges, seriesPoints(overview.Trends.Followers))
			require.Equal(t, tc.views, seriesPoints(overview.Trends.Views))

			// The export's daily rows use the same local days as the dashboard,
			// whatever timezone the export renders publish times in.
			prepared, err := service.PrepareExport(t.Context(), "ws", ExportOptions{From: tc.from, To: tc.to, Location: time.UTC})
			require.NoError(t, err)
			dataset := prepared.Dataset()
			require.Equal(t, tc.from, dataset.From)
			require.Equal(t, tc.to, dataset.To)
			dates := make([]string, 0, len(dataset.Daily.Rows))
			for _, row := range dataset.Daily.Rows {
				dates = append(dates, row[0].(string))
			}
			expected := make([]string, 0, len(tc.views))
			for _, point := range tc.views {
				expected = append(expected, point.Date)
			}
			require.Equal(t, expected, dates)
		})
	}
}

func TestOverviewFallsBackToUTCForUnknownWorkspaceZones(t *testing.T) {
	t.Parallel()
	for _, zone := range []string{"", "Mars/Olympus_Mons", "Local"} {
		t.Run(fmt.Sprintf("%q", zone), func(t *testing.T) {
			t.Parallel()
			service := seedZoneWorkspace(t, "UTC", time.Date(2026, 3, 6, 1, 0, 0, 0, time.UTC), []zoneMeasurement{
				{"2026-03-07T23:30:00Z", 10, 1},
				{"2026-03-08T00:30:00Z", 12, 2},
			})
			// Stored zones bypass settings validation in older data.
			_, err := service.db.NewUpdate().Model((*models.Workspace)(nil)).Set("timezone = ?", zone).Where("id = ?", "ws").Exec(t.Context())
			require.NoError(t, err)
			service.now = func() time.Time { return time.Date(2026, 4, 1, 0, 0, 0, 0, time.UTC) }
			overview, err := service.OverviewWithOptions(t.Context(), "ws", 30, OverviewOptions{From: "2026-03-06", To: "2026-03-10"})
			require.NoError(t, err)
			require.Equal(t, []SeriesPoint{{"2026-03-07", 10}, {"2026-03-08", 12}}, overview.FollowerSeries)
		})
	}
}

func TestFollowerSeriesKeepsTheLastCompatibleCountOfEachDay(t *testing.T) {
	t.Parallel()
	service := seedZoneWorkspace(t, "UTC", time.Date(2026, 3, 6, 1, 0, 0, 0, time.UTC), []zoneMeasurement{{"2026-03-07T08:00:00Z", 10, 1}})
	db := service.db
	incompatible := []*models.AnalyticsAccountSnapshot{
		// A later reporting-period value on the same day is not a follower count.
		{ID: "period", WorkspaceID: "ws", SocialAccountID: "account", Platform: "test", MetricsJSON: `{"followers":999}`, MetricMetadataJSON: `{"followers":{"unit":"count","aggregation":"reporting_period_total","source":"provider","period_start":"2026-03-01T00:00:00Z","period_end":"2026-03-07T00:00:00Z"}}`, CapturedAt: time.Date(2026, 3, 7, 9, 0, 0, 0, time.UTC)},
		// Metadata for other metrics only means followers is undescribed.
		{ID: "undescribed", WorkspaceID: "ws", SocialAccountID: "account", Platform: "test", MetricsJSON: `{"followers":888,"posts":3}`, MetricMetadataJSON: `{"posts":{"unit":"count","aggregation":"current_snapshot","source":"provider"}}`, CapturedAt: time.Date(2026, 3, 7, 10, 0, 0, 0, time.UTC)},
		{ID: "text", WorkspaceID: "ws", SocialAccountID: "account", Platform: "test", MetricsJSON: `{"followers":"777"}`, CapturedAt: time.Date(2026, 3, 7, 11, 0, 0, 0, time.UTC)},
	}
	_, err := db.NewInsert().Model(&incompatible).Exec(t.Context())
	require.NoError(t, err)
	explicit := &models.AnalyticsAccountSnapshot{ID: "explicit", WorkspaceID: "ws", SocialAccountID: "account", Platform: "test", MetricsJSON: `{"followers":20}`, MetricMetadataJSON: `{"followers":{"unit":"count","aggregation":"current_snapshot","source":"provider"}}`, CapturedAt: time.Date(2026, 3, 8, 9, 0, 0, 0, time.UTC)}
	_, err = db.NewInsert().Model(explicit).Exec(t.Context())
	require.NoError(t, err)
	service.now = func() time.Time { return time.Date(2026, 4, 1, 0, 0, 0, 0, time.UTC) }
	overview, err := service.OverviewWithOptions(t.Context(), "ws", 30, OverviewOptions{From: "2026-03-06", To: "2026-03-10"})
	require.NoError(t, err)
	require.Equal(t, []SeriesPoint{{"2026-03-07", 10}, {"2026-03-08", 20}}, overview.FollowerSeries)
	require.Equal(t, int64(10), *overview.Accounts[0].FollowerDelta)
}
