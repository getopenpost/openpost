package handlers

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"sort"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/google/uuid"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

type PostingScheduleHandler struct {
	db   *bun.DB
	auth middleware.Authenticator
}

func NewPostingScheduleHandler(db *bun.DB, authenticator middleware.Authenticator) *PostingScheduleHandler {
	return &PostingScheduleHandler{db: db, auth: authenticator}
}

func (h *PostingScheduleHandler) checkWorkspaceAccess(ctx context.Context, workspaceID, userID string) error {
	allowed, err := workspaceReadAllowed(ctx, h.db, workspaceID, userID)
	if err != nil {
		return huma.Error500InternalServerError(errValidateWorkspaceAccess)
	}
	if !allowed {
		return huma.Error403Forbidden(errWorkspaceAccessDenied)
	}
	return nil
}

func (h *PostingScheduleHandler) checkWorkspaceAdminAccess(ctx context.Context, workspaceID, userID string) error {
	allowed, err := workspaceAdminAllowed(ctx, h.db, workspaceID, userID)
	if err != nil {
		return huma.Error500InternalServerError(errValidateWorkspaceAccess)
	}
	if !allowed {
		return huma.Error403Forbidden("workspace admin role required")
	}
	return nil
}

type PostingScheduleResponse struct {
	ID             string `json:"id" doc:"Schedule ID"`
	WorkspaceID    string `json:"workspace_id" doc:"Workspace ID"`
	UTCHour        int    `json:"utc_hour" doc:"Legacy field name for the workspace-local hour (0-23)"`
	UTCMinute      int    `json:"utc_minute" doc:"Legacy field name for the workspace-local minute (0-59)"`
	DayOfWeek      int    `json:"day_of_week" doc:"Workspace-local day of week (0=Sunday, 6=Saturday)"`
	LocalHour      int    `json:"local_hour" doc:"Hour in workspace local time (0-23)"`
	LocalMinute    int    `json:"local_minute" doc:"Minute in workspace local time (0-59)"`
	LocalDayOfWeek int    `json:"local_day_of_week" doc:"Day of week in workspace local time (0=Sunday, 6=Saturday)"`
	Label          string `json:"label,omitempty" doc:"Display label (e.g., Morning, Lunch)"`
	IsActive       bool   `json:"is_active" doc:"Whether this slot is active"`
	CreatedAt      string `json:"created_at" doc:"Creation time (ISO 8601)"`
}

type ListPostingSchedulesInput struct {
	WorkspaceID string `query:"workspace_id" doc:"Filter by workspace ID"`
}

type ListPostingSchedulesOutput struct {
	Body []PostingScheduleResponse
}

func (h *PostingScheduleHandler) ListSchedules(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "list-posting-schedules",
		Method:      http.MethodGet,
		Path:        "/posting-schedules",
		Summary:     "List posting schedules for a workspace",
		Tags:        []string{tagPostingSchedules},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{403},
	}, func(ctx context.Context, input *ListPostingSchedulesInput) (*ListPostingSchedulesOutput, error) {
		userID := middleware.GetUserID(ctx)

		if err := h.checkWorkspaceAccess(ctx, input.WorkspaceID, userID); err != nil {
			return nil, err
		}

		var workspace models.Workspace
		if err := h.db.NewSelect().Model(&workspace).Where("id = ?", input.WorkspaceID).Scan(ctx); err != nil {
			return nil, huma.Error500InternalServerError("failed to fetch workspace")
		}
		loc, err := time.LoadLocation(workspace.Timezone)
		if err != nil {
			loc = time.UTC
		}

		var schedules []models.PostingSchedule
		query := h.db.NewSelect().
			Model(&schedules).
			Where("workspace_id = ?", input.WorkspaceID)

		query = query.Order("day_of_week ASC", "utc_hour ASC", "utc_minute ASC")

		if err := query.Scan(ctx); err != nil {
			return nil, huma.Error500InternalServerError("failed to fetch schedules")
		}

		resp := make([]PostingScheduleResponse, len(schedules))
		for i, s := range schedules {
			resp[i] = postingScheduleResponseForWorkspace(time.Now(), loc, s)
		}

		return &ListPostingSchedulesOutput{Body: resp}, nil
	})
}

