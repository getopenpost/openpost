package platform

import (
	"context"
	"slices"
)

// BatchContentAnalyticsAdapter can read several posts' lifetime counters in
// one provider request. Results are keyed by provider post ID. An absent ID
// is unavailable, whereas a present ID with no counters is still pending.
type BatchContentAnalyticsAdapter interface {
	ContentAnalyticsBatchSize() int
	FetchContentAnalyticsBatch(ctx context.Context, accessToken string, ids []string) (map[string]AnalyticsValues, error)
}

// A rendition can span a thread. Only that caller wants one combined total.
func aggregateContentAnalytics(ctx context.Context, adapter BatchContentAnalyticsAdapter, token string, ids []string) (AnalyticsValues, error) {
	total := AnalyticsValues{}
	found := false
	for batch := range slices.Chunk(uniqueNonEmpty(ids), adapter.ContentAnalyticsBatchSize()) {
		results, err := adapter.FetchContentAnalyticsBatch(ctx, token, batch)
		if err != nil {
			return nil, err
		}
		for _, values := range results {
			found = true
			AddAnalyticsValues(total, values)
		}
	}
	if !found {
		return nil, NewAnalyticsError(AnalyticsStatusNotFound, "content_not_found")
	}
	return total, nil
}

// Only a single result for a single request can omit its ID. Never attribute
// counters by position, or count duplicate or unrelated provider results.
func matchAnalyticsID(ids []string, seen map[string]AnalyticsValues, id string, count int) (string, bool) {
	if id == "" && len(ids) == 1 && count == 1 {
		id = ids[0]
	}
	_, duplicate := seen[id]
	return id, !duplicate && id != "" && slices.Contains(ids, id)
}
