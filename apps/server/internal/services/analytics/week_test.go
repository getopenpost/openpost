package analytics

import (
	"fmt"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

func instant(t *testing.T, value string) time.Time {
	t.Helper()
	at, err := time.Parse(time.RFC3339, value)
	require.NoError(t, err)
	return at
}

func seedSentPosts(t *testing.T, service *Service, moments ...string) {
	t.Helper()
	for index, at := range moments {
		_, err := service.db.NewInsert().Model(&models.Publication{
			ID: fmt.Sprintf("sent-%d", index), WorkspaceID: "ws", CreatedByID: "user",
			Status: models.PublicationStatusPublished, ActualRunAt: instant(t, at),
		}).Exec(t.Context())
		require.NoError(t, err)
	}
}

func TestWeekFollowsTheWorkspaceZoneAndItsFirstDay(t *testing.T) {
	t.Parallel()
	// Clocks in New York move on Sunday Mar 8 at 07:00 UTC. The post goes out
	// that Sunday at 23:30, when UTC already says Monday.
	service := seedZoneWorkspace(t, "America/New_York", instant(t, "2026-03-09T03:30:00Z"), nil)
	service.now = func() time.Time { return instant(t, "2026-03-18T16:00:00Z") }

	week, err := service.Week(t.Context(), "ws", "2026-03-05")
	require.NoError(t, err)
	require.Equal(t, "2026-03-02", week.Start)
	require.Equal(t, "2026-03-08", week.End)
	require.Equal(t, 7, week.Days)
	require.Equal(t, []int64{0, 0, 0, 0, 0, 0, 1}, week.Sent.Daily)
	require.Equal(t, "2026-03-16", week.Latest)
	require.Equal(t, "2026-03-02", week.Earliest)
	require.Nil(t, week.Sent.Previous, "the first week has nothing before it")

	_, err = service.db.NewUpdate().Table("workspaces").Set("week_start = 0").Where("id = 'ws'").Exec(t.Context())
	require.NoError(t, err)
	week, err = service.Week(t.Context(), "ws", "2026-03-08")
	require.NoError(t, err)
	require.Equal(t, "2026-03-08", week.Start)
	require.Equal(t, []int64{1, 0, 0, 0, 0, 0, 0}, week.Sent.Daily)
	require.Equal(t, 1, week.Streak.Weeks)
}

func TestWeekOpensOnTheLastWholeWeekAndComparesAPartialOneFairly(t *testing.T) {
	t.Parallel()
	service := seedZoneWorkspace(t, "Europe/Lisbon", instant(t, "2026-05-04T09:00:00Z"), nil)
	// Wednesday May 20, 12:00 in Lisbon.
	service.now = func() time.Time { return instant(t, "2026-05-20T11:00:00Z") }
	seedSentPosts(t, service,
		"2026-05-11T09:00:00Z", // Monday last week
		"2026-05-13T10:00:00Z", // Wednesday last week, before noon
		"2026-05-13T15:00:00Z", // the same Wednesday, after it
		"2026-05-15T09:00:00Z",
		"2026-05-19T09:00:00Z", // Tuesday this week
	)

	last, err := service.Week(t.Context(), "ws", "")
	require.NoError(t, err)
	require.Equal(t, "2026-05-11", last.Start)
	require.Equal(t, 7, last.Days)
	require.Equal(t, int64(4), last.Sent.Value)
	require.Equal(t, int64(1), *last.Sent.Previous)

	current, err := service.Week(t.Context(), "ws", "2026-05-20")
	require.NoError(t, err)
	require.Equal(t, 3, current.Days)
	require.Equal(t, []int64{0, 1, 0, 0, 0, 0, 0}, current.Sent.Daily)
	require.Equal(t, int64(2), *current.Sent.Previous, "only what had gone out by Wednesday noon")

	for _, date := range []string{"2026-05-25", "20 May", "2026-02-30", "0001-01-01"} {
		_, err := service.Week(t.Context(), "ws", date)
		require.ErrorIs(t, err, ErrInvalidWeek, date)
	}
}

func TestWeekLeavesOutWhatWasNotMeasured(t *testing.T) {
	t.Parallel()
	service := seedZoneWorkspace(t, "UTC", instant(t, "2026-05-12T09:00:00Z"), nil)
	service.now = func() time.Time { return instant(t, "2026-05-20T11:00:00Z") }

	week, err := service.Week(t.Context(), "ws", "")
	require.NoError(t, err)
	require.Equal(t, int64(1), week.Sent.Value)
	require.Nil(t, week.Seen)
	require.Nil(t, week.Best)
	require.Nil(t, week.Growth)
	require.Nil(t, week.Answered)

	_, err = service.db.NewInsert().Model(&models.EngagementItem{
		ID: "comment", WorkspaceID: "ws", SocialAccountID: "account", Platform: "test", RemoteID: "comment", LastSeenAt: instant(t, "2026-05-12T10:00:00Z"),
		CreatedAt: instant(t, "2026-05-12T10:00:00Z"), RepliedAt: instant(t, "2026-05-13T10:00:00Z"),
	}).Exec(t.Context())
	require.NoError(t, err)
	week, err = service.Week(t.Context(), "ws", "")
	require.NoError(t, err)
	require.Equal(t, []int64{0, 0, 1, 0, 0, 0, 0}, week.Answered.Daily)
}

func TestWeekCountsWhatItGainedNotWhatWasThereBefore(t *testing.T) {
	t.Parallel()
	service := seedZoneWorkspace(t, "UTC", instant(t, "2026-04-27T09:00:00Z"), []zoneMeasurement{
		{"2026-05-02T09:00:00Z", 100, 40},
		{"2026-05-08T09:00:00Z", 104, 100}, // the week before: 4 followers, 60 views
		{"2026-05-12T09:00:00Z", 110, 250},
		{"2026-05-17T09:00:00Z", 125, 400}, // this week: 21 followers, 300 views
		{"2026-05-19T09:00:00Z", 190, 900}, // after it
	})
	service.now = func() time.Time { return instant(t, "2026-05-20T11:00:00Z") }

	week, err := service.Week(t.Context(), "ws", "2026-05-11")
	require.NoError(t, err)
	require.Equal(t, int64(300), week.Seen.Value)
	require.Equal(t, []int64{0, 150, 0, 0, 0, 0, 150}, week.Seen.Daily)
	require.Equal(t, int64(60), *week.Seen.Previous)
	require.Equal(t, "post", week.Best.PublicationID)
	require.Equal(t, "rendition", week.Best.RenditionID)
	require.Equal(t, "Launch", week.Best.Title)
	require.Equal(t, int64(300), week.Best.Gained)
	require.Equal(t, int64(21), week.Growth.Gained)
	require.Len(t, week.Growth.Networks, 1)
	require.Equal(t, int64(125), week.Growth.Networks[0].Followers)
	require.Equal(t, int64(4), *week.Growth.Networks[0].Previous)
	require.Zero(t, week.Sent.Value, "a quiet week can still gain")

	// The first measured week has gains but nothing to compare them with.
	week, err = service.Week(t.Context(), "ws", "2026-05-04")
	require.NoError(t, err)
	require.Equal(t, int64(60), week.Seen.Value)
	require.Nil(t, week.Seen.Previous)
	require.Nil(t, week.Growth.Networks[0].Previous)
}

func TestWeekStreakSurvivesAnUnfinishedWeekButNotAnEmptyOne(t *testing.T) {
	t.Parallel()
	service := seedZoneWorkspace(t, "UTC", instant(t, "2026-03-30T09:00:00Z"), nil)
	service.now = func() time.Time { return instant(t, "2026-05-20T11:00:00Z") }
	// Weeks from Mar 30, Apr 6 and Apr 13, a gap, then Apr 27, May 4 and May 11.
	seedSentPosts(t, service, "2026-04-07T09:00:00Z", "2026-04-14T09:00:00Z",
		"2026-04-28T09:00:00Z", "2026-05-05T09:00:00Z", "2026-05-06T09:00:00Z", "2026-05-17T23:00:00Z")

	for date, want := range map[string]WeekStreak{
		"2026-05-20": {Weeks: 3, Longest: 3, Recent: []int64{0, 0, 0, 0, 1, 1, 1, 0, 1, 2, 1, 0}},
		"2026-05-04": {Weeks: 2, Longest: 3, Recent: []int64{0, 0, 0, 0, 0, 0, 1, 1, 1, 0, 1, 2}},
		"2026-04-20": {Weeks: 0, Longest: 3, Recent: []int64{0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 0}},
	} {
		week, err := service.Week(t.Context(), "ws", date)
		require.NoError(t, err)
		require.Equal(t, want, week.Streak, date)
	}
}
