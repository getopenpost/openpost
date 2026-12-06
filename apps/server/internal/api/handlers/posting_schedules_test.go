package handlers

import (
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/stretchr/testify/require"
)

func TestPostingScheduleBatchDeleteIsAtomicAndWorkspaceScoped(t *testing.T) {
	t.Parallel()
	srv := newWorkspaceTestServer(t, entitlements.NewSelfHostedService())
	seedWorkspaceUserAndMember(t, srv.db, "user-1", "user@example.com", models.WorkspaceRoleAdmin)
	handler := NewPostingScheduleHandler(srv.db, testAuthenticator{})
	handler.DeleteSchedule(srv.api)
	handler.BatchDeleteSchedules(srv.api)
	ids := make([]string, 0, 7)
	for day := range 7 {
		id := fmt.Sprintf("slot-%d", day)
		ids = append(ids, id)
		_, err := srv.db.NewInsert().Model(&models.PostingSchedule{ID: id, WorkspaceID: "ws-1", UTCHour: 9, DayOfWeek: day, IsActive: true}).Exec(t.Context())
		require.NoError(t, err)
	}
	body := map[string]any{"workspace_id": "ws-1", "ids": ids}
	_, err := srv.db.NewInsert().Model(&models.PostingSchedule{ID: "other-time", WorkspaceID: "ws-1", UTCHour: 18, DayOfWeek: 0, IsActive: true}).Exec(t.Context())
	require.NoError(t, err)
	_, err = srv.db.NewInsert().Model(&models.Workspace{ID: "ws-2", OrganizationID: "org-1", Name: "Other"}).Exec(t.Context())
	require.NoError(t, err)
	_, err = srv.db.NewInsert().Model(&models.PostingSchedule{ID: "foreign-slot", WorkspaceID: "ws-2", UTCHour: 9, DayOfWeek: 0, IsActive: true}).Exec(t.Context())
	require.NoError(t, err)
	foreign := srv.postJSON(t, "/api/v1/posting-schedules/batch-delete", map[string]any{"workspace_id": "ws-1", "ids": []string{ids[0], "foreign-slot"}}, "web-token")
	require.Equal(t, http.StatusForbidden, foreign.Code, foreign.Body.String())
	unauthorized := srv.postJSON(t, "/api/v1/posting-schedules/batch-delete", map[string]any{"workspace_id": "ws-2", "ids": []string{"foreign-slot"}}, "web-token")
	require.Equal(t, http.StatusForbidden, unauthorized.Code, unauthorized.Body.String())
	unchanged, err := srv.db.NewSelect().Model((*models.PostingSchedule)(nil)).Count(t.Context())
	require.NoError(t, err)
	require.EqualValues(t, 9, unchanged)
	_, err = srv.db.NewDelete().Model((*models.PostingSchedule)(nil)).Where("id = ?", "foreign-slot").Exec(t.Context())
	require.NoError(t, err)
	failRowsWith(t, srv.db, "posting_schedules", "BEFORE DELETE", "OLD.id = 'slot-3'", "blocked slot")
	failed := srv.postJSON(t, "/api/v1/posting-schedules/batch-delete", body, "web-token")
	require.Equal(t, http.StatusInternalServerError, failed.Code, failed.Body.String())
	retained, err := srv.db.NewSelect().Model((*models.PostingSchedule)(nil)).Count(t.Context())
	require.NoError(t, err)
	require.EqualValues(t, 8, retained)
	_, err = srv.db.ExecContext(t.Context(), "DROP FUNCTION fail_posting_schedules CASCADE")
	require.NoError(t, err)
	deleted := srv.postJSON(t, "/api/v1/posting-schedules/batch-delete", body, "web-token")
	require.Equal(t, http.StatusOK, deleted.Code, deleted.Body.String())
	count, err := srv.db.NewSelect().Model((*models.PostingSchedule)(nil)).Count(t.Context())
	require.NoError(t, err)
	require.EqualValues(t, 1, count)
	var remaining models.PostingSchedule
	require.NoError(t, srv.db.NewSelect().Model(&remaining).Scan(t.Context()))
	require.Equal(t, "other-time", remaining.ID)
	retry := srv.postJSON(t, "/api/v1/posting-schedules/batch-delete", body, "web-token")
	require.Equal(t, http.StatusOK, retry.Code, retry.Body.String())
}

