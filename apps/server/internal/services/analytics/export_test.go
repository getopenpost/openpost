package analytics

import (
	"bytes"
	"encoding/csv"
	"fmt"
	"io"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/require"
)

func TestExportDailyFilteringDoesNotInventMeasurements(t *testing.T) {
	t.Parallel()
	trends := TrendSeries{
		Engagement: []DailyBreakdownPoint{{Date: "2026-10-01", Value: 3, Items: []DailyBreakdownItem{{Platform: "bluesky", Value: 3}}}},
		Views:      []DailyBreakdownPoint{{Date: "2026-10-01", Value: 12, Items: []DailyBreakdownItem{{Platform: "other", Value: 12}}}},
	}
	table := exportDailyTable(trends, exportScope{platforms: map[string]bool{"bluesky": true}})
	require.Equal(t, [][]any{{"2026-10-01", nil, int64(3), nil, nil}}, table.Rows)
}

func TestExportGroupedTableDoesNotSumAverages(t *testing.T) {
	t.Parallel()
	metadata := map[string]platform.AnalyticsMetricMetadata{"average_view_percentage": {Unit: platform.AnalyticsMetricUnitBasisPoints, Aggregation: platform.AnalyticsMetricAggregationReportingPeriodAverage}}
	content := []ContentOverview{
		{Platform: "other", Metrics: platform.AnalyticsValues{"average_view_percentage": 8000}, MetricMetadata: metadata},
		{Platform: "other", Metrics: platform.AnalyticsValues{"average_view_percentage": 8000}, MetricMetadata: metadata},
	}
	table := exportGroupedTable(content, []string{"average_view_percentage"}, ExportGroupPlatform, time.UTC)
	require.Equal(t, [][]any{{"other", 2, nil, nil, nil}}, table.Rows, "an average cannot be summed or averaged without its weights")
	posts := exportPostsTable(content, []string{"average_view_percentage"}, time.UTC)
	require.Equal(t, int64(8000), posts.Rows[0][7], "per-post source values remain available")
}

func TestExportEngagementRequiresCompatibleProjection(t *testing.T) {
	t.Parallel()
	content := []ContentOverview{
		{Platform: "facebook", MetricAvailability: "available", Metrics: platform.AnalyticsValues{"views": 10, "reactions": 3, "engagements": 999}, MetricMetadata: map[string]platform.AnalyticsMetricMetadata{"views": {Unit: platform.AnalyticsMetricUnitCount, Aggregation: platform.AnalyticsMetricAggregationLifetimeTotal}, "reactions": {Unit: platform.AnalyticsMetricUnitCount, Aggregation: platform.AnalyticsMetricAggregationLifetimeTotal}}},
		{Platform: "facebook", MetricAvailability: "available", Metrics: platform.AnalyticsValues{"likes": 0}, MetricMetadata: map[string]platform.AnalyticsMetricMetadata{"likes": {Unit: platform.AnalyticsMetricUnitCount, Aggregation: platform.AnalyticsMetricAggregationLifetimeTotal}}},
	}
	posts := exportPostsTable(content, nil, time.UTC)
	require.Nil(t, posts.Rows[0][6], "an unsupported aggregate engagement projection is not a measured zero")
	require.Equal(t, int64(0), posts.Rows[1][6], "compatible measured zero remains zero")
	grouped := exportGroupedTable(content, nil, ExportGroupPlatform, time.UTC)
	require.Equal(t, int64(0), grouped.Rows[0][2], "only compatible lifetime engagement contributes")
}

