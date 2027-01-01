package handlers

import (
	"cmp"
	"context"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	analyticsservice "github.com/openpost/backend/internal/services/analytics"
	engagementservice "github.com/openpost/backend/internal/services/engagement"
	messagingservice "github.com/openpost/backend/internal/services/messaging"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/weblink"
	"github.com/uptrace/bun"
	"golang.org/x/sync/errgroup"
)

const (
	todayPostLimit    = 100
	todayFailedLimit  = 5
	todayWaitingLimit = 4
	todayDraftLimit   = 12
	todayNoteLimit    = 3
	todayRepeatLimit  = 2
	todayWeekDays     = 7
	// A post is worth repeating once the people who saw it have moved on.
	todayRepeatAfterDays  = 45
	todayRepeatBeforeDays = 540
	todayRepeatPopulation = 120
)

type GetTodayInput struct {
	WorkspaceID string `query:"workspace_id" required:"true" doc:"Workspace ID"`
}

type GetTodayOutput struct{ Body Today }

type Today struct {
	Timezone string                 `json:"timezone" doc:"IANA time zone of the local days and times"`
	Days     []TodayDay             `json:"days" doc:"Today and tomorrow, in that order"`
	Drafts   *[]PublicationResponse `json:"drafts,omitempty" doc:"Undated drafts, most recently changed first. Omitted for people who cannot edit."`
	Failed   TodayFailed            `json:"failed"`
	Waiting  *TodayWaiting          `json:"waiting,omitempty" doc:"People without an answer. Omitted for people who cannot reply."`
	Chats    *TodayChats            `json:"chats,omitempty" doc:"Direct conversations without an answer. Omitted for people who cannot reply."`
	Week     TodayWeek              `json:"week"`
	Notes    *[]TodayNote           `json:"notes,omitempty" doc:"Scratchpad notes that are not posts yet. Omitted for people who cannot edit."`
	Repeats  *[]PublicationResponse `json:"repeats,omitempty" doc:"Older posts that did best, by stored results. Omitted for people who cannot edit."`
}

type TodayDay struct {
	Date      string                `json:"date" format:"date" doc:"Workspace-local day"`
	StartsAt  string                `json:"starts_at" format:"date-time" doc:"Local midnight, in UTC"`
	EndsAt    string                `json:"ends_at" format:"date-time" doc:"The next local midnight, in UTC"`
	Posts     []PublicationResponse `json:"posts" doc:"Posts of the day at the time they went or will go out, earliest first"`
	FreeTimes []FreePostingTime     `json:"free_times" doc:"Posting times still ahead that no post holds"`
}

type TodayFailed struct {
	Posts []PublicationResponse `json:"posts" doc:"Failed posts nobody dismissed, newest first"`
	Total int                   `json:"total"`
}

type TodayWaiting struct {
	Items []models.EngagementItem `json:"items" doc:"The most valuable first, then the oldest"`
	Total int                     `json:"total"`
}

type TodayChats struct {
	Items []models.Conversation `json:"items" doc:"What someone chose to come back to first, then the oldest"`
	Total int                   `json:"total"`
}

type TodayCount struct {
	Value    int64   `json:"value"`
	Previous *int64  `json:"previous,omitempty" doc:"The same span before. Omitted when it was not measured."`
	Daily    []int64 `json:"daily" doc:"One number per local day, oldest first"`
}

type TodayWeek struct {
	Sent     TodayCount     `json:"sent"`
	Reached  *TodayCount    `json:"reached,omitempty" doc:"Times posts were seen. Omitted when nothing was measured."`
	Answered *TodayCount    `json:"answered,omitempty"`
	Best     *TodayBestPost `json:"best,omitempty"`
}

type TodayBestPost struct {
	ExternalPostID string       `json:"external_post_id,omitempty"`
	ExternalURL    weblink.Link `json:"external_url,omitempty"`
	PublicationID  string       `json:"publication_id"`
	Title          string       `json:"title"`
	Platforms      []string     `json:"platforms"`
	Reached        int64        `json:"reached"`
	MediaID        string       `json:"media_id,omitempty"`
	MediaType      string       `json:"media_type,omitempty" enum:"image,video"`
}

type TodayNote struct {
	ID          string `json:"id"`
	Text        string `json:"text"`
	PlannedDate string `json:"planned_date,omitempty" format:"date"`
	CreatedAt   string `json:"created_at" format:"date-time"`
}

