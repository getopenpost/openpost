package handlers

import (
	"context"
	"slices"
	"strings"
	"time"

	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/externalapps"
	"github.com/openpost/backend/internal/services/scratchpad"
	"github.com/uptrace/bun"
)

const (
	mcpToolContentWeek     = "get_content_week"
	contentWeekPlanLimit   = 100
	contentWeekPostLimit   = 60
	contentWeekLooseDrafts = 5
	contentWeekPreviewLen  = 160
)

type mcpContentWeekInput struct {
	WorkspaceID string `json:"workspace_id" minLength:"1"`
	StartDate   string `json:"start_date" minLength:"10" maxLength:"10" doc:"First local day of the week (YYYY-MM-DD) in the Workspace timezone. Covers seven days."`
}

type mcpContentWeek struct {
	WorkspaceID string        `json:"workspace_id"`
	Timezone    string        `json:"timezone"`
	StartDate   string        `json:"start_date"`
	EndDate     string        `json:"end_date" doc:"Last local day, inclusive."`
	Plans       []mcpWeekPlan `json:"plans" doc:"Tentative Scratchpad plans. Saved references without notes or draft text are excluded."`
	Drafts      []mcpWeekPost `json:"drafts" doc:"Unscheduled drafts linked to this week's plans, then a few recent unplanned drafts."`
	Scheduled   []mcpWeekPost `json:"scheduled" doc:"Scheduled, publishing and published posts in the week."`
	Failed      []mcpWeekPost `json:"failed" doc:"Undismissed failed posts due in the week."`
	Truncated   bool          `json:"truncated" doc:"More plans or posts exist than returned. Use list_scratchpad or list_posts with this week's range."`
	NextSteps   []string      `json:"next_steps"`
}

type mcpWeekPlan struct {
	ItemID         string `json:"item_id"`
	Revision       int    `json:"revision"`
	PlannedDate    string `json:"planned_date"`
	Preview        string `json:"preview,omitempty" doc:"Short preview of draft text or notes. Use get_scratchpad_item or get_writing_context for more."`
	HasDraftText   bool   `json:"has_draft_text"`
	ReferenceCount int    `json:"reference_count"`
	PublicationID  string `json:"publication_id,omitempty"`
	PostStatus     string `json:"post_status,omitempty"`
}

type mcpWeekPost struct {
	ID                 string `json:"id"`
	Title              string `json:"title"`
	Status             string `json:"status"`
	ContentProfile     string `json:"content_profile"`
	ScheduledAt        string `json:"scheduled_at,omitempty"`
	LocalDate          string `json:"local_date,omitempty"`
	Preview            string `json:"preview,omitempty"`
	ItemID             string `json:"item_id,omitempty" doc:"Linked Scratchpad plan."`
	FailedVariantCount int    `json:"failed_variant_count,omitempty"`
	ErrorKind          string `json:"error_kind,omitempty"`
	ErrorAction        string `json:"error_action,omitempty"`
	ErrorMessage       string `json:"error_message,omitempty"`
}

func mcpContentWeekTool() mcpOperationDefinition {
	return mcpOperationDescriptor(map[string]any{
		"name":        mcpToolContentWeek,
		"title":       "Review a content week",
		"description": "Overview of one local week for Workspace editors: tentative Scratchpad plans, draft options, scheduled posts and failed posts, with IDs for follow-up. Read-only and bounded: short previews only, no saved source excerpts and no provider calls. Use get_writing_context before drafting, get_post for delivery detail and plan_scratchpad to change dates.",
		"inputSchema": mcpAuthoringSchema[mcpContentWeekInput](),
	}, mcpOperationQuery, false, false)
}

