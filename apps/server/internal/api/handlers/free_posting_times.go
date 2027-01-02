package handlers

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"slices"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

const (
	nextSlotSearchDays      = 30
	freePostingTimesMaxDays = 62
)

// timeHoldingStatuses are the posts whose saved date keeps others away from it.
// A planned draft holds its minute; a published post no longer needs its own.
var timeHoldingStatuses = []string{
	models.PublicationStatusDraft,
	models.PublicationStatusReady,
	models.PublicationStatusScheduled,
	models.PublicationStatusPublishing,
}

type scheduleCandidate struct {
	schedule models.PostingSchedule
	when     time.Time
}

// postingPlan is what decides which posting times of a workspace are free.
type postingPlan struct {
	loc          *time.Location
	schedules    []models.PostingSchedule
	suggested    bool
	publications []models.Publication
	delayMinutes int
}

// loadPostingPlan reads the active schedule and the posts that can hold a slot
// on the requested workspace-local days, inclusive.
func loadPostingPlan(ctx context.Context, db bun.IDB, workspaceID string, first, last time.Time, loc *time.Location, delayMinutes int) (postingPlan, error) {
	plan := postingPlan{loc: loc, delayMinutes: max(delayMinutes, 0)}
	if err := db.NewSelect().
		Model(&plan.schedules).
		Where("workspace_id = ?", workspaceID).
		Where("is_active = ?", true).
		Scan(ctx); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return plan, errors.New("failed to fetch schedules")
	}
	plan.suggested = len(plan.schedules) == 0
	if plan.suggested {
		plan.schedules = suggestedPostingSchedules(workspaceID)
	}
	// Match freeOn's calendar dates across clock changes. Both posts can
	// move by up to an hour, including across either midnight.
	const margin = 2 * time.Hour
	start := time.Date(first.Year(), first.Month(), first.Day(), 0, 0, 0, 0, loc)
	end := time.Date(last.Year(), last.Month(), last.Day()+1, 0, 0, 0, 0, loc)
	if err := db.NewSelect().
		Model(&plan.publications).
		Column("id", "scheduled_at", "random_delay_explicit", "random_delay_minutes").
		Where("workspace_id = ?", workspaceID).
		Where("status IN (?)", bun.List(timeHoldingStatuses)).
		Where("scheduled_at >= ? AND scheduled_at < ?", start.Add(-margin), end.Add(margin)).
		Scan(ctx); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return plan, errors.New("failed to fetch scheduled publications")
	}
	return plan, nil
}

// freeOn returns the posting times of one local day that are still ahead and
// that no post holds, earliest first. Only the date of day counts. A time the clock change skips does not
// exist that day, and a repeated one is offered once.
func (plan postingPlan) freeOn(day, now time.Time) []scheduleCandidate {
	free := make([]scheduleCandidate, 0)
	for _, schedule := range plan.schedules {
		if schedule.DayOfWeek != int(day.Weekday()) {
			continue
		}
		when := time.Date(day.Year(), day.Month(), day.Day(), schedule.UTCHour, schedule.UTCMinute, 0, 0, plan.loc)
		if when.Hour() != schedule.UTCHour || when.Minute() != schedule.UTCMinute {
			continue
		}
		// Scheduling rejects a slot whose random delay could run it before now.
		if !when.Add(-time.Duration(plan.delayMinutes) * time.Minute).After(now) {
			continue
		}
		if isSlotOccupied(plan.publications, when, plan.delayMinutes) {
			continue
		}
		free = append(free, scheduleCandidate{schedule: schedule, when: when})
	}
	slices.SortStableFunc(free, func(a, b scheduleCandidate) int { return a.when.Compare(b.when) })
	return slices.CompactFunc(free, func(a, b scheduleCandidate) bool { return a.when.Equal(b.when) })
}

// next returns the first free posting time in the coming month.
func (plan postingPlan) next(now time.Time) (*models.PostingSchedule, time.Time) {
	local := now.In(plan.loc)
	today := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, time.UTC)
	for offset := range nextSlotSearchDays {
		if free := plan.freeOn(today.AddDate(0, 0, offset), now); len(free) > 0 {
			return &free[0].schedule, free[0].when
		}
	}
	return nil, time.Time{}
}