type CreatePostingScheduleInput struct {
	Body struct {
		WorkspaceID    string `json:"workspace_id" doc:"Workspace ID"`
		UTCHour        int    `json:"utc_hour" doc:"Legacy field name for the workspace-local hour (0-23)"`
		UTCMinute      int    `json:"utc_minute" doc:"Legacy field name for the workspace-local minute (0-59)"`
		DayOfWeek      int    `json:"day_of_week" doc:"Workspace-local day of week (0=Sunday, 6=Saturday)"`
		LocalHour      *int   `json:"local_hour,omitempty" doc:"Hour in workspace local time (0-23)"`
		LocalMinute    *int   `json:"local_minute,omitempty" doc:"Minute in workspace local time (0-59)"`
		LocalDayOfWeek *int   `json:"local_day_of_week,omitempty" doc:"Day of week in workspace local time (0=Sunday, 6=Saturday)"`
		Label          string `json:"label,omitempty" doc:"Display label"`
	}
}

type CreatePostingScheduleOutput struct {
	Body PostingScheduleResponse
}

//nolint:gocyclo
func (h *PostingScheduleHandler) CreateSchedule(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "create-posting-schedule",
		Method:      http.MethodPost,
		Path:        "/posting-schedules",
		Summary:     "Create a new posting schedule slot",
		Tags:        []string{tagPostingSchedules},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 403},
	}, func(ctx context.Context, input *CreatePostingScheduleInput) (*CreatePostingScheduleOutput, error) {
		userID := middleware.GetUserID(ctx)

		// Validate inputs
		if input.Body.UTCHour < 0 || input.Body.UTCHour > 23 {
			return nil, huma.Error400BadRequest("utc_hour must be between 0 and 23")
		}
		if input.Body.UTCMinute < 0 || input.Body.UTCMinute > 59 {
			return nil, huma.Error400BadRequest("utc_minute must be between 0 and 59")
		}
		if input.Body.DayOfWeek < 0 || input.Body.DayOfWeek > 6 {
			return nil, huma.Error400BadRequest("day_of_week must be between 0 (Sunday) and 6 (Saturday)")
		}

		if err := h.checkWorkspaceAdminAccess(ctx, input.Body.WorkspaceID, userID); err != nil {
			return nil, err
		}

		var workspace models.Workspace
		if err := h.db.NewSelect().Model(&workspace).Where("id = ?", input.Body.WorkspaceID).Scan(ctx); err != nil {
			return nil, huma.Error500InternalServerError("failed to fetch workspace")
		}
		loc, err := time.LoadLocation(workspace.Timezone)
		if err != nil {
			loc = time.UTC
		}

		utcDayOfWeek := input.Body.DayOfWeek
		utcHour := input.Body.UTCHour
		utcMinute := input.Body.UTCMinute
		if input.Body.LocalDayOfWeek != nil || input.Body.LocalHour != nil || input.Body.LocalMinute != nil {
			if input.Body.LocalDayOfWeek == nil || input.Body.LocalHour == nil || input.Body.LocalMinute == nil {
				return nil, huma.Error400BadRequest("local_day_of_week, local_hour, and local_minute must be provided together")
			}
			if *input.Body.LocalDayOfWeek < 0 || *input.Body.LocalDayOfWeek > 6 {
				return nil, huma.Error400BadRequest("local_day_of_week must be between 0 (Sunday) and 6 (Saturday)")
			}
			if *input.Body.LocalHour < 0 || *input.Body.LocalHour > 23 {
				return nil, huma.Error400BadRequest("local_hour must be between 0 and 23")
			}
			if *input.Body.LocalMinute < 0 || *input.Body.LocalMinute > 59 {
				return nil, huma.Error400BadRequest("local_minute must be between 0 and 59")
			}
			utcDayOfWeek, utcHour, utcMinute = encodeLocalScheduleForStorage(loc, *input.Body.LocalDayOfWeek, *input.Body.LocalHour, *input.Body.LocalMinute)
		}

		schedule := &models.PostingSchedule{
			ID:          uuid.New().String(),
			WorkspaceID: input.Body.WorkspaceID,
			UTCHour:     utcHour,
			UTCMinute:   utcMinute,
			DayOfWeek:   utcDayOfWeek,
			Label:       input.Body.Label,
			IsActive:    true,
			CreatedAt:   time.Now().UTC(),
		}

		if _, err := h.db.NewInsert().Model(schedule).Exec(ctx); err != nil {
			return nil, huma.Error500InternalServerError("failed to create schedule")
		}

		return &CreatePostingScheduleOutput{Body: postingScheduleResponseForWorkspace(time.Now(), loc, *schedule)}, nil
	})
}

