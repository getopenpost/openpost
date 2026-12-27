package platform

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestPinterestAnalyticsPermissionPerEndpoint(t *testing.T) {
	support := NewPinterestAdapter("", "", "").AnalyticsSupport()
	require.Empty(t, MissingAnalyticsScopes("user_accounts:read", support.AccountRequiredScopes))
	require.Empty(t, MissingAnalyticsScopes("pins:read boards:read", support.ContentRequiredScopes))
	require.Equal(t, []string{"boards:read"}, MissingAnalyticsScopes("user_accounts:read pins:read", support.ContentRequiredScopes))
}

func TestPinterestAnalyticsRequestsAndPartialSummary(t *testing.T) {
	adapter := NewPinterestAdapter("", "", "")
	start := time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC)
	end := start.AddDate(0, 0, 1)
	t.Run("account", func(t *testing.T) {
		ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			require.Equal(t, "/v5/user_account/analytics", r.URL.Path)
			metrics := strings.Split(r.URL.Query().Get("metric_types"), ",")
			require.NotContains(t, metrics, "VIDEO_MRC_VIEW")
			require.Contains(t, metrics, "ENGAGEMENT")
			return jsonResponse(r, `{"all":{"summary_metrics":{"ENGAGEMENT":10}}}`), nil
		})})
		values, err := adapter.FetchAccountAnalytics(t.Context(), "token", AccountAnalyticsRequest{ReportingPeriodStart: start, ReportingPeriodEnd: end})
		require.NoError(t, err)
		require.Equal(t, AnalyticsValues{MetricEngagements: 10}, values)
	})
	t.Run("pin", func(t *testing.T) {
		ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			require.Equal(t, "/v5/pins/123/analytics", r.URL.Path)
			metrics := strings.Split(r.URL.Query().Get("metric_types"), ",")
			require.NotContains(t, metrics, "ENGAGEMENT")
			require.Contains(t, metrics, "VIDEO_MRC_VIEW")
			return jsonResponse(r, `{"all":{"summary_metrics":{"IMPRESSION":100},"daily_metrics":[
				{"metrics":{"IMPRESSION":10,"PIN_CLICK":1,"SAVE":4}},
				{"metrics":{"IMPRESSION":20,"PIN_CLICK":2}}
			],"lifetime_metrics":{"TOTAL_COMMENTS":7,"TOTAL_REACTIONS":0}}}`), nil
		})})
		measurements, err := adapter.FetchContentAnalyticsMeasurements(t.Context(), "token", ContentAnalyticsRequest{ExternalIDs: []string{"123"}, ReportingPeriodStart: start, ReportingPeriodEnd: end})
		require.NoError(t, err)
		values, meta, err := measurements.ValuesAndMetadata("pinterest")
		require.NoError(t, err)
		require.Equal(t, AnalyticsValues{MetricImpressions: 100, MetricPinClicks: 3, MetricClickRate: 300, MetricComments: 7, MetricReactions: 0}, values)
		require.Equal(t, AnalyticsMetricAggregationLifetimeTotal, meta[MetricComments].Aggregation)
		require.Equal(t, AnalyticsMetricAggregationReportingPeriodTotal, meta[MetricPinClicks].Aggregation)
	})
}

func TestPinterestAnalyticsProcessingIsNotMissingPin(t *testing.T) {
	ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		return jsonResponse(r, `{"all":{"daily_metrics":[{"data_status":"PROCESSING"}]}}`), nil
	})})
	values, err := NewPinterestAdapter("", "", "").FetchContentAnalytics(t.Context(), "token", ContentAnalyticsRequest{
		ExternalIDs: []string{"123"}, ReportingPeriodStart: time.Unix(10, 0), ReportingPeriodEnd: time.Unix(20, 0),
	})
	require.NoError(t, err)
	require.Empty(t, values)
}

func TestPinterestOldPinUsesNinetyInclusiveReportingDates(t *testing.T) {
	ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		require.Equal(t, "2026-01-01", r.URL.Query().Get("start_date"))
		require.Equal(t, "2026-03-31", r.URL.Query().Get("end_date"))
		return jsonResponse(r, `{"all":{"summary_metrics":{"SAVE":13}}}`), nil
	})})
	result, err := NewPinterestAdapter("", "", "").FetchContentAnalyticsMeasurements(t.Context(), "token", ContentAnalyticsRequest{
		ExternalIDs: []string{"123"}, PublishedByOpenPost: true, ReportingPeriodStart: time.Date(2024, 11, 30, 1, 0, 0, 0, time.UTC), ReportingPeriodEnd: time.Date(2026, 3, 31, 12, 0, 0, 0, time.UTC),
	})
	require.NoError(t, err)
	require.EqualValues(t, 13, result[MetricSaves].Value)
	require.Equal(t, "2026-01-01", result[MetricSaves].PeriodStart.Format(time.DateOnly))
}
