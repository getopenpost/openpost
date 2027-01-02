package handlers

import (
	"context"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	analyticsservice "github.com/openpost/backend/internal/services/analytics"
	"github.com/openpost/backend/internal/services/externalapps"
	"github.com/openpost/backend/internal/services/publicationauth"
	publicationservice "github.com/openpost/backend/internal/services/publications"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/textsearch"
	"github.com/uptrace/bun"
)

// Matches the expression index in 0087_calendar_drafts.sql.
const publicationCalendarOccurrenceSQL = `CASE
	WHEN publication.status = 'published' THEN COALESCE(publication.actual_run_at, publication.scheduled_at, publication.updated_at, publication.created_at)
	ELSE publication.scheduled_at
END`

// The queue lists posts in the order they go out. A post without a date is
// already on its way and keeps the time it was created.
const publicationQueueTimeSQL = "COALESCE(publication.scheduled_at, publication.created_at)"

func publicationQueueTime(publication models.Publication) time.Time {
	if publication.ScheduledAt.IsZero() {
		return publication.CreatedAt
	}
	return publication.ScheduledAt
}

type publicationListRange struct {
	createdFrom    time.Time
	createdBefore  time.Time
	calendarOrder  bool
	calendarFrom   time.Time
	calendarBefore time.Time
}

// listPublicationsPage lists a workspace's posts. A non-empty reviewerID
// confines the page and its counts to that review-only approver's review scope.
func (h *PublicationHandler) listPublicationsPage(ctx context.Context, input *ListPublicationsInput, reviewerID string) (*PublicationListOutput, error) {
	limit, pageCursor, ranges, err := validatePublicationListInput(input)
	if err != nil {
		return nil, err
	}

	total, err := publicationListQuery(h.db, (*models.Publication)(nil), input, ranges, middleware.Actor(ctx), reviewerID).Count(ctx)
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to count publications", err)
	}

	var publications []models.Publication
	queueOrder := !ranges.calendarOrder && input.ActivityBucket == "scheduled"
	query := orderPublicationPage(publicationListQuery(h.db, &publications, input, ranges, middleware.Actor(ctx), reviewerID), ranges.calendarOrder, queueOrder, pageCursor)
	if input.Cursor == "" {
		query = query.Offset(int64(input.Offset))
	}
	scanLimit := limit
	if input.Cursor != "" {
		scanLimit++
	}
	if err := query.Limit(int64(scanLimit)).Scan(ctx); err != nil {
		return nil, huma.Error500InternalServerError("failed to list publications", err)
	}
	cursorHasMore := input.Cursor != "" && len(publications) > limit
	if cursorHasMore {
		publications = publications[:limit]
	}
	body, err := h.loadPublicationResponses(ctx, publications)
	if err != nil {
		return nil, err
	}

	nextOffset := input.Offset + len(body)
	hasMore := int64(nextOffset) < total
	if input.Cursor != "" {
		hasMore = cursorHasMore
	}
	nextCursor := ""
	if !ranges.calendarOrder && hasMore && len(publications) > 0 {
		last := publications[len(publications)-1]
		position := last.CreatedAt
		if queueOrder {
			position = publicationQueueTime(last)
		}
		nextCursor = encodeTimestampIDCursor(position, last.ID)
	}
	return &PublicationListOutput{
		TotalCount: int(total),
		Limit:      limit,
		Offset:     input.Offset,
		NextOffset: nextOffset,
		NextCursor: nextCursor,
		HasMore:    hasMore,
		Body:       body,
	}, nil
}

// orderPublicationPage sorts one page and starts it after the cursor.
func orderPublicationPage(query *bun.SelectQuery, calendarOrder, queueOrder bool, after *timestampIDCursor) *bun.SelectQuery {
	switch {
	case calendarOrder:
		return query.OrderExpr(publicationCalendarOccurrenceSQL + " ASC").Order("publication.id ASC")
	case queueOrder:
		query = query.OrderExpr(publicationQueueTimeSQL + " ASC").Order("publication.id ASC")
		if after != nil {
			query = query.Where("("+publicationQueueTimeSQL+", publication.id) > (?, ?)", after.Timestamp, after.ID)
		}
	default:
		query = query.Order("publication.created_at DESC", "publication.id DESC")
		if after != nil {
			query = query.Where(
				"(publication.created_at, publication.id) < (?, ?)",
				after.Timestamp,
				after.ID,
			)
		}
	}
	return query
}