type UpdatePostingScheduleInput struct {
	PathID string `path:"id" doc:"Schedule ID"`
	Body   struct {
		UTCHour   *int    `json:"utc_hour,omitempty" doc:"Legacy field name for the workspace-local hour (0-23)"`
		UTCMinute *int    `json:"utc_minute,omitempty" doc:"Legacy field name for the workspace-local minute (0-59)"`
		DayOfWeek *int    `json:"day_of_week,omitempty" doc:"Workspace-local day of week (0=Sunday, 6=Saturday)"`
		Label     *string `json:"label,omitempty" doc:"Display label"`
		IsActive  *bool   `json:"is_active,omitempty" doc:"Whether this slot is active"`
	}
}

type UpdatePostingScheduleOutput struct {
	Body PostingScheduleResponse
}

//nolint:gocyclo
func (h *PostingScheduleHandler) UpdateSchedule(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "update-posting-schedule",
		Method:      http.MethodPatch,
		Path:        "/posting-schedules/{id}",
		Summary:     "Update a posting schedule slot",
		Tags:        []string{tagPostingSchedules},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 403, 404},
	}, func(ctx context.Context, input *UpdatePostingScheduleInput) (*UpdatePostingScheduleOutput, error) {
		userID := middleware.GetUserID(ctx)

		var schedule models.PostingSchedule
		err := h.db.NewSelect().
			Model(&schedule).
			Where("id = ?", input.PathID).
			Scan(ctx)
		if err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return nil, huma.Error404NotFound("schedule not found")
			}
			return nil, huma.Error500InternalServerError("failed to fetch schedule")
		}

		if err := h.checkWorkspaceAdminAccess(ctx, schedule.WorkspaceID, userID); err != nil {
			return nil, err
		}

		// Validate and update fields
		if input.Body.UTCHour != nil {
			if *input.Body.UTCHour < 0 || *input.Body.UTCHour > 23 {
				return nil, huma.Error400BadRequest("utc_hour must be between 0 and 23")
			}
			schedule.UTCHour = *input.Body.UTCHour
		}
		if input.Body.UTCMinute != nil {
			if *input.Body.UTCMinute < 0 || *input.Body.UTCMinute > 59 {
				return nil, huma.Error400BadRequest("utc_minute must be between 0 and 59")
			}
			schedule.UTCMinute = *input.Body.UTCMinute
		}
		if input.Body.DayOfWeek != nil {
			if *input.Body.DayOfWeek < 0 || *input.Body.DayOfWeek > 6 {
				return nil, huma.Error400BadRequest("day_of_week must be between 0 (Sunday) and 6 (Saturday)")
			}
			schedule.DayOfWeek = *input.Body.DayOfWeek
		}
		if input.Body.Label != nil {
			schedule.Label = *input.Body.Label
		}
		if input.Body.IsActive != nil {
			schedule.IsActive = *input.Body.IsActive
		}

		if _, err := h.db.NewUpdate().Model(&schedule).
			Column("utc_hour", "utc_minute", "day_of_week", "label", "is_active").
			Where("id = ?", input.PathID).
			Exec(ctx); err != nil {
			return nil, huma.Error500InternalServerError("failed to update schedule")
		}

		return &UpdatePostingScheduleOutput{Body: postingScheduleResponseFromModel(schedule)}, nil
	})
}

type DeletePostingScheduleInput struct {
	PathID string `path:"id" doc:"Schedule ID"`
}

type DeletePostingScheduleOutput struct {
	Body struct {
		Message string `json:"message" doc:"Success message"`
	}
}

