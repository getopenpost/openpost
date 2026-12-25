package analytics

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/textutil"
	"github.com/uptrace/bun/dialect/pgdialect"
)

type decodedAnalyticsSnapshot struct {
	values   platform.AnalyticsValues
	metadata map[string]platform.AnalyticsMetricMetadata
}

// renditionTrendRow is one stored content measurement reduced in SQL: either
// the last measurement before the range (the baseline) or the last
// measurement of one Workspace-local day inside it.
type renditionTrendRow struct {
	RenditionID        string `bun:"rendition_id"`
	PublicationID      string `bun:"publication_id"`
	SocialAccountID    string `bun:"social_account_id"`
	Platform           string `bun:"platform"`
	MetricsJSON        string `bun:"metrics_json"`
	MetricMetadataJSON string `bun:"metric_metadata_json"`
	Baseline           bool   `bun:"baseline"`
	Day                string `bun:"day"`
	Username           string `bun:"account_username"`
}

// trendPost is what a chart needs to know about a post. It is read once per
// post, because a post has a row for every destination and day.
type trendPost struct {
	label       string
	publishedAt time.Time
}

// renditionTrendQuery keeps the last snapshot per rendition and local day
// (DISTINCT ON) plus each rendition's last snapshot before the range, so Go
// only compares one row per rendition-day instead of the whole history.
// Rows are ordered per rendition with the baseline first. IDs sort as bytes,
// because comparing them by the rules of a language took most of the query.
const renditionTrendQuery = `
WITH daily AS (
	SELECT DISTINCT ON (s.rendition_id COLLATE "C", local_day) s.rendition_id, s.publication_id, s.social_account_id,
		s.platform, s.metrics_json, s.metric_metadata_json, s.captured_at, local_day
	FROM analytics_rendition_snapshots AS s
	CROSS JOIN LATERAL (SELECT (s.captured_at AT TIME ZONE ?tz)::date AS local_day) AS d
	WHERE s.workspace_id = ?workspace AND s.platform <> 'youtube' AND s.captured_at >= ?start AND s.captured_at < ?end
		AND (cardinality(?accounts::text[]) = 0 OR s.social_account_id = ANY(?accounts::text[]))
	ORDER BY s.rendition_id COLLATE "C", local_day, s.captured_at DESC, s.id COLLATE "C" DESC
), baseline AS (
	SELECT b.*
	FROM (SELECT DISTINCT rendition_id FROM daily) AS r
	CROSS JOIN LATERAL (
		SELECT * FROM analytics_rendition_snapshots AS p
		WHERE p.rendition_id = r.rendition_id AND p.workspace_id = ?workspace AND p.captured_at < ?start
			AND (cardinality(?accounts::text[]) = 0 OR p.social_account_id = ANY(?accounts::text[]))
		ORDER BY p.captured_at DESC, p.id DESC
		LIMIT 1
	) AS b
), measured AS (
	SELECT rendition_id, publication_id, social_account_id, platform, metrics_json, metric_metadata_json,
		captured_at, true AS baseline, '' AS day
	FROM baseline
	UNION ALL
	SELECT rendition_id, publication_id, social_account_id, platform, metrics_json, metric_metadata_json,
		captured_at, false, to_char(local_day, 'YYYY-MM-DD')
	FROM daily
)
SELECT m.rendition_id, m.publication_id, m.social_account_id, m.platform,
	m.metrics_json::text AS metrics_json, m.metric_metadata_json::text AS metric_metadata_json, m.baseline, m.day,
	COALESCE(a.account_username, '') AS account_username
FROM measured AS m
LEFT JOIN social_accounts AS a ON a.id = m.social_account_id
ORDER BY m.rendition_id COLLATE "C", m.captured_at`

