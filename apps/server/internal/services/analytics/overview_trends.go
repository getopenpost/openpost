package analytics

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"maps"
	"slices"
	"sort"
	"time"

	"github.com/openpost/backend/internal/platform"
)

type decodedAnalyticsSnapshot struct {
	values   platform.AnalyticsValues
	metadata map[string]platform.AnalyticsMetricMetadata
}

// renditionTrendRow describes one output, or one external post when
// ExternalPostID is set. It is one stored content measurement reduced in SQL: either
// the last measurement before the range (the baseline) or the last
// measurement of one Workspace-local day inside it.
type renditionTrendRow struct {
	RenditionID        string    `bun:"rendition_id"`
	ExternalPostID     string    `bun:"external_post_id"`
	PublicationID      string    `bun:"publication_id"`
	SocialAccountID    string    `bun:"social_account_id"`
	Platform           string    `bun:"platform"`
	MetricsJSON        string    `bun:"metrics_json"`
	MetricMetadataJSON string    `bun:"metric_metadata_json"`
	Baseline           bool      `bun:"baseline"`
	Day                string    `bun:"day"`
	Username           string    `bun:"account_username"`
	PublishedAt        time.Time `bun:"published_at"`
}

// renditionGain is what one output added to a measure on one day.
type renditionGain struct {
	post                          postRef
	renditionID                   string
	accountID, username, platform string
	value                         int64
}

// dayGains is one Workspace-local day of a measure, output by output. It
// stays inside the server, because a year of it lists every post every day.
type dayGains struct {
	date  string
	value int64
	gains []renditionGain
}

// renditionTrendQuery keeps the last snapshot per rendition and local day
// (DISTINCT ON) plus each rendition's last snapshot before the range, so Go
// only compares one row per rendition-day instead of the whole history.
// Rows are ordered per rendition with the baseline first. IDs sort as bytes,
// because comparing them by the rules of a language took most of the query.
const renditionTrendQuery = `
WITH owners AS (` + overviewOwners + `), daily AS (
	SELECT DISTINCT ON (s.rendition_id COLLATE "C", local_day) s.rendition_id, s.publication_id, s.social_account_id,
		s.platform, s.metrics_json, s.metric_metadata_json, s.captured_at, local_day
	FROM analytics_rendition_snapshots AS s
	JOIN owners o ON o.id = s.social_account_id
	CROSS JOIN LATERAL (SELECT (s.captured_at AT TIME ZONE ?tz)::date AS local_day) AS d
	WHERE s.workspace_id = ?workspace AND s.platform <> 'youtube' AND s.captured_at >= ?start AND s.captured_at < ?end
		AND (cardinality(?accounts::text[]) = 0 OR o.owner_id = ANY(?accounts::text[]))
	ORDER BY s.rendition_id COLLATE "C", local_day, s.captured_at DESC, s.id COLLATE "C" DESC
), baseline AS (
	SELECT b.*
	FROM (SELECT DISTINCT d.rendition_id, o.owner_id FROM daily d JOIN owners o ON o.id = d.social_account_id) AS r
	CROSS JOIN LATERAL (
		SELECT * FROM analytics_rendition_snapshots AS p
		WHERE p.rendition_id = r.rendition_id AND p.workspace_id = ?workspace AND p.captured_at < ?start
			AND p.social_account_id IN (SELECT id FROM owners WHERE owner_id = r.owner_id)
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
SELECT m.rendition_id, m.publication_id, o.owner_id AS social_account_id, m.platform,
	m.metrics_json::text AS metrics_json, m.metric_metadata_json::text AS metric_metadata_json, m.baseline, m.day,
	COALESCE(p.actual_run_at, p.updated_at) AS published_at,
	COALESCE(a.account_username, '') AS account_username
FROM measured AS m
LEFT JOIN publications AS p ON p.id = m.publication_id
JOIN owners o ON o.id = m.social_account_id
LEFT JOIN social_accounts AS a ON a.id = o.owner_id
ORDER BY m.rendition_id COLLATE "C", m.captured_at`

