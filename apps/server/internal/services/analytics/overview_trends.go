package analytics

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sort"
	"time"

	"github.com/openpost/backend/internal/textutil"

	"github.com/openpost/backend/internal/platform"
)

type decodedAnalyticsSnapshot struct {
	values   platform.AnalyticsValues
	metadata map[string]platform.AnalyticsMetricMetadata
}

func dailyFollowerTrend(accounts []AccountOverview) []DailyBreakdownPoint {
	byDate := map[string][]DailyBreakdownItem{}
	for _, account := range accounts {
		for index := 1; index < len(account.FollowerSeries); index++ {
			current := account.FollowerSeries[index]
			delta := current.Value - account.FollowerSeries[index-1].Value
			byDate[current.Date] = append(byDate[current.Date], DailyBreakdownItem{
				AccountID: account.ID, Key: account.ID, Label: account.Username, Platform: account.Platform, Value: delta,
			})
		}
	}
	return orderedDailyBreakdown(byDate)
}

// renditionTrendRow is one stored content measurement reduced in SQL: either
// the last measurement before the range (the baseline) or the last
// measurement of one Workspace-local day inside it.
type renditionTrendRow struct {
	RenditionID        string    `bun:"rendition_id"`
	PublicationID      string    `bun:"publication_id"`
	SocialAccountID    string    `bun:"social_account_id"`
	Platform           string    `bun:"platform"`
	MetricsJSON        string    `bun:"metrics_json"`
	MetricMetadataJSON string    `bun:"metric_metadata_json"`
	Baseline           bool      `bun:"baseline"`
	Day                string    `bun:"day"`
	Title              string    `bun:"title"`
	SourceText         string    `bun:"source_text"`
	SourceContent      string    `bun:"source_content"`
	PublishedAt        time.Time `bun:"published_at"`
	Username           string    `bun:"account_username"`
}

// renditionTrendQuery keeps the last snapshot per rendition and local day
// (DISTINCT ON) plus each rendition's last snapshot before the range, so Go
// only compares one row per rendition-day instead of the whole history.
// Rows are ordered per rendition with the baseline first.
const renditionTrendQuery = `
WITH daily AS (
	SELECT DISTINCT ON (s.rendition_id, local_day) s.*, local_day
	FROM analytics_rendition_snapshots AS s
	CROSS JOIN LATERAL (SELECT (s.captured_at AT TIME ZONE ?tz)::date AS local_day) AS d
	WHERE s.workspace_id = ?workspace AND s.platform <> 'youtube' AND s.captured_at >= ?start AND s.captured_at < ?end
		AND (cardinality(?accounts::text[]) = 0 OR s.social_account_id = ANY(?accounts::text[]))
	ORDER BY s.rendition_id, local_day, s.captured_at DESC, s.id DESC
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
	COALESCE(p.title, '') AS title, COALESCE(p.source_text, '') AS source_text,
	COALESCE(p.source_content, '') AS source_content,
	COALESCE(p.actual_run_at, p.updated_at) AS published_at,
	COALESCE(a.account_username, '') AS account_username
FROM measured AS m
LEFT JOIN publications AS p ON p.id = m.publication_id
LEFT JOIN social_accounts AS a ON a.id = m.social_account_id
ORDER BY m.rendition_id, m.captured_at`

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
	engagementByDate := map[string][]DailyBreakdownItem{}
	viewsByDate := map[string][]DailyBreakdownItem{}
	visibilityByDate := map[string][]DailyBreakdownItem{}
	for first := 0; first < len(rows); {
		last := first + 1
		for last < len(rows) && rows[last].RenditionID == rows[first].RenditionID {
			last++
		}
		appendRenditionTrend(rows[first:last], start, engagementByDate, viewsByDate, visibilityByDate)
		first = last
	}
	return orderedDailyBreakdown(engagementByDate), orderedDailyBreakdown(viewsByDate), orderedDailyBreakdown(visibilityByDate), nil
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
	start time.Time,
	engagementByDate map[string][]DailyBreakdownItem,
	viewsByDate map[string][]DailyBreakdownItem,
	visibilityByDate map[string][]DailyBreakdownItem,
) {
	head := history[0]
	label := textutil.FirstNonEmpty(head.Title, head.SourceText, head.SourceContent)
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
		if previous == nil && head.PublishedAt.Before(start) {
			previous = current
			continue
		}
		item := DailyBreakdownItem{
			AccountID: snapshot.SocialAccountID, Key: snapshot.RenditionID, Label: label, Platform: snapshot.Platform,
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