func (h *PostingScheduleHandler) DeleteSchedule(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "delete-posting-schedule",
		Method:      http.MethodDelete,
		Path:        "/posting-schedules/{id}",
		Summary:     "Delete a posting schedule slot",
		Tags:        []string{tagPostingSchedules},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{403, 404},
	}, func(ctx context.Context, input *DeletePostingScheduleInput) (*DeletePostingScheduleOutput, error) {
		userID := middleware.GetUserID(ctx)

		var schedule models.PostingSchedule
		err := h.db.NewSelect().
			Model(&schedule).
			Where("id = ?", input.PathID).
			Scan(ctx)
		if err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return nil, huma.Error404NotFound("schedule not found")
			}
			return nil, huma.Error500InternalServerError("failed to fetch schedule")
		}

		if err := h.checkWorkspaceAdminAccess(ctx, schedule.WorkspaceID, userID); err != nil {
			return nil, err
		}

		if _, err := h.db.NewDelete().Model(&schedule).Where("id = ?", input.PathID).Exec(ctx); err != nil {
			return nil, huma.Error500InternalServerError("failed to delete schedule")
		}

		return &DeletePostingScheduleOutput{Body: struct {
			Message string `json:"message" doc:"Success message"`
		}{Message: "schedule deleted successfully"}}, nil
	})
}

type BatchDeletePostingSchedulesInput struct {
	Body struct {
		WorkspaceID string   `json:"workspace_id" minLength:"1" doc:"Workspace owning the schedule slots"`
		IDs         []string `json:"ids" minItems:"1" maxItems:"7" doc:"Schedule slot IDs from one weekly time row. Missing IDs are ignored for safe retries."`
	}
}

func (h *PostingScheduleHandler) BatchDeleteSchedules(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "batch-delete-posting-schedules",
		Method:      http.MethodPost,
		Path:        "/posting-schedules/batch-delete",
		Summary:     "Atomically delete a weekly posting time row",
		Tags:        []string{tagPostingSchedules},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 403, 500},
	}, func(ctx context.Context, input *BatchDeletePostingSchedulesInput) (*DeletePostingScheduleOutput, error) {
		if err := h.checkWorkspaceAdminAccess(ctx, input.Body.WorkspaceID, middleware.GetUserID(ctx)); err != nil {
			return nil, err
		}
		for _, id := range input.Body.IDs {
			if id == "" {
				return nil, huma.Error400BadRequest("schedule IDs must not be empty")
			}
		}
		err := h.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
			var schedules []models.PostingSchedule
			if err := tx.NewSelect().Model(&schedules).Where("id IN (?)", bun.List(input.Body.IDs)).Scan(ctx); err != nil {
				return err
			}
			for _, schedule := range schedules {
				if schedule.WorkspaceID != input.Body.WorkspaceID {
					return huma.Error403Forbidden(errWorkspaceAccessDenied)
				}
			}
			_, err := tx.NewDelete().Model((*models.PostingSchedule)(nil)).Where("workspace_id = ?", input.Body.WorkspaceID).Where("id IN (?)", bun.List(input.Body.IDs)).Exec(ctx)
			return err
		})
		if err != nil {
			var statusError huma.StatusError
			if errors.As(err, &statusError) {
				return nil, err
			}
			return nil, huma.Error500InternalServerError("failed to delete schedule row")
		}
		return &DeletePostingScheduleOutput{Body: struct {
			Message string `json:"message" doc:"Success message"`
		}{Message: "schedule row deleted successfully"}}, nil
	})
}

type SuggestScheduleInput struct {
	Body struct {
		WorkspaceID string `json:"workspace_id" doc:"Workspace ID"`
		PostsPerDay int    `json:"posts_per_day" doc:"Number of posts per day (1-10)"`
		Days        []int  `json:"days,omitempty" maxItems:"7" doc:"Workspace-local days to fill, 0=Sunday to 6=Saturday. Omit for every day."`
		Replace     bool   `json:"replace,omitempty" doc:"Remove the workspace's current posting times before adding the suggestion. Otherwise existing times are kept and not duplicated."`
	}
}

type SuggestScheduleOutput struct {
	Body struct {
		Schedules []PostingScheduleResponse `json:"schedules" doc:"Created schedule slots"`
		Message   string                    `json:"message" doc:"Message about the result"`
	}
}

type NextAvailableSlotInput struct {
	WorkspaceID string `query:"workspace_id" doc:"Workspace ID"`
}

type NextAvailableSlotOutput struct {
	Body struct {
		Slot     *PostingScheduleResponse `json:"slot,omitempty" doc:"Next available schedule slot"`
		SlotTime string                   `json:"slot_time" doc:"The suggested time in ISO 8601 format"`
		Message  string                   `json:"message" doc:"Message about the result"`
	}
}

