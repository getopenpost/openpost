package analytics

import (
	"context"
	"fmt"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/uptrace/bun"
)

const (
	HeadlineViews       = "views"
	HeadlineEngagements = "engagements"
)

// Headline is the one number a post list shows for a published post.
type Headline struct {
	Kind  string
	Value int64
}

// LoadHeadlines reads stored measurements for the given renditions and returns
// one number per publication. Views, by the same rule as the analytics
// overview, win over engagements, which stand in on networks that report no
// views. Publications without a compatible measurement are absent, never zero.
func LoadHeadlines(
	ctx context.Context,
	db bun.IDB,
	workspaceID string,
	publicationByRendition map[string]string,
) (map[string]Headline, error) {
	headlines := map[string]Headline{}
	if len(publicationByRendition) == 0 {
		return headlines, nil
	}
	ids := make([]string, 0, len(publicationByRendition))
	for renditionID := range publicationByRendition {
		ids = append(ids, stateID(subjectRendition, renditionID))
	}
	var states []models.AnalyticsSyncState
	if err := db.NewSelect().Model(&states).
		Column("subject_id", "platform", "metrics_json", "metric_metadata_json").
		Where("id IN (?)", bun.List(ids)).
		Where("workspace_id = ?", workspaceID).
		Scan(ctx); err != nil {
		return nil, fmt.Errorf("load publication headlines: %w", err)
	}

	views := map[string]MetricSummary{}
	engagements := map[string]MetricSummary{}
	for _, state := range states {
		publicationID := publicationByRendition[state.SubjectID]
		item := ContentOverview{Platform: state.Platform}
		item.Metrics, item.MetricMetadata = decodeAnalyticsMetrics(
			state.MetricsJSON, state.MetricMetadataJSON, platform.AnalyticsMetricSubjectContent, state.Platform,
		)
		seen := views[publicationID]
		addVisibility(&seen, projectedVisibility(item))
		views[publicationID] = seen
		// YouTube's terms keep its actions out of cross-network totals.
		if item.Platform == "youtube" {
			continue
		}
		if values := compatibleContentValues(item.Metrics, item.MetricMetadata); platform.HasEngagementMetric(values) {
			acted := engagements[publicationID]
			acted.Value += platform.EngagementTotal(values)
			acted.Measured++
			engagements[publicationID] = acted
		}
	}
	for publicationID, summary := range engagements {
		if summary.Measured > 0 {
			headlines[publicationID] = Headline{Kind: HeadlineEngagements, Value: summary.Value}
		}
	}
	for publicationID, summary := range views {
		if summary.Measured > 0 {
			headlines[publicationID] = Headline{Kind: HeadlineViews, Value: summary.Value}
		}
	}
	return headlines, nil
}