func (h *MCPHandler) getContentWeek(ctx context.Context, userID string, args map[string]any) (any, *mcpError) {
	var input mcpContentWeekInput
	if decodeMCPArguments(args, &input) != nil {
		return nil, &mcpError{Code: mcpCodeInvalidParams, Message: "Invalid get_content_week arguments"}
	}
	if rpcErr := h.ensureWorkspaceEditAccess(ctx, userID, input.WorkspaceID); rpcErr != nil {
		return nil, rpcErr
	}
	workspace, rpcErr := h.loadMCPWorkspace(ctx, input.WorkspaceID)
	if rpcErr != nil {
		return nil, rpcErr
	}
	loc, err := time.LoadLocation(workspace.Timezone)
	if err != nil || workspace.Timezone == "" {
		loc = time.UTC
	}
	start, err := time.ParseInLocation(time.DateOnly, strings.TrimSpace(input.StartDate), loc)
	if err != nil {
		return nil, &mcpError{Code: mcpCodeInvalidParams, Message: "start_date must be YYYY-MM-DD"}
	}
	end := start.AddDate(0, 0, 7)
	week := mcpContentWeek{
		WorkspaceID: input.WorkspaceID, Timezone: loc.String(), StartDate: start.Format(time.DateOnly), EndDate: end.AddDate(0, 0, -1).Format(time.DateOnly),
		Plans: []mcpWeekPlan{}, Drafts: []mcpWeekPost{}, Scheduled: []mcpWeekPost{}, Failed: []mcpWeekPost{},
	}

	page, err := scratchpad.New(h.db).ListPlanned(ctx, workspaceActor(ctx, userID), input.WorkspaceID, "", week.StartDate, week.EndDate, contentWeekPlanLimit, 0)
	if err != nil {
		return nil, mcpErrorFromProblem(scratchpadError(err))
	}
	itemByPost := week.addPlans(page)
	posts, more, err := h.contentWeekPosts(ctx, input.WorkspaceID, start, end, itemByPost)
	if err != nil {
		return nil, &mcpError{Code: mcpCodeInternal, Message: "Failed to load the content week"}
	}
	week.Truncated = week.Truncated || more
	handler := h.publicationHandler()
	responses, err := handler.loadPublicationResponses(ctx, posts)
	if err != nil {
		return nil, &mcpError{Code: mcpCodeInternal, Message: "Failed to load the content week"}
	}
	statusByPost := map[string]string{}
	for i, response := range responses {
		publication := posts[i]
		statusByPost[publication.ID] = publication.Status
		entry := contentWeekPost(mcpPublicationStatusFromResponse(response), publication, loc, itemByPost[publication.ID])
		week.addPost(publication, entry, start, end)
	}
	for i := range week.Plans {
		week.Plans[i].PostStatus = statusByPost[week.Plans[i].PublicationID]
	}
	week.NextSteps = contentWeekNextSteps(week)
	return map[string]any{
		"content":           []mcpContent{{Type: "text", Text: "Content week overview. Plan dates are tentative; only scheduled posts are booked."}},
		"structuredContent": week,
	}, nil
}

func (week *mcpContentWeek) addPlans(page scratchpad.Page) map[string]string {
	week.Truncated = page.Total > len(page.Items)
	itemByPost := map[string]string{}
	for _, item := range page.Items {
		preview := strings.TrimSpace(item.DraftText)
		hasDraft := preview != ""
		if !hasDraft {
			preview = strings.TrimSpace(item.Text)
			if item.PublicationID == "" && (preview == "" || item.SourceURL != "" || item.SourceExcerpt != "") {
				continue // A saved reference is not a plan.
			}
		}
		week.Plans = append(week.Plans, mcpWeekPlan{
			ItemID: item.ID, Revision: item.Revision, PlannedDate: item.PlannedDate, Preview: contentWeekPreview(preview),
			HasDraftText: hasDraft, ReferenceCount: len(item.ReferenceIDs), PublicationID: item.PublicationID,
		})
		if item.PublicationID != "" {
			itemByPost[item.PublicationID] = item.ID
		}
	}
	slices.SortStableFunc(week.Plans, func(a, b mcpWeekPlan) int {
		return strings.Compare(a.PlannedDate+a.ItemID, b.PlannedDate+b.ItemID)
	})
	return itemByPost
}

func (week *mcpContentWeek) addPost(publication models.Publication, entry mcpWeekPost, start, end time.Time) {
	if publication.Status == models.PublicationStatusDraft || (publication.Status == models.PublicationStatusReady && publication.ScheduledAt.IsZero()) {
		week.Drafts = append(week.Drafts, entry)
		return
	}
	// Linked posts also supply plan status, even outside the week or after dismissal.
	if !contentWeekInRange(publication, start, end) {
		return
	}
	if publication.Status == models.PublicationStatusFailed {
		if publication.FailureDismissedAt.IsZero() {
			week.Failed = append(week.Failed, entry)
		}
		return
	}
	week.Scheduled = append(week.Scheduled, entry)
}