func (s *Service) loadDailyContentTrends(
	ctx context.Context,
	workspaceID string,
	start, end time.Time,
	accountIDs []string,
	location *time.Location,
) (engagement, views, visibility []dayGains, err error) {
	var rows []renditionTrendRow
	if err := s.db.NewRaw(renditionTrendQuery, newTrendQueryArgs(workspaceID, start, end, accountIDs, location)).Scan(ctx, &rows); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, nil, nil, fmt.Errorf("list rendition analytics trend: %w", err)
	}
	var external []renditionTrendRow
	if err := s.db.NewRaw(externalTrendQuery, newTrendQueryArgs(workspaceID, start, end, accountIDs, location)).Scan(ctx, &external); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, nil, nil, fmt.Errorf("list external analytics trend: %w", err)
	}

	engagementByDate := map[string][]renditionGain{}
	viewsByDate := map[string][]renditionGain{}
	visibilityByDate := map[string][]renditionGain{}
	for _, rows := range [][]renditionTrendRow{rows, external} {
		for first := 0; first < len(rows); {
			last := first + 1
			for last < len(rows) && rows[last].RenditionID == rows[first].RenditionID && rows[last].ExternalPostID == rows[first].ExternalPostID {
				last++
			}
			appendRenditionTrend(rows[first:last], start, engagementByDate, viewsByDate, visibilityByDate)
			first = last
		}
	}
	return orderedDays(engagementByDate), orderedDays(viewsByDate), orderedDays(visibilityByDate), nil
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
	engagementByDate map[string][]renditionGain,
	viewsByDate map[string][]renditionGain,
	visibilityByDate map[string][]renditionGain,
) {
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
		if previous == nil && snapshot.PublishedAt.Before(start) {
			previous = current
			continue
		}
		gained := func(value int64) renditionGain {
			return renditionGain{
				post:        postRef{publicationID: snapshot.PublicationID, externalPostID: snapshot.ExternalPostID},
				renditionID: snapshot.RenditionID,
				accountID:   snapshot.SocialAccountID, username: snapshot.Username, platform: snapshot.Platform, value: value,
			}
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
			engagementByDate[snapshot.Day] = append(engagementByDate[snapshot.Day], gained(engagementDelta))
		}
		if viewsDelta, measured := comparableContentMetricDelta(current.values, current.metadata, previous, platform.MetricViews); measured {
			viewsByDate[snapshot.Day] = append(viewsByDate[snapshot.Day], gained(viewsDelta))
		}
		if delta, measured := visibilitySnapshotDelta(snapshot.Platform, current, previous); measured {
			visibilityByDate[snapshot.Day] = append(visibilityByDate[snapshot.Day], gained(delta))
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

func orderedDays(byDate map[string][]renditionGain) []dayGains {
	days := make([]dayGains, 0, len(byDate))
	for _, date := range slices.Sorted(maps.Keys(byDate)) {
		day := dayGains{date: date, gains: byDate[date]}
		for _, gain := range day.gains {
			day.value += gain.value
		}
		days = append(days, day)
	}
	return days
}

func trendTotal(days []dayGains) int64 {
	var total int64
	for _, day := range days {
		total += day.value
	}
	return total
}

// accountTrend adds up each day by account, which is all a chart draws.
func accountTrend(days []dayGains) []DailyBreakdownPoint {
	byDate := make(map[string][]DailyBreakdownItem, len(days))
	for _, day := range days {
		var items []DailyBreakdownItem
		indexes := map[string]int{}
		for _, gain := range day.gains {
			index, known := indexes[gain.accountID]
			if !known {
				index = len(items)
				indexes[gain.accountID] = index
				items = append(items, DailyBreakdownItem{
					AccountID: gain.accountID, Key: gain.accountID, Label: gain.username, Platform: gain.platform,
				})
			}
			items[index].Value += gain.value
		}
		byDate[day.date] = items
	}
	return orderedDailyBreakdown(byDate)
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
