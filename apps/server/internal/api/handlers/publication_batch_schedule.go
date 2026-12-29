package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/idempotency"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/services/publicationauth"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

type BatchSchedulePreviewInput struct {
	Body struct {
		WorkspaceID    string   `json:"workspace_id" minLength:"1"`
		PublicationIDs []string `json:"publication_ids" minItems:"1" maxItems:"20" uniqueItems:"true"`
		StartDate      string   `json:"start_date" format:"date"`
		EndDate        string   `json:"end_date" format:"date"`
		Hour           int      `json:"hour" minimum:"0" maximum:"23"`
		Minute         int      `json:"minute" minimum:"0" maximum:"59"`
		IntervalDays   int      `json:"interval_days" minimum:"1" maximum:"30"`
		UseSlots       bool     `json:"use_slots"`
	}
}
type BatchScheduleItem struct {
	PublicationID    string `json:"publication_id"`
	ExpectedRevision int    `json:"expected_revision"`
	Title            string `json:"title,omitempty"`
	ScheduledAt      string `json:"scheduled_at,omitempty"`
	Preserved        bool   `json:"preserved"`
	Error            string `json:"error,omitempty"`
}
type BatchSchedulePreviewOutput struct {
	Body struct {
		Timezone string              `json:"timezone"`
		Items    []BatchScheduleItem `json:"items"`
	}
}
type BatchScheduleConfirmInput struct {
	Body struct {
		WorkspaceID string              `json:"workspace_id" minLength:"1"`
		BatchID     string              `json:"batch_id" minLength:"1" maxLength:"100"`
		Items       []BatchScheduleItem `json:"items" minItems:"1" maxItems:"20"`
	}
}
type BatchScheduleOutcome struct {
	PublicationID string `json:"publication_id"`
	State         string `json:"state" enum:"scheduled,failed"`
	Error         string `json:"error,omitempty"`
}
type BatchScheduleConfirmOutput struct{ Body []BatchScheduleOutcome }

func (h *PublicationHandler) registerBatchScheduling(api huma.API) {
	huma.Register(api, huma.Operation{OperationID: "preview-batch-schedule", Method: http.MethodPost, Path: "/publications/batch-schedule/preview", Summary: "Preview exact dates for selected drafts without queuing them", Tags: []string{tagPublications}, MaxBodyBytes: 32768, Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)}}, h.previewBatchSchedule)
	huma.Register(api, huma.Operation{OperationID: "confirm-batch-schedule", Method: http.MethodPost, Path: "/publications/batch-schedule/confirm", Summary: "Schedule selected dates with independently replayable post receipts", Tags: []string{tagPublications}, MaxBodyBytes: 65536, Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)}}, h.confirmBatchSchedule)
}

func (h *PublicationHandler) previewBatchSchedule(ctx context.Context, input *BatchSchedulePreviewInput) (*BatchSchedulePreviewOutput, error) {
	userID := middleware.GetUserID(ctx)
	if err := requireWorkspaceLevel(ctx, h.db, input.Body.WorkspaceID, userID, workspaceaccess.LevelEdit); err != nil {
		return nil, err
	}
	var workspace models.Workspace
	if err := h.db.NewSelect().Model(&workspace).Where("id = ?", input.Body.WorkspaceID).Scan(ctx); err != nil {
		return nil, huma.Error500InternalServerError("failed to load workspace")
	}
	loc, err := time.LoadLocation(workspace.Timezone)
	if err != nil {
		return nil, huma.Error400BadRequest("Set the workspace's time zone before you plan posts.")
	}
	start, err := time.ParseInLocation(time.DateOnly, input.Body.StartDate, loc)
	if err != nil {
		return nil, huma.Error400BadRequest("The start date is not valid. Use the format YYYY-MM-DD.")
	}
	end, err := time.ParseInLocation(time.DateOnly, input.Body.EndDate, loc)
	if err != nil || end.Before(start) || end.Sub(start) > 366*24*time.Hour {
		return nil, huma.Error400BadRequest("Pick an end date on or after the start date, within one year.")
	}
	var slots []models.PostingSchedule
	if input.Body.UseSlots {
		if err := h.db.NewSelect().Model(&slots).Where("workspace_id = ? AND is_active = ?", workspace.ID, true).Order("utc_hour", "utc_minute").Scan(ctx); err != nil {
			return nil, huma.Error500InternalServerError("failed to load posting schedules")
		}
	}
	dates := batchScheduleDates(start, end, input.Body.Hour, input.Body.Minute, input.Body.IntervalDays, input.Body.UseSlots, slots, time.Now())
	output := &BatchSchedulePreviewOutput{}
	output.Body.Timezone = workspace.Timezone
	output.Body.Items = make([]BatchScheduleItem, 0, len(input.Body.PublicationIDs))
	selection := batchScheduleSelection{dates: dates, reserved: map[int64]bool{}, seriesDates: map[string][]time.Time{}, plannedMonthly: map[string]int64{}, start: input.Body.StartDate, end: input.Body.EndDate, location: loc}
	for _, id := range input.Body.PublicationIDs {
		post, err := h.loadPublicationForEdit(ctx, id, userID)
		if err != nil {
			return nil, err
		}
		if post.WorkspaceID != workspace.ID {
			return nil, huma.Error403Forbidden("all selected posts must belong to this workspace")
		}
		item, err := h.previewBatchScheduleItem(ctx, post, userID, &selection)
		if err != nil {
			return nil, err
		}
		output.Body.Items = append(output.Body.Items, item)
	}
	return output, nil
}

