package platform

import (
	"net/http"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestGoogleBusinessLocationPerformance(t *testing.T) {
	old := httpClient
	t.Cleanup(func() { httpClient = old })
	calls := 0
	httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		calls++
		require.Equal(t, "businessprofileperformance.googleapis.com", r.URL.Host)
		require.Equal(t, "/v1/locations/123:fetchMultiDailyMetricsTimeSeries", r.URL.Path)
		require.Equal(t, "Bearer grant", r.Header.Get("Authorization"))
		q := r.URL.Query()
		require.Contains(t, q["dailyMetrics"], "WEBSITE_CLICKS")
		require.Equal(t, "2", q.Get("dailyRange.startDate.day"))
		require.Equal(t, "4", q.Get("dailyRange.endDate.day"))
		return jsonResponse(r, `{"multiDailyMetricTimeSeries":[{"dailyMetricTimeSeries":[
 {"dailyMetric":"WEBSITE_CLICKS","timeSeries":{"datedValues":[{"date":{"year":2026,"month":11,"day":2},"value":"4"},{"date":{"year":2026,"month":11,"day":3}}]}},
 {"dailyMetric":"CALL_CLICKS","timeSeries":{"datedValues":[{"date":{"year":2026,"month":11,"day":2}},{"date":{"year":2026,"month":11,"day":4},"value":"9"}]}},
 {"dailyMetric":"BUSINESS_BOOKINGS","timeSeries":{"datedValues":[]}}
 ]}]}`), nil
	})}
	g := &GoogleBusinessAdapter{}
	start := time.Date(2026, 11, 2, 12, 0, 0, 0, time.UTC)
	req := AccountAnalyticsRequest{AccountID: "accounts/321/locations/123", ReportingPeriodStart: start, ReportingPeriodEnd: start.AddDate(0, 0, 3)}
	require.False(t, g.AnalyticsSupport().Content)
	require.Equal(t, []string{"https://www.googleapis.com/auth/business.manage"}, g.AnalyticsSupport().AccountRequiredScopes)
	data, err := g.FetchAccountAnalyticsMeasurements(t.Context(), "grant", req)
	require.NoError(t, err)
	values, meta, err := data.ValuesAndMetadata("googlebusiness")
	require.NoError(t, err)
	require.Equal(t, AnalyticsValues{"website_clicks": 4}, values)
	require.Equal(t, AnalyticsMetricAggregationReportingPeriodTotal, meta["website_clicks"].Aggregation)
	require.Equal(t, "2026-11-04", meta["website_clicks"].PeriodEnd.Format(time.DateOnly))
	req.AccountID = "accounts/321/locations/123?location=456"
	_, err = g.FetchAccountAnalytics(t.Context(), "grant", req)
	require.Error(t, err)
	require.Equal(t, 1, calls)
}