// attachHeadlineMetrics adds stored results to the published posts of one page
// with a single primary-key read bounded by the page's destinations.
func attachHeadlineMetrics(ctx context.Context, db bun.IDB, workspaceID string, page []PublicationResponse) error {
	publicationByRendition := map[string]string{}
	for index := range page {
		if page[index].Status != models.PublicationStatusPublished {
			continue
		}
		for _, rendition := range page[index].Renditions {
			publicationByRendition[rendition.ID] = page[index].ID
		}
	}
	headlines, err := analyticsservice.LoadHeadlines(ctx, db, workspaceID, publicationByRendition)
	if err != nil {
		return huma.Error500InternalServerError("failed to load publication results")
	}
	for index := range page {
		if headline, ok := headlines[page[index].ID]; ok {
			page[index].HeadlineMetric = &publicationservice.PublicationHeadlineMetric{Kind: headline.Kind, Value: headline.Value}
		}
	}
	return nil
}

func validatePublicationListInput(input *ListPublicationsInput) (int, *timestampIDCursor, publicationListRange, error) {
	if input.Offset < 0 {
		return 0, nil, publicationListRange{}, huma.Error400BadRequest("offset must be greater than or equal to 0")
	}
	if input.Status != "" && input.ActivityBucket != "" {
		return 0, nil, publicationListRange{}, huma.Error400BadRequest("status and activity_bucket cannot be used together")
	}
	cursorValue := strings.TrimSpace(input.Cursor)
	if cursorValue != "" && input.Offset != 0 {
		return 0, nil, publicationListRange{}, huma.Error400BadRequest("cursor and offset cannot be used together")
	}
	limit := input.Limit
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	ranges, err := parsePublicationListRanges(input)
	if err != nil {
		return 0, nil, publicationListRange{}, err
	}
	if err := validatePublicationListRanges(ranges, cursorValue); err != nil {
		return 0, nil, publicationListRange{}, err
	}
	cursor, err := parsePublicationListCursor(cursorValue)
	if err != nil {
		return 0, nil, publicationListRange{}, err
	}
	return limit, cursor, ranges, nil
}

func parsePublicationListRanges(input *ListPublicationsInput) (publicationListRange, error) {
	ranges := publicationListRange{}
	fields := []struct {
		value  string
		name   string
		target *time.Time
	}{
		{value: input.CreatedFrom, name: "created_from", target: &ranges.createdFrom},
		{value: input.CreatedBefore, name: "created_before", target: &ranges.createdBefore},
		{value: input.CalendarFrom, name: "calendar_from", target: &ranges.calendarFrom},
		{value: input.CalendarBefore, name: "calendar_before", target: &ranges.calendarBefore},
	}
	for _, field := range fields {
		parsed, err := parseOptionalRFC3339(field.value)
		if err != nil {
			return publicationListRange{}, huma.Error400BadRequest(field.name + " must use RFC3339")
		}
		*field.target = parsed
	}
	ranges.calendarOrder = input.CalendarOrder || !ranges.calendarFrom.IsZero()
	return ranges, nil
}

func validatePublicationListRanges(ranges publicationListRange, cursorValue string) error {
	if ranges.calendarFrom.IsZero() != ranges.calendarBefore.IsZero() {
		return huma.Error400BadRequest("calendar_from and calendar_before must be used together")
	}
	if !ranges.calendarFrom.IsZero() && !ranges.calendarFrom.Before(ranges.calendarBefore) {
		return huma.Error400BadRequest("calendar_from must be before calendar_before")
	}
	if !ranges.createdFrom.IsZero() && !ranges.createdBefore.IsZero() && !ranges.createdFrom.Before(ranges.createdBefore) {
		return huma.Error400BadRequest("created_from must be before created_before")
	}
	if ranges.calendarOrder && (!ranges.createdFrom.IsZero() || !ranges.createdBefore.IsZero()) {
		return huma.Error400BadRequest("calendar and creation ranges cannot be combined")
	}
	if ranges.calendarOrder && cursorValue != "" {
		return huma.Error400BadRequest("calendar ranges use offset pagination")
	}
	return nil
}

func parsePublicationListCursor(value string) (*timestampIDCursor, error) {
	if value == "" {
		return nil, nil
	}
	parsed, err := parseTimestampIDCursor(value)
	if err != nil {
		return nil, huma.Error400BadRequest("The page link has expired. Reload the list and try again.")
	}
	return &parsed, nil
}