type batchScheduleSelection struct {
	dates          []time.Time
	held           map[time.Time]bool
	heldSeries     map[batchSeriesDay]bool
	reserved       map[int64]bool
	seriesDates    map[string][]time.Time
	plannedMonthly map[string]int64
	start, end     string
	location       *time.Location
}

type batchSeriesDay struct {
	series string
	day    string
}

// Only undated posts use this lookup. Read the preview window once, including
// the whole first and last local days for series conflicts. Confirmation still
// rechecks the chosen date under the workspace lock.
func (s *batchScheduleSelection) loadHeldTimes(ctx context.Context, db bun.IDB, workspaceID string) error {
	midnight := func(at time.Time) time.Time {
		at = at.In(s.location)
		return time.Date(at.Year(), at.Month(), at.Day(), 0, 0, 0, 0, s.location)
	}
	start := midnight(s.dates[0])
	end := midnight(s.dates[len(s.dates)-1]).AddDate(0, 0, 1)
	rows, err := db.NewSelect().Model((*models.Publication)(nil)).
		Column("scheduled_at", "status").
		ColumnExpr(`CASE WHEN jsonb_typeof(metadata_json #> '{series,build_id}') = 'string'
			THEN metadata_json #>> '{series,build_id}' ELSE '' END`).
		Where("workspace_id = ? AND scheduled_at >= ? AND scheduled_at < ?", workspaceID, start, end).
		Rows(ctx)
	if err != nil {
		return err
	}
	defer rows.Close()
	s.held = make(map[time.Time]bool)
	s.heldSeries = make(map[batchSeriesDay]bool)
	for rows.Next() {
		var at time.Time
		var status, series string
		if err := rows.Scan(&at, &status, &series); err != nil {
			return err
		}
		if slices.Contains(timeHoldingStatuses, status) {
			s.held[at.UTC()] = true
		}
		if series != "" {
			s.heldSeries[batchSeriesDay{series, at.In(s.location).Format(time.DateOnly)}] = true
		}
	}
	return rows.Err()
}

func (h *PublicationHandler) nextBatchScheduleDate(ctx context.Context, post *models.Publication, selection *batchScheduleSelection) (time.Time, error) {
	if len(selection.dates) > 0 && selection.held == nil {
		if err := selection.loadHeldTimes(ctx, h.db, post.WorkspaceID); err != nil {
			return time.Time{}, huma.Error500InternalServerError("failed to load scheduled posts")
		}
	}
	series := batchSeriesID(post.MetadataJSON)
	for _, candidate := range selection.dates {
		if selection.reserved[candidate.Unix()] || selection.held[candidate.UTC()] {
			continue
		}
		if series != "" && (selection.heldSeries[batchSeriesDay{series, candidate.Format(time.DateOnly)}] ||
			batchSeriesTooClose(selection.seriesDates[series], candidate, true)) {
			continue
		}
		return candidate, nil
	}
	return time.Time{}, nil
}

