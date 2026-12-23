package analytics

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/openpost/backend/internal/models"
)

// PostResults returns the stored result of each published output of one post,
// compared with its account's usual as the overview compares its highlights.
// Outputs are compared by visibility, or by engagement where the network
// reports no visibility. A post that is not published has no results.
func (s *Service) PostResults(ctx context.Context, workspaceID, publicationID string) ([]ContentOverview, error) {
	if err := s.admitOverviewRead(ctx, workspaceID, 0, OverviewOptions{}); err != nil {
		return nil, err
	}
	results := []ContentOverview{}
	var publishedAt time.Time
	err := s.db.NewSelect().Model((*models.Publication)(nil)).
		ColumnExpr("COALESCE(actual_run_at, updated_at)").
		Where("workspace_id = ?", workspaceID).
		Where("id = ?", publicationID).
		Scan(ctx, &publishedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return results, nil
	}
	if err != nil {
		return nil, fmt.Errorf("find analytics post: %w", err)
	}
	_, accountByID, err := s.loadOverviewAccounts(ctx, workspaceID)
	if err != nil {
		return nil, err
	}
	now := s.now()
	// The range is half open, so the smallest step holds this post at any age.
	results, err = s.loadManagedContent(ctx, workspaceID, publishedAt, publishedAt.Add(time.Microsecond), nil, accountByID, now)
	if err != nil {
		return nil, err
	}
	results = slices.DeleteFunc(results, func(item ContentOverview) bool { return item.PublicationID != publicationID })
	projectContentVisibility(results)
	population, err := s.loadUsualPopulation(ctx, workspaceID, results, now, accountByID, now)
	if err != nil {
		return nil, err
	}
	for _, order := range []string{"visibility", "engagement"} {
		compared := []ContentOverview{}
		for _, item := range results {
			if contentMetricKnown(item, order) && (order == "visibility" || item.Visibility == nil) {
				compared = append(compared, item)
			}
		}
		addUsualResults(compared, population, order)
		for _, item := range compared {
			index := slices.IndexFunc(results, func(result ContentOverview) bool { return result.RenditionID == item.RenditionID })
			results[index].Usual = item.Usual
		}
	}
	return results, nil
}