// TodayHandler answers the page a founder opens every morning with one read of
// stored state. It never calls a network.
type TodayHandler struct {
	db           *bun.DB
	auth         middleware.Authenticator
	publications *PublicationHandler
	analytics    *analyticsservice.Service
	engagement   *engagementservice.Service
	messaging    *messagingservice.Service
	now          func() time.Time
}

func NewTodayHandler(db *bun.DB, auth middleware.Authenticator, publications *PublicationHandler, analytics *analyticsservice.Service, engagement *engagementservice.Service, messaging *messagingservice.Service) *TodayHandler {
	return &TodayHandler{db: db, auth: auth, publications: publications, analytics: analytics, engagement: engagement, messaging: messaging, now: time.Now}
}

func (h *TodayHandler) RegisterRoutes(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "get-today",
		Method:      http.MethodGet,
		Path:        "/today",
		Summary:     "Read today and tomorrow, what needs attention, and the last seven days",
		Tags:        []string{tagPublications},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{403},
	}, h.get)
}

func (h *TodayHandler) get(ctx context.Context, input *GetTodayInput) (*GetTodayOutput, error) {
	userID := middleware.GetUserID(ctx)
	workspaceID := strings.TrimSpace(input.WorkspaceID)
	decision, err := requireWorkspaceDecision(ctx, h.db, workspaceID, userID, workspaceaccess.LevelRead)
	if err != nil {
		return nil, err
	}
	canEdit, err := h.canEdit(ctx, workspaceID, decision)
	if err != nil {
		return nil, err
	}

	var workspace models.Workspace
	if err := h.db.NewSelect().Model(&workspace).Where("id = ?", workspaceID).Scan(ctx); err != nil {
		return nil, huma.Error500InternalServerError("failed to load the workspace")
	}
	loc, err := time.LoadLocation(workspace.Timezone)
	if err != nil || workspace.Timezone == "" {
		loc = time.UTC
	}
	now := h.now().In(loc)
	body := Today{Timezone: loc.String()}

	// The sections do not depend on each other, so the page waits for the
	// slowest one instead of all of them in turn.
	var (
		dayRows                           [2][]models.Publication
		dayShells                         []TodayDay
		failedRows, draftRows, repeatRows []models.Publication
		failedTotal                       int
	)
	reads, readCtx := errgroup.WithContext(ctx)
	reads.Go(func() (err error) {
		dayRows, dayShells, err = h.dayRows(readCtx, workspace, now, canEdit)
		return err
	})
	reads.Go(func() (err error) {
		failedRows, failedTotal, err = h.failedRows(readCtx, workspaceID)
		return err
	})
	reads.Go(func() (err error) {
		body.Week, err = h.week(readCtx, workspaceID, now)
		return err
	})
	if canEdit {
		reads.Go(func() (err error) {
			body.Waiting, err = h.waiting(readCtx, workspaceID, userID)
			return err
		})
		reads.Go(func() (err error) {
			body.Chats, err = h.chats(readCtx, workspaceID, userID)
			return err
		})
		reads.Go(func() (err error) {
			draftRows, repeatRows, body.Notes, err = h.workRows(readCtx, workspaceID, now)
			return err
		})
	}
	if err := reads.Wait(); err != nil {
		return nil, err
	}

	byID, err := h.hydratePosts(ctx, workspaceID, dayRows[0], dayRows[1], failedRows, draftRows, repeatRows)
	if err != nil {
		return nil, err
	}
	pick := func(rows []models.Publication) []PublicationResponse {
		return pickPosts(byID, rows)
	}

	dayShells[0].Posts = pick(dayRows[0])
	dayShells[1].Posts = pick(dayRows[1])
	body.Days = dayShells
	body.Failed = TodayFailed{Posts: pick(failedRows), Total: failedTotal}
	if canEdit {
		drafts, repeats := pick(draftRows), pick(repeatRows)
		body.Drafts, body.Repeats = &drafts, &repeats
	}
	return &GetTodayOutput{Body: body}, nil
}

// canEdit reports whether the caller may write here, which on Hosted also
// needs a plan.
func (h *TodayHandler) canEdit(ctx context.Context, workspaceID string, decision workspaceaccess.Decision) (bool, error) {
	if !workspaceaccess.RoleMeetsLevel(decision.Role, workspaceaccess.LevelEdit) {
		return false, nil
	}
	missing, err := workspaceaccess.PlanMissing(ctx, h.db, workspaceID)
	if err != nil {
		return false, huma.Error500InternalServerError("failed to check workspace plan")
	}
	return !missing, nil
}

func pickPosts(byID map[string]PublicationResponse, rows []models.Publication) []PublicationResponse {
	out := make([]PublicationResponse, 0, len(rows))
	for _, row := range rows {
		if post, ok := byID[row.ID]; ok {
			out = append(out, post)
		}
	}
	return out
}