func publicationListQuery(
	db bun.IDB,
	model interface{},
	input *ListPublicationsInput,
	ranges publicationListRange,
	actor workspaceaccess.ActorFacts,
	reviewerID string,
) *bun.SelectQuery {
	query := db.NewSelect().
		Model(model).
		ModelTableExpr("publications AS publication").
		Where("publication.workspace_id = ?", input.WorkspaceID).
		Where("?", externalapps.SeesPost(actor, "publication.id"))
	if reviewerID != "" {
		query = publicationauth.ScopeToReviewer(query, "publication.id", reviewerID)
	}
	// Filters look only at destinations the caller may see, so a match never
	// tells an application about the others.
	visible := externalapps.SeesAccount(actor, "rendition.social_account_id")
	if input.ActivityBucket != "" {
		query = publicationActivityBucketQuery(query, input.ActivityBucket)
	} else if input.Status != "" {
		query = query.Where("publication.status = ?", input.Status)
	}
	if input.ContentProfile != "" {
		query = query.Where("publication.content_profile = ?", input.ContentProfile)
	}
	if platform := strings.TrimSpace(input.Platform); platform != "" {
		query = query.Where("EXISTS (SELECT 1 FROM renditions AS rendition WHERE rendition.publication_id = publication.id AND rendition.platform = ? AND ?)", platform, visible)
	}
	if input.AccountID != "" {
		query = query.Where("EXISTS (SELECT 1 FROM renditions AS rendition WHERE rendition.publication_id = publication.id AND rendition.social_account_id = ? AND ?)", input.AccountID, visible)
	}
	if input.RenditionID != "" {
		query = query.Where("publication.id = (SELECT rendition.publication_id FROM renditions AS rendition WHERE rendition.id = ? AND ?)", input.RenditionID, visible)
	}
	if search := strings.TrimSpace(input.Search); search != "" {
		query = query.Where(textsearch.Posts("publication.id"), input.WorkspaceID, search, search, search, visible)
	}
	if !ranges.createdFrom.IsZero() {
		query = query.Where("publication.created_at >= ?", ranges.createdFrom)
	}
	if !ranges.createdBefore.IsZero() {
		query = query.Where("publication.created_at < ?", ranges.createdBefore)
	}
	if ranges.calendarOrder {
		query = query.
			Where("publication.status IN (?)", bun.List([]string{
				models.PublicationStatusDraft,
				models.PublicationStatusScheduled,
				models.PublicationStatusPublishing,
				models.PublicationStatusPublished,
				models.PublicationStatusFailed,
			})).
			Where("(publication.status <> ? OR publication.scheduled_at IS NOT NULL)", models.PublicationStatusDraft)
		if ranges.calendarFrom.IsZero() {
			query = query.Where(publicationCalendarOccurrenceSQL + " IS NOT NULL")
		} else {
			query = query.Where(publicationCalendarOccurrenceSQL+" >= ?", ranges.calendarFrom).
				Where(publicationCalendarOccurrenceSQL+" < ?", ranges.calendarBefore)
		}
	}
	return query
}

// publicationBucketSQL says which posts each tab of Posts holds. The list and
// the tab counts share it, so a number always matches its list.
var publicationBucketSQL = map[string]string{
	"scheduled": `(publication.status IN ('` + models.PublicationStatusScheduled + `', '` + models.PublicationStatusPublishing + `')
		OR (publication.status = '` + models.PublicationStatusReady + `' AND publication.scheduled_at IS NOT NULL))`,
	"published": `publication.status = '` + models.PublicationStatusPublished + `'`,
	"failed":    `(publication.status = '` + models.PublicationStatusFailed + `' AND publication.failure_dismissed_at IS NULL)`,
	"draft": `(publication.status = '` + models.PublicationStatusDraft + `'
		OR (publication.status = '` + models.PublicationStatusReady + `' AND publication.scheduled_at IS NULL))`,
}

func publicationActivityBucketQuery(query *bun.SelectQuery, bucket string) *bun.SelectQuery {
	condition, known := publicationBucketSQL[bucket]
	if !known {
		return query.Where("1 = 0")
	}
	return query.Where(condition)
}

// countActivityBuckets counts every tab of Posts in one pass.
func (h *PublicationHandler) countActivityBuckets(ctx context.Context, workspaceID, reviewerID string) (publicationservice.ListCounts, error) {
	var counts publicationservice.ListCounts
	query := h.db.NewSelect().
		TableExpr("publications AS publication").
		Where("publication.workspace_id = ?", workspaceID).
		Where("?", externalapps.SeesPost(middleware.Actor(ctx), "publication.id"))
	for bucket, condition := range publicationBucketSQL {
		query = query.ColumnExpr("COUNT(*) FILTER (WHERE "+condition+") AS ?", bun.Ident(bucket))
	}
	if reviewerID != "" {
		query = publicationauth.ScopeToReviewer(query, "publication.id", reviewerID)
	}
	if err := query.Scan(ctx, &counts); err != nil {
		return counts, huma.Error500InternalServerError("failed to count publications", err)
	}
	return counts, nil
}