type localizedScheduleSlot struct {
	Schedule     models.PostingSchedule
	LocalWeekday int
	LocalHour    int
	LocalMinute  int
}

func localizeScheduleSlot(_ time.Time, _ *time.Location, schedule models.PostingSchedule) localizedScheduleSlot {
	return localizedScheduleSlot{
		Schedule:     schedule,
		LocalWeekday: schedule.DayOfWeek,
		LocalHour:    schedule.UTCHour,
		LocalMinute:  schedule.UTCMinute,
	}
}

func sameMinute(a, b time.Time) bool {
	return a.UTC().Truncate(time.Minute).Equal(b.UTC().Truncate(time.Minute))
}

func postingScheduleResponseFromModel(schedule models.PostingSchedule) PostingScheduleResponse {
	return PostingScheduleResponse{
		ID:          schedule.ID,
		WorkspaceID: schedule.WorkspaceID,
		UTCHour:     schedule.UTCHour,
		UTCMinute:   schedule.UTCMinute,
		DayOfWeek:   schedule.DayOfWeek,
		Label:       schedule.Label,
		IsActive:    schedule.IsActive,
		CreatedAt:   schedule.CreatedAt.Format(time.RFC3339),
	}
}

func postingScheduleResponseForWorkspace(reference time.Time, loc *time.Location, schedule models.PostingSchedule) PostingScheduleResponse {
	resp := postingScheduleResponseFromModel(schedule)
	localized := localizeScheduleSlot(reference, loc, schedule)
	resp.LocalHour = localized.LocalHour
	resp.LocalMinute = localized.LocalMinute
	resp.LocalDayOfWeek = localized.LocalWeekday
	return resp
}

// The column names predate wall-clock schedule semantics. Keep the local values
// unchanged so a 09:00 slot remains at 09:00 when the workspace enters or leaves DST.
func encodeLocalScheduleForStorage(_ *time.Location, localDayOfWeek, localHour, localMinute int) (int, int, int) {
	return localDayOfWeek, localHour, localMinute
}

type scheduleCandidate struct {
	schedule models.PostingSchedule
	when     time.Time
}

func isSlotOccupied(scheduledPublications []models.Publication, slotTime time.Time, workspaceDelayMinutes int) bool {
	for _, publication := range scheduledPublications {
		if sameMinute(publication.ScheduledAt, slotTime) {
			return true
		}
		existingDelay := workspaceDelayMinutes
		if publication.RandomDelayExplicit {
			existingDelay = publication.RandomDelayMinutes
		}
		window := time.Duration(existingDelay+workspaceDelayMinutes) * time.Minute
		if window > 0 && absDuration(publication.ScheduledAt.Sub(slotTime)) < window {
			return true
		}
	}
	return false
}

func absDuration(d time.Duration) time.Duration {
	if d < 0 {
		return -d
	}
	return d
}

func findNextConfiguredScheduleSlotTime(
	now time.Time,
	loc *time.Location,
	schedules []models.PostingSchedule,
	scheduledPublications []models.Publication,
	workspaceDelayMinutes int,
) (*models.PostingSchedule, time.Time) {
	if len(schedules) == 0 {
		return nil, time.Time{}
	}

	localizedSlots := make([]localizedScheduleSlot, 0, len(schedules))
	for _, schedule := range schedules {
		localizedSlots = append(localizedSlots, localizeScheduleSlot(now, loc, schedule))
	}

	for dayOffset := 0; dayOffset < 30; dayOffset++ {
		dayStart := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, loc).AddDate(0, 0, dayOffset)

		candidates := make([]scheduleCandidate, 0)

		for _, slot := range localizedSlots {
			if slot.LocalWeekday != int(dayStart.Weekday()) {
				continue
			}
			slotTime := time.Date(dayStart.Year(), dayStart.Month(), dayStart.Day(), slot.LocalHour, slot.LocalMinute, 0, 0, loc)
			if !slotTime.After(now) {
				continue
			}
			if isSlotOccupied(scheduledPublications, slotTime, workspaceDelayMinutes) {
				continue
			}
			candidates = append(candidates, scheduleCandidate{schedule: slot.Schedule, when: slotTime})
		}

		sort.Slice(candidates, func(i, j int) bool { return candidates[i].when.Before(candidates[j].when) })
		if len(candidates) > 0 {
			return &candidates[0].schedule, candidates[0].when
		}
	}

	return nil, time.Time{}
}

