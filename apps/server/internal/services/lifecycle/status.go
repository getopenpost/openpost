package lifecycle

import (
	"context"
	"fmt"
	"time"

	"github.com/openpost/backend/internal/deliveryfailure"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

// PublicationState is what a post's destinations say about it right now.
type PublicationState struct {
	Status     string
	Renditions []models.Rendition
	// Unsettled means another outcome will follow by itself, because a delivery
	// runs, is due, waits for its next attempt or is being processed by its
	// provider. A TikTok post that waits in its author's inbox may stay there
	// for weeks and does not count.
	Unsettled bool
}

// LoadPublicationState derives a post's status from its destinations. Each
// destination has its own job, so one that is due while a sibling finishes
// still counts as under way. excludeJobID names the caller's own job, which
// is not about to send its destination again right now. The caller holds the publication row
// lock, which keeps concurrent destinations from storing an older answer.
func LoadPublicationState(ctx context.Context, db bun.IDB, publicationID, excludeJobID string) (PublicationState, error) {
	state := PublicationState{}
	if err := db.NewSelect().Model(&state.Renditions).
		Where("publication_id = ?", publicationID).
		Order("position ASC", "id ASC").
		Scan(ctx); err != nil {
		return state, fmt.Errorf("load destinations of publication %s: %w", publicationID, err)
	}
	jobs, err := loadDeliveryJobs(ctx, db, publicationID, excludeJobID)
	if err != nil {
		return state, err
	}
	hasFailed, hasPublishing, allPublished := false, false, len(state.Renditions) > 0
	for _, rendition := range state.Renditions {
		allPublished = allPublished && rendition.Status == models.RenditionStatusPublished
		switch rendition.Status {
		case models.RenditionStatusFailed:
			hasFailed = true
			state.Unsettled = state.Unsettled || (rendition.ErrorRetryable && jobs.queued(rendition.ID))
		case models.RenditionStatusPublishing:
			hasPublishing = true
			state.Unsettled = state.Unsettled || rendition.ErrorCode != deliveryfailure.CodeTikTokInbox
		case models.RenditionStatusScheduled:
			if jobs.due(rendition.ID) {
				hasPublishing, state.Unsettled = true, true
			}
		}
	}
	switch {
	case allPublished:
		state.Status = models.PublicationStatusPublished
	case hasPublishing:
		state.Status = models.PublicationStatusPublishing
	case hasFailed:
		state.Status = models.PublicationStatusFailed
	default:
		state.Status = models.PublicationStatusScheduled
	}
	return state, nil
}

// deliveryJobs says which destinations of a post have a waiting or running
// job, and whether it is due.
type deliveryJobs map[string]bool

// A job from an older release may name no destination and covers all of them.
func (jobs deliveryJobs) due(renditionID string) bool { return jobs[renditionID] || jobs[""] }

func (jobs deliveryJobs) queued(renditionID string) bool {
	_, own := jobs[renditionID]
	_, shared := jobs[""]
	return own || shared
}

func loadDeliveryJobs(ctx context.Context, db bun.IDB, publicationID, excludeJobID string) (deliveryJobs, error) {
	var rows []struct {
		ID          string
		RenditionID string
		Due         bool
	}
	if err := db.NewSelect().Model((*models.Job)(nil)).
		ColumnExpr("id, COALESCE(payload ->> 'rendition_id', '') AS rendition_id").
		ColumnExpr("(status = ? OR run_at <= ?) AS due", jobregistry.StatusProcessing, time.Now().UTC()).
		Where("type = ? AND scope_id = ?", jobregistry.TypePublishPublication, publicationID).
		Where("COALESCE(payload ->> 'action', '') = ''").
		Where("status IN (?)", bun.List([]string{jobregistry.StatusProcessing, jobregistry.StatusPending})).
		Scan(ctx, &rows); err != nil {
		return nil, fmt.Errorf("load deliveries of publication %s: %w", publicationID, err)
	}
	jobs := make(deliveryJobs, len(rows))
	for _, row := range rows {
		jobs[row.RenditionID] = jobs[row.RenditionID] || (row.Due && row.ID != excludeJobID)
	}
	return jobs, nil
}
