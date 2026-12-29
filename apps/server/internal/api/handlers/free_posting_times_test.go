package handlers

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func clockTimes(free []scheduleCandidate) []string {
	times := make([]string, 0, len(free))
	for _, candidate := range free {
		times = append(times, candidate.when.Format("15:04"))
	}
	return times
}

func TestPostingPlanBoundsTheCalendarReadAndKeepsAdjacentDelays(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	seedFKWorkspace(t, db, "studio", "", "author")
	loc, err := time.LoadLocation("America/New_York")
	require.NoError(t, err)
	start := time.Date(2029, time.November, 4, 0, 0, 0, 0, loc)
	end := start.AddDate(0, 0, 1)
	for id, at := range map[string]time.Time{
		"before": start.Add(-30 * time.Minute), "after": end.Add(30 * time.Minute),
		"distant": end.AddDate(2, 0, 0),
	} {
		_, err = db.NewInsert().Model(&models.Publication{
			ID: id, WorkspaceID: "studio", CreatedByID: "author", ContentProfile: models.ContentProfileShortText,
			Status: models.PublicationStatusScheduled, ScheduledAt: at, CreatedAt: start, UpdatedAt: start,
		}).Exec(t.Context())
		require.NoError(t, err)
	}
	plan, err := loadPostingPlan(t.Context(), db, "studio", start, start, loc, 60)
	require.NoError(t, err)
	require.Len(t, plan.publications, 2)
	require.True(t, isSlotOccupied(plan.publications, start, 60))
	require.True(t, isSlotOccupied(plan.publications, end.Add(-time.Minute), 60))
}

func TestFreePostingTimesSkipAClockTimeThatDoesNotExist(t *testing.T) {
	t.Parallel()
	loc, err := time.LoadLocation("America/New_York")
	require.NoError(t, err)
	sunday := int(time.Sunday)
	plan := postingPlan{loc: loc, schedules: []models.PostingSchedule{
		{DayOfWeek: sunday, UTCHour: 9}, {DayOfWeek: sunday, UTCHour: 2, UTCMinute: 30}, {DayOfWeek: sunday, UTCHour: 9},
	}}
	now := time.Date(2026, time.March, 1, 0, 0, 0, 0, time.UTC)
	require.Equal(t, []string{"09:00"}, clockTimes(plan.freeOn(time.Date(2026, time.March, 8, 0, 0, 0, 0, time.UTC), now)), "02:30 is skipped when the clocks change")
	require.Equal(t, []string{"02:30", "09:00"}, clockTimes(plan.freeOn(time.Date(2026, time.March, 15, 0, 0, 0, 0, time.UTC), now)))
}