func TestSuggestedScheduleFillsChosenDaysWithoutDuplicatesAndReplacesOnRequest(t *testing.T) {
	t.Parallel()
	srv := newWorkspaceTestServer(t, entitlements.NewSelfHostedService())
	seedWorkspaceUserAndMember(t, srv.db, "user-1", "user@example.com", models.WorkspaceRoleAdmin)
	handler := NewPostingScheduleHandler(srv.db, testAuthenticator{})
	handler.SuggestSchedule(srv.api)
	slots := func() map[[3]int]int {
		var rows []models.PostingSchedule
		require.NoError(t, srv.db.NewSelect().Model(&rows).Where("workspace_id = ?", "ws-1").Scan(t.Context()))
		counts := map[[3]int]int{}
		for _, row := range rows {
			counts[[3]int{row.DayOfWeek, row.UTCHour, row.UTCMinute}]++
		}
		return counts
	}
	_, err := srv.db.NewInsert().Model(&models.PostingSchedule{ID: "kept", WorkspaceID: "ws-1", UTCHour: 8, DayOfWeek: 1, IsActive: true}).Exec(t.Context())
	require.NoError(t, err)

	weekdays := srv.postJSON(t, "/api/v1/posting-schedules/suggest", map[string]any{"workspace_id": "ws-1", "posts_per_day": 2, "days": []int{5, 1, 2, 3, 4, 1}}, "web-token")
	require.Equal(t, http.StatusOK, weekdays.Code, weekdays.Body.String())
	counts := slots()
	require.Len(t, counts, 10, "two times on each of five weekdays")
	require.Equal(t, 1, counts[[3]int{1, 8, 0}], "an existing time is not duplicated")
	require.Zero(t, counts[[3]int{0, 8, 0}], "Sunday was not chosen")
	require.Zero(t, counts[[3]int{6, 18, 0}], "Saturday was not chosen")

	replaced := srv.postJSON(t, "/api/v1/posting-schedules/suggest", map[string]any{"workspace_id": "ws-1", "posts_per_day": 1, "days": []int{0}, "replace": true}, "web-token")
	require.Equal(t, http.StatusOK, replaced.Code, replaced.Body.String())
	require.Equal(t, map[[3]int]int{{0, 10, 0}: 1}, slots())

	invalid := srv.postJSON(t, "/api/v1/posting-schedules/suggest", map[string]any{"workspace_id": "ws-1", "posts_per_day": 1, "days": []int{7}}, "web-token")
	require.Equal(t, http.StatusBadRequest, invalid.Code, invalid.Body.String())

	_, err = srv.db.NewUpdate().Model((*models.WorkspaceMember)(nil)).Set("role = ?", models.WorkspaceRoleViewer).Where("workspace_id = ? AND user_id = ?", "ws-1", "user-1").Exec(t.Context())
	require.NoError(t, err)
	viewer := srv.postJSON(t, "/api/v1/posting-schedules/suggest", map[string]any{"workspace_id": "ws-1", "posts_per_day": 1, "replace": true}, "web-token")
	require.Equal(t, http.StatusForbidden, viewer.Code, viewer.Body.String())
	require.Len(t, slots(), 1, "a viewer cannot change the posting schedule")
}

// ---------------------------------------------------------------------------
// findNextConfiguredScheduleSlotTime tests
// ---------------------------------------------------------------------------

func TestFindNextConfiguredScheduleSlotTime_WindowBlocksNearbyScheduleWithDelay(t *testing.T) {
	t.Parallel()
	loc := time.UTC
	now := time.Date(2026, time.May, 4, 8, 0, 0, 0, loc)
	schedules := []models.PostingSchedule{
		{ID: "slot-1", DayOfWeek: int(time.Monday), UTCHour: 9, UTCMinute: 0},
		{ID: "slot-2", DayOfWeek: int(time.Monday), UTCHour: 9, UTCMinute: 30},
	}
	scheduledPublications := []models.Publication{
		{ScheduledAt: time.Date(2026, time.May, 4, 9, 10, 0, 0, time.UTC), RandomDelayExplicit: true, RandomDelayMinutes: 5},
	}
	slot, _ := findNextConfiguredScheduleSlotTime(now, loc, schedules, scheduledPublications, 15)
	if slot == nil {
		t.Fatal("expected a slot")
	}
	if slot.ID != "slot-2" {
		t.Fatalf("expected 09:00 blocked by 09:10 with +-15 window, should return slot-2, got %q", slot.ID)
	}
}

func TestFindNextConfiguredScheduleSlotTime_SkipsSlotTheRandomDelayCouldMoveIntoThePast(t *testing.T) {
	t.Parallel()
	loc := time.UTC
	now := time.Date(2026, time.May, 4, 9, 50, 0, 0, loc)
	schedules := []models.PostingSchedule{
		{ID: "ten", DayOfWeek: int(time.Monday), UTCHour: 10, UTCMinute: 0},
		{ID: "two", DayOfWeek: int(time.Monday), UTCHour: 14, UTCMinute: 0},
	}

	slot, when := findNextConfiguredScheduleSlotTime(now, loc, schedules, nil, 15)
	require.NotNil(t, slot)
	require.Equal(t, "two", slot.ID, "10:00 with a 15 minute delay could run at 09:45, before now")
	_, err := resolveFuturePostRunAt(when, 15, now)
	require.NoError(t, err, "the suggested slot must be accepted when scheduled")

	slot, _ = findNextConfiguredScheduleSlotTime(now, loc, schedules, nil, 5)
	require.NotNil(t, slot)
	require.Equal(t, "ten", slot.ID, "10:00 with a 5 minute delay runs no earlier than 09:55")
}

// ---------------------------------------------------------------------------
// postingScheduleResponseForWorkspace test
// ---------------------------------------------------------------------------