func (h *PublicationHandler) previewBatchScheduleItem(ctx context.Context, post *models.Publication, userID string, selection *batchScheduleSelection) (BatchScheduleItem, error) {
	item := BatchScheduleItem{PublicationID: post.ID, ExpectedRevision: post.Revision, Title: post.Title, Preserved: !post.ScheduledAt.IsZero()}
	if item.Title == "" {
		item.Title = truncateBatchTitle(post.SourceText)
	}
	at := post.ScheduledAt
	if at.IsZero() {
		var err error
		at, err = h.nextBatchScheduleDate(ctx, post, selection)
		if err != nil {
			return item, err
		}
	}
	if !at.IsZero() {
		item.ScheduledAt = at.UTC().Format(time.RFC3339)
	}
	if err := h.validateBatchPreviewDate(ctx, post, userID, at, selection); err != nil {
		item.Error = publicationMutationHTTPError(err, "failed to check the selected date").Error()
	}
	if item.Error == "" {
		month := at.UTC().Format("2006-01")
		if err := h.checkScheduledPublicationQuotaAmount(ctx, post.WorkspaceID, at, selection.plannedMonthly[month]+1); err != nil {
			item.Error = publicationMutationHTTPError(err, "failed to check the selected date").Error()
		} else {
			selection.plannedMonthly[month]++
		}
	}
	if item.Error == "" {
		selection.reserved[at.Unix()] = true
		series := batchSeriesID(post.MetadataJSON)
		selection.seriesDates[series] = append(selection.seriesDates[series], at)
	}
	return item, nil
}

func (h *PublicationHandler) validateBatchPreviewDate(ctx context.Context, post *models.Publication, userID string, at time.Time, selection *batchScheduleSelection) error {
	series := batchSeriesID(post.MetadataJSON)
	switch {
	case post.Status != models.PublicationStatusDraft:
		return huma.Error409Conflict("Only drafts can be scheduled in bulk. Remove posts that are already scheduled or published.")
	case at.IsZero():
		return huma.Error409Conflict("no available date in this range")
	case !at.After(time.Now()):
		return huma.Error409Conflict("the saved date is in the past; edit this post first")
	case at.In(selection.location).Format(time.DateOnly) < selection.start || at.In(selection.location).Format(time.DateOnly) > selection.end:
		return huma.Error409Conflict("the saved date is outside this range; edit this post first")
	case selection.reserved[at.Unix()] || batchSeriesTooClose(selection.seriesDates[series], at.In(selection.location), series != ""):
		return huma.Error409Conflict("this saved date overlaps the selection or another post in this series")
	}
	return h.batchSchedulePreflight(ctx, post, userID, at)
}