// waiting lists who wrote a comment and has no answer yet.
func (h *TodayHandler) waiting(ctx context.Context, workspaceID, userID string) (*TodayWaiting, error) {
	if h.engagement == nil {
		return nil, nil
	}
	items, total, err := h.engagement.ListWaiting(ctx, workspaceActor(ctx, userID), workspaceID, todayWaitingLimit)
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to load waiting replies")
	}
	return &TodayWaiting{Items: items, Total: total}, nil
}

// chats lists who sent a message and has no answer yet.
func (h *TodayHandler) chats(ctx context.Context, workspaceID, userID string) (*TodayChats, error) {
	if h.messaging == nil {
		return nil, nil
	}
	items, total, err := h.messaging.ListWaiting(ctx, workspaceActor(ctx, userID), workspaceID, todayWaitingLimit)
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to load waiting messages")
	}
	return &TodayChats{Items: items, Total: total}, nil
}

// workRows loads the drafts, repeats and notes to continue.
func (h *TodayHandler) workRows(ctx context.Context, workspaceID string, now time.Time) (drafts, repeats []models.Publication, notes *[]TodayNote, err error) {
	if err := publicationActivityBucketQuery(
		h.db.NewSelect().Model(&drafts).ModelTableExpr("publications AS publication").
			Where("publication.workspace_id = ?", workspaceID),
		"draft",
	).Where("publication.scheduled_at IS NULL").
		Order("publication.updated_at DESC", "publication.id DESC").
		Limit(todayDraftLimit).
		Scan(ctx); err != nil {
		return nil, nil, nil, huma.Error500InternalServerError("failed to load posts")
	}
	repeats, err = h.repeatRows(ctx, workspaceID, now)
	if err != nil {
		return nil, nil, nil, err
	}
	loaded, err := h.notes(ctx, workspaceID, now)
	if err != nil {
		return nil, nil, nil, err
	}
	return drafts, repeats, &loaded, nil
}

// hydratePosts loads every publication needed by the page in one batched pass,
// applies external-app account grants once, and attaches stored results once.
func (h *TodayHandler) hydratePosts(ctx context.Context, workspaceID string, groups ...[]models.Publication) (map[string]PublicationResponse, error) {
	total := 0
	for _, group := range groups {
		total += len(group)
	}
	if total == 0 {
		return map[string]PublicationResponse{}, nil
	}
	unique := make([]models.Publication, 0, total)
	seen := make(map[string]struct{}, total)
	for _, group := range groups {
		for _, row := range group {
			if _, ok := seen[row.ID]; ok {
				continue
			}
			seen[row.ID] = struct{}{}
			unique = append(unique, row)
		}
	}
	page, err := h.publications.loadPublicationResponses(ctx, unique)
	if err != nil {
		return nil, err
	}
	if err := h.publications.filterExternalPublicationPage(ctx, page); err != nil {
		return nil, err
	}
	if err := attachHeadlineMetrics(ctx, h.db, workspaceID, page); err != nil {
		return nil, err
	}
	byID := make(map[string]PublicationResponse, len(page))
	for _, post := range page {
		byID[post.ID] = post
	}
	return byID, nil
}

func (h *TodayHandler) dayRows(ctx context.Context, workspace models.Workspace, now time.Time, canEdit bool) ([2][]models.Publication, []TodayDay, error) {
	midnight := func(offset int) time.Time {
		return time.Date(now.Year(), now.Month(), now.Day()+offset, 0, 0, 0, 0, now.Location())
	}
	var plan postingPlan
	if canEdit {
		var err error
		if plan, err = loadPostingPlan(ctx, h.db, workspace.ID, midnight(0), midnight(1), now.Location(), workspace.RandomDelayMinutes); err != nil {
			return [2][]models.Publication{}, nil, huma.Error500InternalServerError(err.Error())
		}
	}

	var rows [2][]models.Publication
	days := make([]TodayDay, 0, 2)
	for offset := range 2 {
		start, end := midnight(offset), midnight(offset+1)
		// The statuses match the predicate of publications_workspace_calendar_idx.
		if err := h.db.NewSelect().Model(&rows[offset]).ModelTableExpr("publications AS publication").
			Where("publication.workspace_id = ?", workspace.ID).
			Where("publication.status IN (?)", bun.List([]string{
				models.PublicationStatusDraft,
				models.PublicationStatusScheduled,
				models.PublicationStatusPublishing,
				models.PublicationStatusPublished,
				models.PublicationStatusFailed,
			})).
			Where("(publication.status <> ? OR publication.scheduled_at IS NOT NULL)", models.PublicationStatusDraft).
			Where(publicationCalendarOccurrenceSQL+" >= ?", start).
			Where(publicationCalendarOccurrenceSQL+" < ?", end).
			OrderExpr(publicationCalendarOccurrenceSQL + " ASC").
			Order("publication.id ASC").
			Limit(todayPostLimit).
			Scan(ctx); err != nil {
			return rows, nil, huma.Error500InternalServerError("failed to load posts")
		}
		day := TodayDay{
			Date: start.Format(time.DateOnly), StartsAt: start.UTC().Format(time.RFC3339), EndsAt: end.UTC().Format(time.RFC3339),
			Posts: []PublicationResponse{}, FreeTimes: []FreePostingTime{},
		}
		for _, free := range plan.freeOn(start, now) {
			day.FreeTimes = append(day.FreeTimes, FreePostingTime{
				At: free.when.UTC().Format(time.RFC3339), Date: day.Date, Time: free.when.Format("15:04"),
			})
		}
		days = append(days, day)
	}
	return rows, days, nil
}