func TestPreparedExportWriteCSVMatchesTableParity(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, time.October, 15, 12, 0, 0, 0, time.UTC)
	delta := int64(42)
	content := benchmarkExportContent(5)
	content[0].Title = "=SUM(A1:A2)"
	content[1].Visibility = &ContentVisibility{Value: 99}
	content[2].CollectedAt = time.Time{}
	metrics := measuredContentMetrics(content)
	trends := TrendSeries{
		Followers:  []DailyBreakdownPoint{{Date: "2026-10-15", Value: 5, Items: []DailyBreakdownItem{{AccountID: "acc-1", Platform: "x", Value: 5}}}},
		Engagement: []DailyBreakdownPoint{{Date: "2026-10-15", Value: 12, Items: []DailyBreakdownItem{{AccountID: "acc-1", Platform: "x", Value: 12}}}},
		Views:      []DailyBreakdownPoint{{Date: "2026-10-16", Value: 300, Items: []DailyBreakdownItem{{AccountID: "acc-1", Platform: "x", Value: 300}}}},
	}
	accounts := []AccountOverview{
		{ID: "acc-1", Platform: "x", Username: "@founder", Status: "active", Metrics: platform.AnalyticsValues{platform.MetricFollowers: 1200}, FollowerDelta: &delta, LastSyncedAt: now},
		{ID: "acc-2", Platform: "bluesky", Username: "bsky.user", Status: "active"},
	}

	neutralize := func(s string) string {
		if strings.HasPrefix(s, "=") {
			return "'" + s
		}
		return s
	}
	tableToCSV := func(table ExportTable) string {
		var buf bytes.Buffer
		buf.Write([]byte{0xEF, 0xBB, 0xBF})
		w := csv.NewWriter(&buf)
		require.NoError(t, w.Write(table.Columns))
		for _, row := range table.Rows {
			rec := make([]string, len(row))
			for i, cell := range row {
				switch v := cell.(type) {
				case nil:
				case string:
					rec[i] = neutralize(v)
				default:
					rec[i] = fmt.Sprint(v)
				}
			}
			require.NoError(t, w.Write(rec))
		}
		w.Flush()
		require.NoError(t, w.Error())
		return buf.String()
	}

	for _, groupBy := range []string{ExportGroupPost, ExportGroupDay, ExportGroupWeek, ExportGroupMonth, ExportGroupPlatform, ExportGroupAccount} {
		prepared := &PreparedExport{
			GroupBy:  groupBy,
			Metrics:  metrics,
			content:  content,
			trends:   trends,
			accounts: accounts,
			location: time.UTC,
		}
		dataset := prepared.Dataset()
		for _, dsName := range []string{"report", "posts", "daily", "accounts"} {
			var expectedTable ExportTable
			switch dsName {
			case "posts":
				expectedTable = dataset.Posts
			case "daily":
				expectedTable = dataset.Daily
			case "accounts":
				expectedTable = dataset.Accounts
			default:
				expectedTable = dataset.Grouped
			}
			require.Equal(t, expectedTable, prepared.Table(dsName), "Table mismatch groupBy=%s dataset=%s", groupBy, dsName)

			var got bytes.Buffer
			require.NoError(t, prepared.WriteCSV(&got, dsName, neutralize))
			require.Equal(t, tableToCSV(expectedTable), got.String(), "CSV mismatch groupBy=%s dataset=%s", groupBy, dsName)
		}
	}
}

func BenchmarkExportPostsStreamCSV(b *testing.B) {
	content := benchmarkExportContent(2000)
	metrics := measuredContentMetrics(content)
	prepared := &PreparedExport{
		GroupBy:  ExportGroupPost,
		Metrics:  metrics,
		content:  content,
		location: time.UTC,
	}
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		if err := prepared.WriteCSV(io.Discard, "posts", nil); err != nil {
			b.Fatal(err)
		}
	}
}

func benchmarkExportContent(n int) []ContentOverview {
	now := time.Date(2026, time.October, 15, 12, 0, 0, 0, time.UTC)
	meta := map[string]platform.AnalyticsMetricMetadata{
		platform.MetricViews:    {Unit: platform.AnalyticsMetricUnitCount, Aggregation: platform.AnalyticsMetricAggregationLifetimeTotal},
		platform.MetricLikes:    {Unit: platform.AnalyticsMetricUnitCount, Aggregation: platform.AnalyticsMetricAggregationLifetimeTotal},
		platform.MetricComments: {Unit: platform.AnalyticsMetricUnitCount, Aggregation: platform.AnalyticsMetricAggregationLifetimeTotal},
		platform.MetricShares:   {Unit: platform.AnalyticsMetricUnitCount, Aggregation: platform.AnalyticsMetricAggregationLifetimeTotal},
	}
	content := make([]ContentOverview, n)
	for i := range content {
		content[i] = ContentOverview{
			AccountID:          "acc-1",
			Platform:           "x",
			Username:           "@founder",
			Title:              "Post title with regular text",
			ContentProfile:     "short_text",
			ExternalURL:        "https://x.com/founder/status/1234567890",
			PublishedAt:        now.Add(time.Duration(i) * time.Minute),
			CollectedAt:        now,
			MetricAvailability: "available",
			Metrics: platform.AnalyticsValues{
				platform.MetricViews:    int64(i * 100),
				platform.MetricLikes:    int64(i * 7),
				platform.MetricComments: int64(i * 2),
				platform.MetricShares:   int64(i),
			},
			MetricMetadata: meta,
		}
	}
	return content
}

func BenchmarkExportPostsTable(b *testing.B) {
	content := benchmarkExportContent(2000)
	metrics := measuredContentMetrics(content)
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		table := exportPostsTable(content, metrics, time.UTC)
		if len(table.Rows) != 2000 {
			b.Fatal("unexpected row count")
		}
	}
}

func BenchmarkExportGroupedTable(b *testing.B) {
	content := benchmarkExportContent(2000)
	metrics := measuredContentMetrics(content)
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		table := exportGroupedTable(content, metrics, ExportGroupDay, time.UTC)
		if len(table.Rows) == 0 {
			b.Fatal("unexpected row count")
		}
	}
}