// contentWeekPosts returns posts due in [start, end), drafts linked to the week's
// plans, and then a few recent drafts that no Scratchpad item has planned.
func (h *MCPHandler) contentWeekPosts(ctx context.Context, workspaceID string, start, end time.Time, itemByPost map[string]string) ([]models.Publication, bool, error) {
	linked := make([]string, 0, len(itemByPost))
	for id := range itemByPost {
		linked = append(linked, id)
	}
	var posts []models.Publication
	q := h.db.NewSelect().Model(&posts).ModelTableExpr("publications AS publication").
		Where("publication.workspace_id = ?", workspaceID).
		Where("?", externalapps.SeesPost(middleware.Actor(ctx), "publication.id")).
		WhereGroup(" AND ", func(q *bun.SelectQuery) *bun.SelectQuery {
			q = q.Where("(publication.status IN (?) AND "+publicationCalendarOccurrenceSQL+" >= ? AND "+publicationCalendarOccurrenceSQL+" < ?)",
				bun.List([]string{models.PublicationStatusScheduled, models.PublicationStatusPublishing, models.PublicationStatusPublished}), start, end).
				WhereOr("(publication.status = ? AND publication.scheduled_at >= ? AND publication.scheduled_at < ?)", models.PublicationStatusReady, start, end).
				WhereOr("(publication.status = ? AND publication.failure_dismissed_at IS NULL AND COALESCE(publication.scheduled_at, publication.actual_run_at) >= ? AND COALESCE(publication.scheduled_at, publication.actual_run_at) < ?)",
					models.PublicationStatusFailed, start, end)
			if len(linked) > 0 {
				q = q.WhereOr("publication.id IN (?)", bun.List(linked))
			}
			return q
		}).
		OrderExpr("COALESCE(" + publicationCalendarOccurrenceSQL + ", publication.actual_run_at, publication.created_at) ASC, publication.id ASC").
		Limit(contentWeekPostLimit + 1)
	if err := q.Scan(ctx); err != nil {
		return nil, false, err
	}
	more := len(posts) > contentWeekPostLimit
	if more {
		posts = posts[:contentWeekPostLimit]
	}
	var loose []models.Publication
	err := h.db.NewSelect().Model(&loose).ModelTableExpr("publications AS publication").
		Where("publication.workspace_id = ?", workspaceID).
		Where("?", externalapps.SeesPost(middleware.Actor(ctx), "publication.id")).
		Where("publication.status IN (?)", bun.List([]string{models.PublicationStatusDraft, models.PublicationStatusReady})).
		Where("publication.scheduled_at IS NULL").
		Where("NOT EXISTS (SELECT 1 FROM scratchpad_items AS s WHERE s.publication_id = publication.id)").
		OrderExpr("publication.updated_at DESC, publication.id DESC").
		Limit(contentWeekLooseDrafts).Scan(ctx)
	return append(posts, loose...), more, err
}

func contentWeekInRange(publication models.Publication, start, end time.Time) bool {
	at := contentWeekOccurrence(publication)
	return !at.IsZero() && !at.Before(start) && at.Before(end)
}

func contentWeekOccurrence(publication models.Publication) time.Time {
	if (publication.Status == models.PublicationStatusPublished || (publication.Status == models.PublicationStatusFailed && publication.ScheduledAt.IsZero())) && !publication.ActualRunAt.IsZero() {
		return publication.ActualRunAt
	}
	return publication.ScheduledAt
}

func contentWeekPost(status mcpPublicationStatus, publication models.Publication, loc *time.Location, itemID string) mcpWeekPost {
	entry := mcpWeekPost{
		ID: status.ID, Title: contentWeekPreview(status.Title), Status: status.Status, ContentProfile: status.ContentProfile,
		Preview: contentWeekPreview(status.SourceText), ItemID: itemID, FailedVariantCount: status.FailedRenditionCount,
		ErrorKind: status.ErrorKind, ErrorAction: status.ErrorAction, ErrorMessage: status.ErrorMessage,
	}
	if !publication.ScheduledAt.IsZero() {
		entry.ScheduledAt = publication.ScheduledAt.UTC().Format(time.RFC3339)
	}
	if at := contentWeekOccurrence(publication); !at.IsZero() {
		entry.LocalDate = at.In(loc).Format(time.DateOnly)
	}
	return entry
}

func contentWeekPreview(value string) string {
	characters := []rune(strings.Join(strings.Fields(value), " "))
	if len(characters) <= contentWeekPreviewLen {
		return string(characters)
	}
	return string(characters[:contentWeekPreviewLen-1]) + "…"
}

func contentWeekNextSteps(week mcpContentWeek) []string {
	steps := []string{}
	for _, plan := range week.Plans {
		if plan.PublicationID == "" {
			steps = append(steps, "Call get_writing_context with a plan's item_id before drafting from it.")
			break
		}
	}
	if len(week.Failed) > 0 {
		steps = append(steps, "Call get_post on failed posts for delivery detail, then retry_failed_variants where safe.")
	}
	if len(week.Drafts) > 0 {
		steps = append(steps, "Ask before scheduling a draft. Use link_scratchpad_draft or plan_scratchpad to place it in the week.")
	}
	return steps
}