// Iterate local calendar days, then validate the clock reading. A nonexistent
// spring-forward time is skipped; a repeated fall-back time is offered once.
func batchScheduleDates(start, end time.Time, hour, minute, interval int, useSlots bool, slots []models.PostingSchedule, now time.Time) []time.Time {
	dates := []time.Time{}
	if interval < 1 {
		return dates
	}
	for day := start; !day.After(end); day = day.AddDate(0, 0, 1) {
		clocks := [][2]int{}
		if useSlots {
			for _, slot := range slots {
				if slot.DayOfWeek == int(day.Weekday()) {
					clocks = append(clocks, [2]int{slot.UTCHour, slot.UTCMinute})
				}
			}
		} else {
			// Calendar distance must not use 24-hour durations across DST transitions.
			a := time.Date(start.Year(), start.Month(), start.Day(), 0, 0, 0, 0, time.UTC)
			b := time.Date(day.Year(), day.Month(), day.Day(), 0, 0, 0, 0, time.UTC)
			if int(b.Sub(a).Hours()/24)%interval == 0 {
				clocks = append(clocks, [2]int{hour, minute})
			}
		}
		for _, clock := range clocks {
			at := time.Date(day.Year(), day.Month(), day.Day(), clock[0], clock[1], 0, 0, day.Location())
			if at.Day() == day.Day() && at.Hour() == clock[0] && at.Minute() == clock[1] && at.After(now) {
				dates = append(dates, at)
			}
		}
	}
	slices.SortFunc(dates, func(a, b time.Time) int { return a.Compare(b) })
	return slices.CompactFunc(dates, func(a, b time.Time) bool { return a.Equal(b) })
}
func truncateBatchTitle(value string) string {
	runes := []rune(strings.TrimSpace(value))
	if len(runes) > 100 {
		return string(runes[:100]) + "…"
	}
	return string(runes)
}
func batchSeriesID(metadata string) string {
	var value struct {
		Series struct {
			BuildID string `json:"build_id"`
		} `json:"series"`
	}
	_ = json.Unmarshal([]byte(metadata), &value)
	return value.Series.BuildID
}
func batchSeriesTooClose(dates []time.Time, at time.Time, enforce bool) bool {
	if !enforce {
		return false
	}
	for _, date := range dates {
		if at.Format(time.DateOnly) == date.In(at.Location()).Format(time.DateOnly) {
			return true
		}
	}
	return false
}
func (h *PublicationHandler) batchScheduleConflict(ctx context.Context, db bun.IDB, workspaceID, publicationID string, at time.Time) (bool, error) {
	var source models.Publication
	if err := db.NewSelect().Model(&source).Column("metadata_json").Where("id = ?", publicationID).Scan(ctx); err != nil {
		return false, err
	}
	var workspace models.Workspace
	if err := db.NewSelect().Model(&workspace).Column("timezone").Where("id = ?", workspaceID).Scan(ctx); err != nil {
		return false, err
	}
	loc, err := time.LoadLocation(workspace.Timezone)
	if err != nil {
		return false, err
	}
	local := at.In(loc)
	dayStart := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, loc)
	dayEnd := dayStart.AddDate(0, 0, 1)
	var posts []models.Publication
	if err := db.NewSelect().Model(&posts).Column("id", "status", "metadata_json", "scheduled_at").Where("workspace_id = ? AND id != ? AND scheduled_at >= ? AND scheduled_at < ?", workspaceID, publicationID, dayStart, dayEnd).Scan(ctx); err != nil {
		return false, err
	}
	series := batchSeriesID(source.MetadataJSON)
	for _, post := range posts {
		if (post.ScheduledAt.Equal(at) && slices.Contains(timeHoldingStatuses, post.Status)) || (series != "" && batchSeriesID(post.MetadataJSON) == series) {
			return true, nil
		}
	}
	return false, nil
}
func (h *PublicationHandler) batchSchedulePreflight(ctx context.Context, post *models.Publication, userID string, at time.Time) error {
	if err := publicationauth.RequireReview(ctx, h.db, post.ID); err != nil {
		return err
	}
	if post.ReviewID != "" && !post.ScheduledAt.Equal(at) {
		var review models.PublicationReview
		if err := h.db.NewSelect().Model(&review).Where("id = ?", post.ReviewID).Scan(ctx); err != nil {
			return err
		}
		if review.IncludesSchedule {
			return huma.Error409Conflict("the client approved specific timing; edit and resubmit this post first")
		}
	}
	var overrides int64
	overrides, err := h.db.NewSelect().Model((*models.Rendition)(nil)).Where("publication_id = ? AND schedule_override IS NOT NULL", post.ID).Count(ctx)
	if err != nil {
		return err
	}
	if overrides > 0 {
		return huma.Error409Conflict("this post has destination-specific dates; schedule it individually")
	}
	conflict, err := h.batchScheduleConflict(ctx, h.db, post.WorkspaceID, post.ID, at)
	if err != nil {
		return err
	}
	if conflict {
		return huma.Error409Conflict("another post already uses this date")
	}
	if err := h.publicationApplication().validateForEnqueue(ctx, userID, post.ID); err != nil {
		return err
	}
	if err := h.requirePublicationReadinessWithDB(ctx, h.db, post, providerreadiness.OperationPublishScheduled, providerreadiness.ExecutionIntentProduction, false); err != nil {
		notReady, ok := errors.AsType[*providerreadiness.NotReadyError](err)
		if !ok {
			return err
		}
		switch notReady.Decision.State {
		case providerreadiness.EffectiveStateReconnectRequired:
			return huma.Error409Conflict("Reconnect the social account for this post in Accounts, then try again.")
		case providerreadiness.EffectiveStateNeedsConfiguration:
			return huma.Error409Conflict("This network is not fully set up on this server. Ask your OpenPost administrator before you schedule.")
		default:
			return huma.Error409Conflict("Open Accounts to check why this account can’t publish yet.")
		}
	}
	err = h.checkScheduledPublicationQuota(ctx, post.WorkspaceID, at)
	return err
}
func (h *PublicationHandler) confirmBatchSchedule(ctx context.Context, input *BatchScheduleConfirmInput) (*BatchScheduleConfirmOutput, error) {
	output := &BatchScheduleConfirmOutput{Body: make([]BatchScheduleOutcome, 0, len(input.Body.Items))}
	for _, item := range input.Body.Items {
		result := BatchScheduleOutcome{PublicationID: item.PublicationID, State: "scheduled"}
		if err := h.confirmBatchScheduleItem(ctx, input.Body.WorkspaceID, input.Body.BatchID, item); err != nil {
			result.State = "failed"
			result.Error = publicationMutationHTTPError(err, "schedule selected post").Error()
		}
		output.Body = append(output.Body, result)
	}
	return output, nil
}
func (h *PublicationHandler) confirmBatchScheduleItem(ctx context.Context, workspaceID, batchID string, item BatchScheduleItem) error {
	userID := middleware.GetUserID(ctx)
	post, err := h.loadPublication(ctx, item.PublicationID, userID)
	if err != nil {
		return err
	}
	if post.WorkspaceID != workspaceID {
		return huma.Error403Forbidden("workspace mismatch")
	}
	if err := requireWorkspaceLevel(ctx, h.db, workspaceID, userID, workspaceaccess.LevelEdit); err != nil {
		return err
	}
	request, err := mutationIdempotencyRequest(ctx, workspaceID, "batch-schedule-post", batchID+":"+post.ID)
	if err != nil {
		return err
	}
	request.ResourceID = post.ID
	request.RequestHash, err = idempotency.Hash(struct {
		ID       string
		Revision int
		At       string
	}{post.ID, item.ExpectedRevision, item.ScheduledAt})
	if err != nil {
		return err
	}
	if _, found, err := idempotency.Replay[publicationEnqueueResult](ctx, h.db, request); found || err != nil {
		return err
	}
	at, err := h.validateBatchScheduleConfirmation(ctx, post, userID, item)
	if err != nil {
		return err
	}
	err = h.checkScheduledPublicationQuota(ctx, workspaceID, at)
	if err != nil {
		return err
	}
	commands := h.publicationApplication()
	prepared, err := commands.prepareUpdate(ctx, userID, post.ID, PublicationUpdateBody{ExpectedRevision: item.ExpectedRevision, ScheduledAt: &at})
	if err != nil {
		return err
	}
	_, err = idempotency.ExecuteWithIdentity(ctx, h.db, request, func(ctx context.Context, tx bun.Tx) (publicationEnqueueResult, error) {
		return h.confirmBatchScheduleItemTx(ctx, tx, commands, prepared, workspaceID, post.ID, userID, at)
	}, func(value publicationEnqueueResult) (string, string) { return post.ID, value.JobID })
	return err
}