func (h *PostingScheduleHandler) SuggestSchedule(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "suggest-posting-schedule",
		Method:      http.MethodPost,
		Path:        "/posting-schedules/suggest",
		Summary:     "Generate a suggested posting schedule",
		Tags:        []string{tagPostingSchedules},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 403},
	}, func(ctx context.Context, input *SuggestScheduleInput) (*SuggestScheduleOutput, error) {
		userID := middleware.GetUserID(ctx)

		if input.Body.PostsPerDay < 1 || input.Body.PostsPerDay > 10 {
			return nil, huma.Error400BadRequest("posts_per_day must be between 1 and 10")
		}

		days, daysErr := suggestionDays(input.Body.Days)
		if daysErr != nil {
			return nil, daysErr
		}

		if err := h.checkWorkspaceAdminAccess(ctx, input.Body.WorkspaceID, userID); err != nil {
			return nil, err
		}

		// Get workspace timezone
		var workspace models.Workspace
		err := h.db.NewSelect().Model(&workspace).Where("id = ?", input.Body.WorkspaceID).Scan(ctx)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to fetch workspace")
		}

		templates := suggestionTemplates[input.Body.PostsPerDay]
		if templates == nil {
			// Fallback for any value within 1-10 (should not happen due to validation)
			templates = suggestionTemplates[3]
		}

		// Store workspace-local wall-clock times for the chosen days.
		tx, err := h.db.BeginTx(ctx, nil)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to begin transaction")
		}
		defer func() { _ = tx.Rollback() }()

		existing, err := existingScheduleSlots(ctx, tx, input.Body.WorkspaceID, input.Body.Replace)
		if err != nil {
			return nil, err
		}
		schedules := buildSuggestedSchedules(input.Body.WorkspaceID, days, templates, existing)

		for i := range schedules {
			if _, err := tx.NewInsert().Model(&schedules[i]).Exec(ctx); err != nil {
				return nil, huma.Error500InternalServerError("failed to create schedule")
			}
		}

		if err := tx.Commit(); err != nil {
			return nil, huma.Error500InternalServerError("failed to commit transaction")
		}

		resp := make([]PostingScheduleResponse, len(schedules))
		for i, s := range schedules {
			resp[i] = postingScheduleResponseFromModel(s)
		}

		return &SuggestScheduleOutput{Body: struct {
			Schedules []PostingScheduleResponse `json:"schedules" doc:"Created schedule slots"`
			Message   string                    `json:"message" doc:"Message about the result"`
		}{
			Schedules: resp,
			Message:   fmt.Sprintf("Created %d schedule slots (%d per day, %d days a week)", len(schedules), input.Body.PostsPerDay, len(days)),
		}}, nil
	})
}

// suggestionSlot is one suggested posting time in workspace-local wall-clock time.
type suggestionSlot struct {
	Hour   int
	Minute int
	Label  string
}