func TestFreePostingTimesFollowTheScheduleAndEveryPostThatHoldsATime(t *testing.T) {
	t.Parallel()
	srv := newWorkspaceTestServer(t, entitlements.NewSelfHostedService())
	seedWorkspaceUserAndMember(t, srv.db, "user-1", "user@example.com", models.WorkspaceRoleAdmin)
	_, err := srv.db.NewUpdate().Model((*models.Workspace)(nil)).Set("timezone = ?", "America/New_York").Where("id = ?", "ws-1").Exec(t.Context())
	require.NoError(t, err)
	NewPostingScheduleHandler(srv.db, testAuthenticator{}).ListFreeTimes(srv.api)

	// Tuesday 2 January 2029; New York is five hours behind UTC.
	for id, post := range map[string]struct {
		status string
		at     time.Time
	}{
		"scheduled": {models.PublicationStatusScheduled, time.Date(2029, 1, 2, 13, 0, 0, 0, time.UTC)},
		"planned":   {models.PublicationStatusDraft, time.Date(2029, 1, 2, 17, 0, 0, 0, time.UTC)},
		"sent":      {models.PublicationStatusPublished, time.Date(2029, 1, 2, 23, 0, 0, 0, time.UTC)},
	} {
		_, err := srv.db.NewInsert().Model(&models.Publication{
			ID: id, WorkspaceID: "ws-1", CreatedByID: "user-1", ContentProfile: models.ContentProfileShortText,
			Status: post.status, ScheduledAt: post.at, CreatedAt: time.Now(), UpdatedAt: time.Now(),
		}).Exec(t.Context())
		require.NoError(t, err)
	}

	read := func(query string) []FreePostingTime {
		t.Helper()
		response := srv.getJSON(t, "/api/v1/posting-schedules/free-times?workspace_id=ws-1&"+query, "web-token")
		require.Equal(t, http.StatusOK, response.Code, response.Body.String())
		var body struct {
			Timezone string            `json:"timezone"`
			Times    []FreePostingTime `json:"times"`
		}
		require.NoError(t, json.Unmarshal(response.Body.Bytes(), &body))
		require.Equal(t, "America/New_York", body.Timezone)
		return body.Times
	}

	require.Equal(t, []FreePostingTime{
		{At: "2029-01-02T23:00:00Z", Date: "2029-01-02", Time: "18:00"},
		{At: "2029-01-03T13:00:00Z", Date: "2029-01-03", Time: "08:00"},
		{At: "2029-01-03T17:00:00Z", Date: "2029-01-03", Time: "12:00"},
		{At: "2029-01-03T23:00:00Z", Date: "2029-01-03", Time: "18:00"},
	}, read("from=2029-01-02&to=2029-01-03"), "the suggested times without the two that are held")
	require.Equal(t, "12:00", read("from=2029-01-02&to=2029-01-02&publication_id=planned")[0].Time, "a post may keep its own time")
	require.Empty(t, read("from=2020-01-01&to=2020-01-07"), "nothing in the past is free")

	response := srv.getJSON(t, "/api/v1/posting-schedules/free-times?workspace_id=ws-1&from=2029-01-02&to=2029-06-01", "web-token")
	require.Equal(t, http.StatusBadRequest, response.Code, response.Body.String())
}

func TestScheduledListFollowsTheOrderPostsGoOut(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	seedFKWorkspace(t, db, "studio", "", "author")
	day := time.Date(2026, time.December, 15, 9, 0, 0, 0, time.UTC)
	for index, post := range []struct {
		id string
		at time.Time
	}{{"last", day.AddDate(0, 0, 3)}, {"tie-b", day}, {"first", day.Add(-time.Hour)}, {"tie-a", day}, {"third", day.AddDate(0, 0, 1)}} {
		created := day.AddDate(0, -1, index)
		_, err := db.NewInsert().Model(&models.Publication{
			ID: post.id, WorkspaceID: "studio", CreatedByID: "author", ContentProfile: models.ContentProfileShortText,
			Status: models.PublicationStatusScheduled, ScheduledAt: post.at, CreatedAt: created, UpdatedAt: created,
		}).Exec(t.Context())
		require.NoError(t, err)
	}
	handler := &PublicationHandler{db: db}
	input := &ListPublicationsInput{WorkspaceID: "studio", ActivityBucket: "scheduled", Limit: 2}
	order := []string{}
	for {
		page, err := handler.listPublicationsPage(t.Context(), input, "")
		require.NoError(t, err)
		for _, post := range page.Body {
			order = append(order, post.ID)
		}
		if !page.HasMore {
			break
		}
		require.NotEmpty(t, page.NextCursor)
		require.Less(t, len(order), 10)
		input.Cursor = page.NextCursor
	}
	require.Equal(t, []string{"first", "tie-a", "tie-b", "third", "last"}, order)
}

func TestPublicationValidationError_LeadsWithTheReason(t *testing.T) {
	err := publicationValidationError([]capabilities.ValidationIssue{
		{Severity: "error", Provider: "bluesky", Message: "Text is 12 characters over the limit of 300"},
		{Severity: "warning", Provider: "x", Message: "Links shorten"},
	})
	require.ErrorIs(t, err, errPublicationValidationBlocked)
	require.Equal(t, "Bluesky: Text is 12 characters over the limit of 300", err.Error())
}

func TestPublicationValidationError_ReadsAsSentences(t *testing.T) {
	err := publicationValidationError([]capabilities.ValidationIssue{
		{Severity: "error", Provider: "discord", Message: "Reconnect it or remove it from the post."},
		{Severity: "error", Provider: "threads", Message: "Text is too long"},
		{Severity: "error", Provider: "x", Message: "Text is too long"},
	})
	require.Equal(t, "Discord: Reconnect it or remove it from the post. Threads, X: Text is too long.", err.Error())
}
