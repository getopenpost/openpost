package engagement

import (
	"context"
	"fmt"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/dataretention"
	"github.com/openpost/backend/internal/services/workspaceaccess"
)

// waitingOrderSQL puts what someone chose to come back to first, then what a
// reader would call a lead or a question, then everyone else.
const waitingOrderSQL = `CASE
	WHEN engagement_item.follow_up_at IS NOT NULL THEN 0
	WHEN EXISTS (SELECT 1` + visibleTriage + ` AND t.workspace_id=engagement_item.workspace_id AND t.engagement_item_id=engagement_item.id AND NOT t.labels_dismissed AND (t.needs_reply OR t.intent IN ('lead','question','support'))) THEN 1
	WHEN engagement_item.kind = 'review' OR engagement_item.body ~ '[?？؟]' THEN 1
	ELSE 2
END`

// ListWaiting returns the people who wrote and have no answer yet, the most
// valuable first and the oldest first within each group, with how many there
// are in all. It reads stored items only.
func (s *Service) ListWaiting(ctx context.Context, actor Actor, workspaceID string, limit int) ([]models.EngagementItem, int, error) {
	if err := s.authorize(ctx, workspaceID, actor, workspaceaccess.LevelRead); err != nil {
		return nil, 0, err
	}
	items := []models.EngagementItem{}
	query := s.db.NewSelect().Model(&items).
		Where("engagement_item.workspace_id = ?", workspaceID).
		Where("(engagement_item.platform <> 'youtube' OR engagement_item.last_seen_at > ?)", s.now().Add(-dataretention.YouTubeCacheAge)).
		Where("engagement_item.can_reply AND NOT engagement_item.is_ours AND NOT engagement_item.hidden").
		Where("engagement_item.replied_at IS NULL AND engagement_item.archived_at IS NULL AND engagement_item.deleted_at IS NULL").
		Where("(engagement_item.read_at IS NULL OR engagement_item.follow_up_at IS NOT NULL)").
		Where("NOT EXISTS (SELECT 1" + visibleTriage + " AND t.workspace_id=engagement_item.workspace_id AND t.engagement_item_id=engagement_item.id AND t.suspected_spam AND NOT t.spam_dismissed)")
	total, err := query.Clone().Count(ctx)
	if err != nil {
		return nil, 0, fmt.Errorf("count waiting replies: %w", err)
	}
	err = query.
		OrderExpr(waitingOrderSQL).
		OrderExpr("COALESCE(engagement_item.remote_created_at, engagement_item.created_at) ASC").
		Order("engagement_item.id ASC").
		Limit(int64(limit)).Scan(ctx)
	if err != nil {
		return nil, 0, fmt.Errorf("list waiting replies: %w", err)
	}
	if err := s.hydrateEngagementProviderURLs(ctx, items); err != nil {
		return nil, 0, err
	}
	return items, int(total), nil
}