// suggestionTemplates are the suggested posting times per number of posts a day.
var suggestionTemplates = map[int][]suggestionSlot{
	1:  {{10, 0, postingLabelLateMorning}},
	2:  {{8, 0, postingLabelMorning}, {18, 0, postingLabelEvening}},
	3:  {{8, 0, postingLabelMorning}, {12, 0, postingLabelLunch}, {18, 0, postingLabelEvening}},
	4:  {{8, 0, postingLabelMorning}, {11, 0, postingLabelLateMorning}, {14, 0, postingLabelAfternoon}, {18, 0, postingLabelEvening}},
	5:  {{8, 0, postingLabelMorning}, {11, 0, postingLabelLateMorning}, {14, 0, postingLabelAfternoon}, {17, 0, postingLabelLateAfternoon}, {20, 0, postingLabelNight}},
	6:  {{8, 0, postingLabelMorning}, {10, 0, postingLabelLateMorning}, {12, 0, postingLabelLunch}, {15, 0, postingLabelAfternoon}, {18, 0, postingLabelEvening}, {21, 0, postingLabelNight}},
	7:  {{7, 0, postingLabelEarlyMorning}, {9, 0, postingLabelMorning}, {11, 0, postingLabelLateMorning}, {13, 0, postingLabelLunch}, {15, 0, postingLabelAfternoon}, {18, 0, postingLabelEvening}, {21, 0, postingLabelNight}},
	8:  {{7, 0, postingLabelEarlyMorning}, {9, 0, postingLabelMorning}, {11, 0, postingLabelLateMorning}, {13, 0, postingLabelLunch}, {15, 0, postingLabelAfternoon}, {17, 0, postingLabelLateAfternoon}, {19, 0, postingLabelEvening}, {21, 0, postingLabelNight}},
	9:  {{7, 0, postingLabelEarlyMorning}, {9, 0, postingLabelMorning}, {11, 0, postingLabelLateMorning}, {13, 0, postingLabelLunch}, {14, 0, postingLabelAfternoon}, {16, 0, postingLabelLateAfternoon}, {18, 0, postingLabelEvening}, {20, 0, postingLabelNight}, {22, 0, postingLabelLateNight}},
	10: {{7, 0, postingLabelEarlyMorning}, {9, 0, postingLabelMorning}, {10, 0, postingLabelLateMorning}, {12, 0, postingLabelLunch}, {13, 0, postingLabelAfternoon}, {15, 0, postingLabelLateAfternoon}, {17, 0, postingLabelLateAfternoon}, {18, 0, postingLabelEvening}, {20, 0, postingLabelNight}, {22, 0, postingLabelLateNight}},
}

// existingScheduleSlots clears the workspace schedule when replacing, otherwise
// returns the slots already present so suggestions never duplicate them.
func existingScheduleSlots(ctx context.Context, tx bun.Tx, workspaceID string, replace bool) (map[[3]int]bool, error) {
	existing := map[[3]int]bool{}
	if replace {
		if _, err := tx.NewDelete().Model((*models.PostingSchedule)(nil)).Where("workspace_id = ?", workspaceID).Exec(ctx); err != nil {
			return nil, huma.Error500InternalServerError("failed to replace schedule")
		}
		return existing, nil
	}
	var current []models.PostingSchedule
	if err := tx.NewSelect().Model(&current).Column("day_of_week", "utc_hour", "utc_minute").Where("workspace_id = ?", workspaceID).Scan(ctx); err != nil {
		return nil, huma.Error500InternalServerError("failed to read schedule")
	}
	for _, slot := range current {
		existing[[3]int{slot.DayOfWeek, slot.UTCHour, slot.UTCMinute}] = true
	}
	return existing, nil
}

// buildSuggestedSchedules creates the suggested slots for the chosen days,
// skipping times that already exist.
func buildSuggestedSchedules(workspaceID string, days []int, templates []suggestionSlot, existing map[[3]int]bool) []models.PostingSchedule {
	schedules := make([]models.PostingSchedule, 0, len(templates)*len(days))
	for _, dayOfWeek := range days {
		for _, t := range templates {
			if existing[[3]int{dayOfWeek, t.Hour, t.Minute}] {
				continue
			}
			schedules = append(schedules, models.PostingSchedule{
				ID:          uuid.New().String(),
				WorkspaceID: workspaceID,
				UTCHour:     t.Hour,
				UTCMinute:   t.Minute,
				DayOfWeek:   dayOfWeek,
				Label:       t.Label,
				IsActive:    true,
				CreatedAt:   time.Now().UTC(),
			})
		}
	}
	return schedules
}

// suggestionDays returns the requested weekdays in order, or every day.
func suggestionDays(requested []int) ([]int, error) {
	if len(requested) == 0 {
		return []int{0, 1, 2, 3, 4, 5, 6}, nil
	}
	seen := [7]bool{}
	for _, day := range requested {
		if day < 0 || day > 6 {
			return nil, huma.Error400BadRequest("days must be between 0 (Sunday) and 6 (Saturday)")
		}
		seen[day] = true
	}
	days := []int{}
	for day, chosen := range seen {
		if chosen {
			days = append(days, day)
		}
	}
	return days, nil
}