func (s *Service) loadDailyContentTrends(
	ctx context.Context,
	workspaceID string,
	start, end time.Time,
	accountIDs []string,
	location *time.Location,
) ([]DailyBreakdownPoint, []DailyBreakdownPoint, []DailyBreakdownPoint, error) {
	var rows []renditionTrendRow
	if err := s.db.NewRaw(renditionTrendQuery, newTrendQueryArgs(workspaceID, start, end, accountIDs, location)).Scan(ctx, &rows); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, nil, nil, fmt.Errorf("list rendition analytics trend: %w", err)
	}
	posts, err := s.loadTrendPosts(ctx, workspaceID, rows)
	if err != nil {
		return nil, nil, nil, err
	}
	engagementByDate := map[string][]DailyBreakdownItem{}
	viewsByDate := map[string][]DailyBreakdownItem{}
	visibilityByDate := map[string][]DailyBreakdownItem{}
	for first := 0; first < len(rows); {
		last := first + 1
		for last < len(rows) && rows[last].RenditionID == rows[first].RenditionID {
			last++
		}
		appendRenditionTrend(rows[first:last], posts[rows[first].PublicationID], start, engagementByDate, viewsByDate, visibilityByDate)
		first = last
	}
	return orderedDailyBreakdown(engagementByDate), orderedDailyBreakdown(viewsByDate), orderedDailyBreakdown(visibilityByDate), nil
}

func (s *Service) loadTrendPosts(ctx context.Context, workspaceID string, rows []renditionTrendRow) (map[string]trendPost, error) {
	ids := make([]string, 0, len(rows))
	for _, row := range rows {
		ids = append(ids, row.PublicationID)
	}
	slices.Sort(ids)
	var publications []struct {
		ID            string    `bun:"id"`
		Title         string    `bun:"title"`
		SourceText    string    `bun:"source_text"`
		SourceContent string    `bun:"source_content"`
		PublishedAt   time.Time `bun:"published_at"`
	}
	err := s.db.NewRaw(`
SELECT p.id, p.title, p.source_text, p.source_content, COALESCE(p.actual_run_at, p.updated_at) AS published_at
FROM unnest(?::text[]) AS wanted (id)
JOIN publications AS p ON p.id = wanted.id
WHERE p.workspace_id = ?`, pgdialect.Array(slices.Compact(ids)), workspaceID).Scan(ctx, &publications)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("list analytics trend posts: %w", err)
	}
	posts := make(map[string]trendPost, len(publications))
	for _, publication := range publications {
		firstLine, _, _ := strings.Cut(textutil.FirstNonEmpty(publication.Title, publication.SourceText, publication.SourceContent), "\n")
		posts[publication.ID] = trendPost{label: shortTitle(firstLine), publishedAt: publication.PublishedAt}
	}
	return posts, nil
}

// trendQueryArgs are the named arguments of the trend and follower queries.
type trendQueryArgs struct {
	TZ        string    `bun:"tz"`
	Workspace string    `bun:"workspace"`
	Start     time.Time `bun:"start"`
	End       time.Time `bun:"end"`
	Accounts  []string  `bun:"accounts,array"`
}

func newTrendQueryArgs(workspaceID string, start, end time.Time, accountIDs []string, location *time.Location) *trendQueryArgs {
	if accountIDs == nil {
		accountIDs = []string{}
	}
	return &trendQueryArgs{TZ: location.String(), Workspace: workspaceID, Start: start, End: end, Accounts: accountIDs}
}