func (h *TodayHandler) failedRows(ctx context.Context, workspaceID string) ([]models.Publication, int, error) {
	total, err := publicationActivityBucketQuery(h.db.NewSelect().Model((*models.Publication)(nil)).
		ModelTableExpr("publications AS publication").Where("publication.workspace_id = ?", workspaceID), "failed").Count(ctx)
	if err != nil {
		return nil, 0, huma.Error500InternalServerError("failed to count failed posts")
	}
	var rows []models.Publication
	if err := publicationActivityBucketQuery(
		h.db.NewSelect().Model(&rows).ModelTableExpr("publications AS publication").
			Where("publication.workspace_id = ?", workspaceID),
		"failed",
	).OrderExpr("COALESCE(publication.actual_run_at, publication.scheduled_at, publication.updated_at) DESC").
		Order("publication.id DESC").
		Limit(todayFailedLimit).
		Scan(ctx); err != nil {
		return nil, 0, huma.Error500InternalServerError("failed to load posts")
	}
	return rows, int(total), nil
}

// week compares the last seven local days, today included, with the same span
// before them, so a morning is never measured against whole days.
func (h *TodayHandler) week(ctx context.Context, workspaceID string, now time.Time) (TodayWeek, error) {
	start := time.Date(now.Year(), now.Month(), now.Day()-todayWeekDays+1, 0, 0, 0, 0, now.Location())
	sent, err := analyticsservice.CountWeek(ctx, h.db, start, now, analyticsservice.SentMoments(h.db, workspaceID))
	if err != nil {
		return TodayWeek{}, huma.Error500InternalServerError("failed to count sent posts")
	}
	answered, err := analyticsservice.CountWeek(ctx, h.db, start, now, analyticsservice.AnsweredMoments(h.db, workspaceID))
	if err != nil {
		return TodayWeek{}, huma.Error500InternalServerError("failed to count replies")
	}
	answeredCount := TodayCount(answered)
	week := TodayWeek{Sent: TodayCount(sent), Answered: &answeredCount}
	if h.analytics == nil {
		return week, nil
	}
	overview, err := h.analytics.OverviewWithOptions(ctx, workspaceID, 0, analyticsservice.OverviewOptions{
		From: start.Format(time.DateOnly), To: now.Format(time.DateOnly), Sort: "visibility", Limit: 1,
	})
	if err != nil {
		// The day still stands without its numbers.
		slog.WarnContext(ctx, "today: results unavailable", "workspace_id", workspaceID, "error", err)
		return week, nil
	}
	if len(overview.Trends.Visibility) > 0 {
		reached := TodayCount{
			Value: overview.PeriodTotals.Visibility.Value, Previous: overview.PeriodTotals.Visibility.Previous,
			Daily: make([]int64, todayWeekDays),
		}
		for _, point := range overview.Trends.Visibility {
			for day := range todayWeekDays {
				if start.AddDate(0, 0, day).Format(time.DateOnly) == point.Date {
					reached.Daily[day] += point.Value
				}
			}
		}
		week.Reached = &reached
	}
	week.Best = bestPost(overview)
	return week, nil
}