//nolint:gocyclo
func (h *PostingScheduleHandler) GetNextAvailableSlot(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "get-next-available-slot",
		Method:      http.MethodGet,
		Path:        "/posting-schedules/next-slot",
		Summary:     "Get the next available posting time slot",
		Tags:        []string{tagPostingSchedules},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{403},
	}, func(ctx context.Context, input *NextAvailableSlotInput) (*NextAvailableSlotOutput, error) {
		userID := middleware.GetUserID(ctx)

		if err := h.checkWorkspaceAccess(ctx, input.WorkspaceID, userID); err != nil {
			return nil, err
		}

		// Get workspace timezone
		var workspace models.Workspace
		err := h.db.NewSelect().Model(&workspace).Where("id = ?", input.WorkspaceID).Scan(ctx)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to fetch workspace")
		}

		// Load timezone
		loc, err := time.LoadLocation(workspace.Timezone)
		if err != nil {
			loc = time.UTC
		}

		now := time.Now().In(loc)

		// Query active schedules
		var schedules []models.PostingSchedule
		query := h.db.NewSelect().
			Model(&schedules).
			Where("workspace_id = ?", input.WorkspaceID).
			Where("is_active = ?", true)

		if err := query.Scan(ctx); err != nil {
			return nil, huma.Error500InternalServerError("failed to fetch schedules")
		}

		// A workspace without a posting schedule still has a next slot: the
		// suggested daily times, so a first post can be queued before anyone
		// sets up a schedule.
		suggested := len(schedules) == 0
		if suggested {
			schedules = suggestedPostingSchedules(input.WorkspaceID)
		}

		var scheduledPublications []models.Publication
		publicationQuery := h.db.NewSelect().
			Model(&scheduledPublications).
			Where("workspace_id = ?", input.WorkspaceID).
			Where("status = ?", "scheduled").
			Where("scheduled_at >= ?", now.UTC().Add(-24*time.Hour)).
			Order("scheduled_at ASC")
		if err := publicationQuery.Scan(ctx); err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, huma.Error500InternalServerError("failed to fetch scheduled publications")
		}

		nextSlot, nextSlotTime := findNextConfiguredScheduleSlotTime(now, loc, schedules, scheduledPublications, workspace.RandomDelayMinutes)

		if nextSlotTime.IsZero() {
			return &NextAvailableSlotOutput{Body: struct {
				Slot     *PostingScheduleResponse `json:"slot,omitempty" doc:"Next available schedule slot"`
				SlotTime string                   `json:"slot_time" doc:"The suggested time in ISO 8601 format"`
				Message  string                   `json:"message" doc:"Message about the result"`
			}{
				Slot:     nil,
				SlotTime: "",
				Message:  "No available slots found in the next month",
			}}, nil
		}

		message := "Next available slot found"
		if suggested {
			message = "Suggested slot; this workspace has no posting schedule yet"
		}
		return &NextAvailableSlotOutput{Body: struct {
			Slot     *PostingScheduleResponse `json:"slot,omitempty" doc:"Next available schedule slot"`
			SlotTime string                   `json:"slot_time" doc:"The suggested time in ISO 8601 format"`
			Message  string                   `json:"message" doc:"Message about the result"`
		}{
			Slot: func() *PostingScheduleResponse {
				if nextSlot == nil || suggested {
					return nil
				}
				slot := postingScheduleResponseFromModel(*nextSlot)
				return &slot
			}(),
			SlotTime: nextSlotTime.Format(time.RFC3339),
			Message:  message,
		}}, nil
	})
}

// suggestedPostingTimes are the workspace-local times offered for three posts
// a day, the default the schedule generator suggests.
var suggestedPostingTimes = []struct{ Hour, Minute int }{{8, 0}, {12, 0}, {18, 0}}

// suggestedPostingSchedules is an unsaved weekly schedule at the suggested
// times, used to find a next slot when a workspace has none of its own.
func suggestedPostingSchedules(workspaceID string) []models.PostingSchedule {
	schedules := make([]models.PostingSchedule, 0, len(suggestedPostingTimes)*7)
	for dayOfWeek := 0; dayOfWeek <= 6; dayOfWeek++ {
		for _, slot := range suggestedPostingTimes {
			schedules = append(schedules, models.PostingSchedule{
				WorkspaceID: workspaceID,
				UTCHour:     slot.Hour,
				UTCMinute:   slot.Minute,
				DayOfWeek:   dayOfWeek,
				IsActive:    true,
			})
		}
	}
	return schedules
}