// appendRenditionTrend turns one rendition's baseline and daily rows into
// day deltas. Deltas stay in Go because comparability depends on provider
// metric metadata (units, aggregation, visibility basis) owned by platform.
func appendRenditionTrend(
	history []renditionTrendRow,
	post trendPost,
	start time.Time,
	engagementByDate map[string][]DailyBreakdownItem,
	viewsByDate map[string][]DailyBreakdownItem,
	visibilityByDate map[string][]DailyBreakdownItem,
) {
	head := history[0]
	var previous *decodedAnalyticsSnapshot
	for _, snapshot := range history {
		values, metadata := decodeAnalyticsMetrics(
			snapshot.MetricsJSON,
			snapshot.MetricMetadataJSON,
			platform.AnalyticsMetricSubjectContent,
			snapshot.Platform,
		)
		current := &decodedAnalyticsSnapshot{values: values, metadata: metadata}
		if snapshot.Baseline {
			previous = current
			continue
		}
		if previous == nil && post.publishedAt.Before(start) {
			previous = current
			continue
		}
		item := DailyBreakdownItem{
			AccountID: snapshot.SocialAccountID, Key: snapshot.RenditionID, Label: post.label, Platform: snapshot.Platform,
			PublicationID: snapshot.PublicationID,
		}
		var engagementDelta int64
		engagementMeasured := false
		for _, metric := range engagementProjectionMetricNames(current.values) {
			if delta, measured := comparableContentMetricDelta(current.values, current.metadata, previous, metric); measured {
				engagementDelta += delta
				engagementMeasured = true
			}
		}
		if engagementMeasured {
			engagementByDate[snapshot.Day] = append(engagementByDate[snapshot.Day], withTrendValue(item, engagementDelta, head.Username))
		}
		if viewsDelta, measured := comparableContentMetricDelta(current.values, current.metadata, previous, platform.MetricViews); measured {
			viewsByDate[snapshot.Day] = append(viewsByDate[snapshot.Day], withTrendValue(item, viewsDelta, head.Username))
		}
		if delta, measured := visibilitySnapshotDelta(snapshot.Platform, current, previous); measured {
			visibilityByDate[snapshot.Day] = append(visibilityByDate[snapshot.Day], withTrendValue(item, delta, head.Username))
		}
		previous = current
	}
}

func comparableContentMetricDelta(
	current platform.AnalyticsValues,
	currentMetadata map[string]platform.AnalyticsMetricMetadata,
	previous *decodedAnalyticsSnapshot,
	metric string,
) (int64, bool) {
	currentValue, ok := compatibleCountMetricValue(
		current,
		currentMetadata,
		metric,
		platform.AnalyticsMetricAggregationLifetimeTotal,
	)
	if !ok {
		return 0, false
	}
	if previous == nil {
		return currentValue, true
	}
	previousValue, ok := compatibleCountMetricValue(
		previous.values,
		previous.metadata,
		metric,
		platform.AnalyticsMetricAggregationLifetimeTotal,
	)
	if !ok {
		return 0, false
	}
	return currentValue - previousValue, true
}

func withTrendValue(item DailyBreakdownItem, value int64, username string) DailyBreakdownItem {
	item.Value = value
	if item.Label == "" {
		item.Label = username
	}
	return item
}

func orderedDailyBreakdown(byDate map[string][]DailyBreakdownItem) []DailyBreakdownPoint {
	dates := make([]string, 0, len(byDate))
	for date := range byDate {
		dates = append(dates, date)
	}
	sort.Strings(dates)
	points := make([]DailyBreakdownPoint, 0, len(dates))
	for _, date := range dates {
		items := byDate[date]
		sort.SliceStable(items, func(i, j int) bool {
			left := items[i].Value
			if left < 0 {
				left = -left
			}
			right := items[j].Value
			if right < 0 {
				right = -right
			}
			if left != right {
				return left > right
			}
			return items[i].Key < items[j].Key
		})
		point := DailyBreakdownPoint{Date: date, Items: items}
		for _, item := range items {
			point.Value += item.Value
		}
		points = append(points, point)
	}
	return points
}

func visibilityMeasurementCompatible(current, previous platform.AnalyticsMetricMetadata) bool {
	return current.Source == previous.Source && engagementKey(current) == engagementKey(previous)
}

func visibilitySnapshotDelta(provider string, current, previous *decodedAnalyticsSnapshot) (int64, bool) {
	visibility := projectedVisibility(ContentOverview{Platform: provider, Metrics: current.values, MetricMetadata: current.metadata})
	if visibility == nil {
		return 0, false
	}
	if previous != nil {
		prior := projectedVisibility(ContentOverview{Platform: provider, Metrics: previous.values, MetricMetadata: previous.metadata})
		if prior == nil || prior.Metric != visibility.Metric || prior.Basis != visibility.Basis || !visibilityMeasurementCompatible(current.metadata[visibility.Metric], previous.metadata[visibility.Metric]) {
			return 0, false
		}
	}
	return comparableContentMetricDelta(current.values, current.metadata, previous, visibility.Metric)
}