func bestPost(overview analyticsservice.Overview) *TodayBestPost {
	if len(overview.Highlights) == 0 || overview.Highlights[0].Visibility == nil || overview.Highlights[0].Visibility.Value <= 0 {
		return nil
	}
	top := overview.Highlights[0]
	best := &TodayBestPost{
		ExternalPostID: top.Reference.ExternalPostID, ExternalURL: top.ExternalURL,
		PublicationID: top.PublicationID, Title: cmp.Or(strings.TrimSpace(top.Title), strings.TrimSpace(top.Excerpt)),
		Platforms: []string{top.Platform}, Reached: top.Visibility.Value,
	}
	for _, post := range overview.Posts {
		if post.PublicationID == top.PublicationID && post.ExternalPostID == top.Reference.ExternalPostID {
			best.Title = cmp.Or(post.Title, best.Title)
			best.MediaID, best.MediaType = post.MediaID, post.MediaType
		}
	}
	return best
}

// repeatRows returns the older posts with the best stored results, best first.
func (h *TodayHandler) repeatRows(ctx context.Context, workspaceID string, now time.Time) ([]models.Publication, error) {
	var renditions []struct {
		ID            string `bun:"id"`
		PublicationID string `bun:"publication_id"`
	}
	population := h.db.NewSelect().Table("publications").Column("id").
		Where("workspace_id = ? AND status = ?", workspaceID, models.PublicationStatusPublished).
		Where("actual_run_at >= ? AND actual_run_at < ?", now.AddDate(0, 0, -todayRepeatBeforeDays), now.AddDate(0, 0, -todayRepeatAfterDays)).
		Order("actual_run_at DESC").Limit(todayRepeatPopulation)
	if err := h.db.NewSelect().Table("renditions").Column("id", "publication_id").
		Where("publication_id IN (?)", population).Scan(ctx, &renditions); err != nil {
		return nil, huma.Error500InternalServerError("failed to load older posts")
	}
	byRendition := make(map[string]string, len(renditions))
	for _, rendition := range renditions {
		byRendition[rendition.ID] = rendition.PublicationID
	}
	headlines, err := analyticsservice.LoadHeadlines(ctx, h.db, workspaceID, byRendition)
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to load older results")
	}
	ids := make([]string, 0, len(headlines))
	for id, headline := range headlines {
		if headline.Value > 0 && headline.Kind == "views" {
			ids = append(ids, id)
		}
	}
	slices.SortFunc(ids, func(a, b string) int {
		return cmp.Or(cmp.Compare(headlines[b].Value, headlines[a].Value), strings.Compare(a, b))
	})
	ids = ids[:min(len(ids), todayRepeatLimit)]
	if len(ids) == 0 {
		return nil, nil
	}
	var rows []models.Publication
	if err := h.db.NewSelect().Model(&rows).ModelTableExpr("publications AS publication").
		Where("publication.workspace_id = ?", workspaceID).
		Where("publication.id IN (?)", bun.List(ids)).
		Scan(ctx); err != nil {
		return nil, huma.Error500InternalServerError("failed to load posts")
	}
	slices.SortFunc(rows, func(a, b models.Publication) int {
		return cmp.Compare(slices.Index(ids, a.ID), slices.Index(ids, b.ID))
	})
	return rows, nil
}

// notes returns thoughts that are not posts yet: one planned for now first,
// then the oldest that still waits. A saved reference alone is not an idea.
func (h *TodayHandler) notes(ctx context.Context, workspaceID string, now time.Time) ([]TodayNote, error) {
	var rows []struct {
		ID          string    `bun:"id"`
		Text        string    `bun:"text"`
		PlannedDate string    `bun:"planned_date"`
		CreatedAt   time.Time `bun:"created_at"`
	}
	if err := h.db.NewSelect().Table("scratchpad_items").
		ColumnExpr("id, left(COALESCE(NULLIF(btrim(draft_text), ''), btrim(text)), 400) AS text, COALESCE(planned_date::text, '') AS planned_date, created_at").
		Where("workspace_id = ? AND publication_id IS NULL", workspaceID).
		Where("(btrim(draft_text) <> '' OR btrim(text) <> '')").
		OrderExpr("(COALESCE(planned_date::text, '') <> '' AND planned_date::text <= ?) DESC", now.AddDate(0, 0, 1).Format(time.DateOnly)).
		Order("created_at ASC", "id ASC").Limit(todayNoteLimit).Scan(ctx, &rows); err != nil {
		return nil, huma.Error500InternalServerError("failed to load notes")
	}
	notes := make([]TodayNote, 0, len(rows))
	for _, row := range rows {
		notes = append(notes, TodayNote{ID: row.ID, Text: row.Text, PlannedDate: row.PlannedDate, CreatedAt: row.CreatedAt.UTC().Format(time.RFC3339)})
	}
	return notes, nil
}