func isSlotOccupied(publications []models.Publication, slotTime time.Time, delayMinutes int) bool {
	for _, publication := range publications {
		if sameMinute(publication.ScheduledAt, slotTime) {
			return true
		}
		existingDelay := delayMinutes
		if publication.RandomDelayExplicit {
			existingDelay = publication.RandomDelayMinutes
		}
		window := time.Duration(existingDelay+delayMinutes) * time.Minute
		if window > 0 && absDuration(publication.ScheduledAt.Sub(slotTime)) < window {
			return true
		}
	}
	return false
}

type ListFreePostingTimesInput struct {
	WorkspaceID        string `query:"workspace_id" required:"true" doc:"Workspace ID"`
	From               string `query:"from" required:"true" format:"date" doc:"First workspace-local day (YYYY-MM-DD)"`
	To                 string `query:"to" required:"true" format:"date" doc:"Last workspace-local day, included. At most 62 days after the first"`
	PublicationID      string `query:"publication_id" doc:"The post being placed. Its own saved time counts as free"`
	RandomDelayMinutes int    `query:"random_delay_minutes" default:"-1" minimum:"-1" maximum:"60" doc:"Random delay the post will use, in minutes (±N). -1 uses the Workspace setting"`
}

type FreePostingTime struct {
	At   string `json:"at" format:"date-time" doc:"The instant, in UTC"`
	Date string `json:"date" format:"date" doc:"Workspace-local day"`
	Time string `json:"time" doc:"Workspace-local clock time (HH:MM)"`
}

type ListFreePostingTimesOutput struct {
	Body struct {
		Timezone string            `json:"timezone" doc:"IANA time zone of the local days and times"`
		Times    []FreePostingTime `json:"times" doc:"Free posting times, earliest first"`
	}
}

// ListFreeTimes is the one answer to "which posting times can a post still
// take". Every surface that offers a time reads it.
func (h *PostingScheduleHandler) ListFreeTimes(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "list-free-posting-times",
		Method:      http.MethodGet,
		Path:        "/posting-schedules/free-times",
		Summary:     "List posting times that no post holds yet",
		Tags:        []string{tagPostingSchedules},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 403},
	}, func(ctx context.Context, input *ListFreePostingTimesInput) (*ListFreePostingTimesOutput, error) {
		if err := requireWorkspaceLevel(ctx, h.db, input.WorkspaceID, middleware.GetUserID(ctx), workspaceaccess.LevelRead); err != nil {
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
		from, fromErr := time.Parse(time.DateOnly, input.From)
		to, toErr := time.Parse(time.DateOnly, input.To)
		if fromErr != nil || toErr != nil {
			return nil, huma.Error400BadRequest("Use the format YYYY-MM-DD for from and to.")
		}
		if to.Before(from) || to.After(from.AddDate(0, 0, freePostingTimesMaxDays)) {
			return nil, huma.Error400BadRequest("Pick an end day on or after the first, at most 62 days later.")
		}
		delay := input.RandomDelayMinutes
		if delay < 0 {
			delay = workspace.RandomDelayMinutes
		}
		plan, err := loadPostingPlan(ctx, h.db, workspace.ID, from, to, loc, delay)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load posting schedule", err)
		}
		if input.PublicationID != "" {
			plan.publications = slices.DeleteFunc(plan.publications, func(publication models.Publication) bool {
				return publication.ID == input.PublicationID
			})
		}

		output := &ListFreePostingTimesOutput{}
		output.Body.Timezone = loc.String()
		output.Body.Times = []FreePostingTime{}
		now := time.Now()
		for day := from; !day.After(to); day = day.AddDate(0, 0, 1) {
			for _, free := range plan.freeOn(day, now) {
				output.Body.Times = append(output.Body.Times, FreePostingTime{
					At:   free.when.UTC().Format(time.RFC3339),
					Date: free.when.Format(time.DateOnly),
					Time: free.when.Format("15:04"),
				})
			}
		}
		return output, nil
	})
}