func (h *PublicationHandler) confirmBatchScheduleItemTx(
	ctx context.Context,
	tx bun.Tx,
	commands publicationApplication,
	prepared postChange,
	workspaceID, publicationID, userID string,
	at time.Time,
) (publicationEnqueueResult, error) {
	// Take the Organization lock before the Workspace row so this follows
	// the Publication mutation lock order.
	if err := lockOrganizationForPublicationMutationTx(ctx, tx, publicationID); err != nil {
		return publicationEnqueueResult{}, err
	}
	// Serialize batch placement in a workspace so concurrent confirmations cannot
	// both reserve an otherwise free authored date.
	if err := lockWorkspaceRow(ctx, tx, workspaceID); err != nil {
		return publicationEnqueueResult{}, err
	}
	conflict, err := h.batchScheduleConflict(ctx, tx, workspaceID, publicationID, at)
	if err != nil {
		return publicationEnqueueResult{}, err
	}
	if conflict {
		return publicationEnqueueResult{}, huma.Error409Conflict("Another post took this time. Check the dates again.")
	}
	updated, err := commands.changeTx(ctx, tx, userID, prepared)
	if err != nil {
		return publicationEnqueueResult{}, err
	}
	return h.queueScheduledPublicationTx(ctx, tx, publicationID, updated.Revision, providerreadiness.ExecutionIntentProduction)
}

func (h *PublicationHandler) validateBatchScheduleConfirmation(ctx context.Context, post *models.Publication, userID string, item BatchScheduleItem) (time.Time, error) {
	at, err := time.Parse(time.RFC3339, item.ScheduledAt)
	if err != nil || !at.After(time.Now()) {
		return time.Time{}, huma.Error400BadRequest("Pick a date and time in the future for every item.")
	}
	if item.Error != "" {
		return time.Time{}, huma.Error409Conflict("This item has a problem in the preview. Fix it or remove it, then confirm again.")
	}
	if post.Status != models.PublicationStatusDraft {
		return time.Time{}, huma.Error409Conflict("Only drafts can be scheduled in bulk. Remove posts that are already scheduled or published.")
	}
	if !post.ScheduledAt.IsZero() && !post.ScheduledAt.Equal(at) {
		return time.Time{}, huma.Error409Conflict("One of these dates changed. Check the dates again.")
	}
	if err := h.batchSchedulePreflight(ctx, post, userID, at); err != nil {
		return time.Time{}, err
	}
	return at, nil
}
