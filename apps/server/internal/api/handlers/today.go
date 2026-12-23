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
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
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
	PublicationID string   `json:"publication_id"`
	Title         string   `json:"title"`
	Platforms     []string `json:"platforms"`
	Reached       int64    `json:"reached"`
	MediaID       string   `json:"media_id,omitempty"`
	MediaType     string   `json:"media_type,omitempty" enum:"image,video"`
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
	now          func() time.Time
}

func NewTodayHandler(db *bun.DB, auth middleware.Authenticator, publications *PublicationHandler, analytics *analyticsservice.Service, engagement *engagementservice.Service) *TodayHandler {
	return &TodayHandler{db: db, auth: auth, publications: publications, analytics: analytics, engagement: engagement, now: time.Now}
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
	if err := requireWorkspaceLevel(ctx, h.db, workspaceID, userID, workspaceaccess.LevelRead); err != nil {
		return nil, err
	}
	canEdit := requireWorkspaceLevel(ctx, h.db, workspaceID, userID, workspaceaccess.LevelEdit) == nil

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
	if body.Days, err = h.days(ctx, workspace, now, canEdit); err != nil {
		return nil, err
	}
	if body.Failed, err = h.failed(ctx, workspaceID); err != nil {
		return nil, err
	}
	if body.Week, err = h.week(ctx, workspaceID, now); err != nil {
		return nil, err
	}
	if !canEdit {
		return &GetTodayOutput{Body: body}, nil
	}
	if h.engagement != nil {
		items, total, err := h.engagement.ListWaiting(ctx, workspaceActor(ctx, userID), workspaceID, todayWaitingLimit)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load waiting replies")
		}
		body.Waiting = &TodayWaiting{Items: items, Total: total}
	}
	drafts, err := h.posts(ctx, workspaceID, func(q *bun.SelectQuery) *bun.SelectQuery {
		return publicationActivityBucketQuery(q, "draft").Where("publication.scheduled_at IS NULL").
			Order("publication.updated_at DESC", "publication.id DESC").Limit(todayDraftLimit)
	}, false)
	if err != nil {
		return nil, err
	}
	repeats, err := h.repeats(ctx, workspaceID, now)
	if err != nil {
		return nil, err
	}
	notes, err := h.notes(ctx, workspaceID, now)
	if err != nil {
		return nil, err
	}
	body.Drafts, body.Repeats, body.Notes = &drafts, &repeats, &notes
	return &GetTodayOutput{Body: body}, nil
}

// posts loads the publications a query selects as the lists return them, with
// an external application's account grants applied.
func (h *TodayHandler) posts(ctx context.Context, workspaceID string, choose func(*bun.SelectQuery) *bun.SelectQuery, results bool) ([]PublicationResponse, error) {
	var rows []models.Publication
	query := h.db.NewSelect().Model(&rows).ModelTableExpr("publications AS publication").
		Where("publication.workspace_id = ?", workspaceID)
	if err := choose(query).Scan(ctx); err != nil {
		return nil, huma.Error500InternalServerError("failed to load posts")
	}
	page, err := h.publications.loadPublicationResponses(ctx, rows)
	if err != nil {
		return nil, err
	}
	if err := h.publications.filterExternalPublicationPage(ctx, page); err != nil {
		return nil, err
	}
	if results {
		if err := attachHeadlineMetrics(ctx, h.db, workspaceID, page); err != nil {
			return nil, err
		}
	}
	return slices.Clip(append([]PublicationResponse{}, page...)), nil
}

func (h *TodayHandler) days(ctx context.Context, workspace models.Workspace, now time.Time, canEdit bool) ([]TodayDay, error) {
	midnight := func(offset int) time.Time {
		return time.Date(now.Year(), now.Month(), now.Day()+offset, 0, 0, 0, 0, now.Location())
	}
	var plan postingPlan
	if canEdit {
		var err error
		if plan, err = loadPostingPlan(ctx, h.db, workspace.ID, midnight(0), now.Location(), workspace.RandomDelayMinutes); err != nil {
			return nil, huma.Error500InternalServerError(err.Error())
		}
	}
	days := make([]TodayDay, 0, 2)
	for offset := range 2 {
		start, end := midnight(offset), midnight(offset+1)
		posts, err := h.posts(ctx, workspace.ID, func(q *bun.SelectQuery) *bun.SelectQuery {
			return q.
				Where("publication.status <> ?", models.PublicationStatusReady).
				Where(publicationCalendarOccurrenceSQL+" >= ?", start).
				Where(publicationCalendarOccurrenceSQL+" < ?", end).
				OrderExpr(publicationCalendarOccurrenceSQL + " ASC").Order("publication.id ASC").
				Limit(todayPostLimit)
		}, true)
		if err != nil {
			return nil, err
		}
		day := TodayDay{
			Date: start.Format(time.DateOnly), StartsAt: start.UTC().Format(time.RFC3339), EndsAt: end.UTC().Format(time.RFC3339),
			Posts: posts, FreeTimes: []FreePostingTime{},
		}
		for _, free := range plan.freeOn(start, now) {
			day.FreeTimes = append(day.FreeTimes, FreePostingTime{
				At: free.when.UTC().Format(time.RFC3339), Date: day.Date, Time: free.when.Format("15:04"),
			})
		}
		days = append(days, day)
	}
	return days, nil
}

