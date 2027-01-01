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

// Readings are "date: count". A missing date is a day nobody measured.
func followerWeek(t *testing.T, accounts map[string]map[string]int64) Overview {
	t.Helper()
	db := testdb.New(t)
	service := NewService(db, nil)
	rows := []any{
		&models.Organization{ID: "org", Name: "Growth", CreatedByID: "user"},
		&models.Workspace{ID: "ws", OrganizationID: "org", Name: "Growth", Timezone: "UTC"},
	}
	for id, readings := range accounts {
		rows = append(rows, &models.SocialAccount{ID: id, WorkspaceID: "ws", Slug: id, Platform: id, AccountID: id, AccountUsername: id, AccessTokenEnc: []byte("token"), IsActive: true})
		platformtest.Add(&service.Adapters, id, &fakeAnalyticsAdapter{support: platform.AnalyticsSupport{Account: true}})
		for date, followers := range readings {
			day, err := time.Parse(time.DateOnly, date)
			require.NoError(t, err)
			rows = append(rows, &models.AnalyticsAccountSnapshot{ID: id + date, WorkspaceID: "ws", SocialAccountID: id, Platform: id, MetricsJSON: fmt.Sprintf(`{"followers":%d}`, followers), CapturedAt: day.Add(9 * time.Hour)})
		}
	}
	for _, row := range rows {
		_, err := db.NewInsert().Model(row).Exec(t.Context())
		require.NoError(t, err)
	}
	service.now = func() time.Time { return time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC) }
	overview, err := service.OverviewWithOptions(t.Context(), "ws", 7, OverviewOptions{From: "2026-05-08", To: "2026-05-14"})
	require.NoError(t, err)
	return overview
}

func TestFollowerChangesSayWhatAGapCoversAndKeepLosses(t *testing.T) {
	t.Parallel()
	overview := followerWeek(t, map[string]map[string]int64{
		"steady": {
			"2026-04-30": 80, "2026-05-07": 100,
			"2026-05-08": 103, "2026-05-09": 101, // no reading on the 10th and 11th
			"2026-05-12": 113, "2026-05-13": 113,
		},
	})
	item := func(value int64, since string) []DailyBreakdownItem {
		return []DailyBreakdownItem{{AccountID: "steady", Key: "steady", Label: "steady", Platform: "steady", Value: value, Since: since}}
	}
	require.Equal(t, []DailyBreakdownPoint{
		{Date: "2026-05-08", Value: 3, Items: item(3, "")},
		{Date: "2026-05-09", Value: -2, Items: item(-2, "")},
		{Date: "2026-05-12", Value: 12, Items: item(12, "2026-05-09")},
		{Date: "2026-05-13", Value: 0, Items: item(0, "")},
	}, overview.Trends.Followers)

	require.EqualValues(t, 13, *overview.Summary.Followers.Delta)
	require.EqualValues(t, 13, overview.PeriodTotals.Followers.Value)
	require.EqualValues(t, 20, *overview.PeriodTotals.Followers.Previous)
}

func TestAnAccountConnectedMidPeriodIsNotGrowth(t *testing.T) {
	t.Parallel()
	overview := followerWeek(t, map[string]map[string]int64{
		"steady": {"2026-04-30": 80, "2026-05-07": 100, "2026-05-14": 105},
		"joined": {"2026-05-11": 5000, "2026-05-12": 5004},
		"once":   {"2026-05-13": 900},
	})
	require.Equal(t, []SeriesPoint{{"2026-05-12", 4}, {"2026-05-14", 5}}, seriesPoints(overview.Trends.Followers))
	require.EqualValues(t, 9, overview.PeriodTotals.Followers.Value)
	require.Nil(t, overview.PeriodTotals.Followers.Previous, "the period before did not measure every account")
}