func (h *TodayHandler) failed(ctx context.Context, workspaceID string) (TodayFailed, error) {
	total, err := publicationActivityBucketQuery(h.db.NewSelect().Model((*models.Publication)(nil)).
		ModelTableExpr("publications AS publication").Where("publication.workspace_id = ?", workspaceID), "failed").Count(ctx)
	if err != nil {
		return TodayFailed{}, huma.Error500InternalServerError("failed to count failed posts")
	}
	posts, err := h.posts(ctx, workspaceID, func(q *bun.SelectQuery) *bun.SelectQuery {
		return publicationActivityBucketQuery(q, "failed").
			OrderExpr("COALESCE(publication.actual_run_at, publication.scheduled_at, publication.updated_at) DESC").
			Order("publication.id DESC").Limit(todayFailedLimit)
	}, false)
	return TodayFailed{Posts: posts, Total: int(total)}, err
}

// week compares the last seven local days, today included, with the same span
// before them, so a morning is never measured against whole days.
func (h *TodayHandler) week(ctx context.Context, workspaceID string, now time.Time) (TodayWeek, error) {
	start := time.Date(now.Year(), now.Month(), now.Day()-todayWeekDays+1, 0, 0, 0, 0, now.Location())
	sent, err := h.countDaily(ctx, start, now, h.db.NewSelect().Table("publications").
		ColumnExpr("COALESCE(actual_run_at, scheduled_at, updated_at) AS at").
		Where("workspace_id = ? AND status = ?", workspaceID, models.PublicationStatusPublished))
	if err != nil {
		return TodayWeek{}, huma.Error500InternalServerError("failed to count sent posts")
	}
	answered, err := h.countDaily(ctx, start, now, h.db.NewSelect().Table("engagement_items").
		ColumnExpr("replied_at AS at").Where("workspace_id = ? AND NOT is_ours AND replied_at IS NOT NULL", workspaceID))
	if err != nil {
		return TodayWeek{}, huma.Error500InternalServerError("failed to count replies")
	}
	week := TodayWeek{Sent: sent, Answered: &answered}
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
		PublicationID: top.PublicationID, Title: cmp.Or(strings.TrimSpace(top.Title), strings.TrimSpace(top.Excerpt)),
		Platforms: []string{top.Platform}, Reached: top.Visibility.Value,
	}
	for _, post := range overview.Posts {
		if post.PublicationID == top.PublicationID {
			best.Title = cmp.Or(post.Title, best.Title)
			best.MediaID, best.MediaType = post.MediaID, post.MediaType
		}
	}
	return best
}

// countDaily counts the moments a query lists per local day since start, and
// in the equally long span before start.
func (h *TodayHandler) countDaily(ctx context.Context, start, now time.Time, moments *bun.SelectQuery) (TodayCount, error) {
	previousStart := start.Add(-now.Sub(start))
	count := TodayCount{Daily: make([]int64, todayWeekDays)}
	var rows []struct {
		Day   string `bun:"day"`
		Count int64  `bun:"count"`
	}
	err := h.db.NewSelect().TableExpr("(?) AS moment", moments).
		ColumnExpr("CASE WHEN moment.at < ? THEN '' ELSE to_char(moment.at AT TIME ZONE ?, 'YYYY-MM-DD') END AS day", start, now.Location().String()).
		ColumnExpr("count(*) AS count").
		Where("moment.at >= ? AND moment.at <= ?", previousStart, now).
		GroupExpr("1").Scan(ctx, &rows)
	if err != nil {
		return count, err
	}
	previous := int64(0)
	for _, row := range rows {
		if row.Day == "" {
			previous = row.Count
			continue
		}
		count.Value += row.Count
		for day := range todayWeekDays {
			if start.AddDate(0, 0, day).Format(time.DateOnly) == row.Day {
				count.Daily[day] = row.Count
			}
		}
	}
	count.Previous = &previous
	return count, nil
}

// repeats returns the older posts with the best stored results.
func (h *TodayHandler) repeats(ctx context.Context, workspaceID string, now time.Time) ([]PublicationResponse, error) {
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
		return []PublicationResponse{}, nil
	}
	posts, err := h.posts(ctx, workspaceID, func(q *bun.SelectQuery) *bun.SelectQuery {
		return q.Where("publication.id IN (?)", bun.List(ids))
	}, true)
	slices.SortFunc(posts, func(a, b PublicationResponse) int {
		return cmp.Compare(slices.Index(ids, a.ID), slices.Index(ids, b.ID))
	})
	return posts, err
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
