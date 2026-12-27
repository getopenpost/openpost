package platform

import (
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestYouTubeAnalyticsRejectsMultiVideoTotals(t *testing.T) {
	original := httpClient
	t.Cleanup(func() { httpClient = original })
	httpClient = &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
		t.Fatal("requested a combined YouTube report")
		return nil, nil
	})}
	adapter := NewYouTubeAdapter("", "", "")
	for _, ids := range [][]string{{"one", "two"}, {"one,two"}} {
		_, err := adapter.FetchContentAnalyticsMeasurements(t.Context(), "token", ContentAnalyticsRequest{ExternalIDs: ids})
		var unavailable *AnalyticsError
		require.ErrorAs(t, err, &unavailable)
		require.Equal(t, AnalyticsStatusUnsupported, unavailable.Status)
	}
}

func TestYouTubeFetchAccountDailyAnalyticsDecodesMultiDayRowsAndZeros(t *testing.T) {
	original := httpClient
	t.Cleanup(func() { httpClient = original })

	var capturedQuery string
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		require.Equal(t, "youtubeanalytics.googleapis.com", req.URL.Host)
		require.Equal(t, "/v2/reports", req.URL.Path)
		require.Equal(t, "Bearer yt-token", req.Header.Get("Authorization"))
		capturedQuery = req.URL.RawQuery
		q := req.URL.Query()
		require.Equal(t, "channel==channel-1", q.Get("ids"))
		require.Equal(t, "day", q.Get("dimensions"))
		require.Equal(t, "day", q.Get("sort"))
		require.Equal(t, "2026-10-01", q.Get("startDate"))
		require.Equal(t, "2026-10-03", q.Get("endDate"))
		require.Equal(t, "views,estimatedMinutesWatched,subscribersGained,subscribersLost,likes,comments,shares", q.Get("metrics"))
		body := `{
			"columnHeaders": [
				{"name": "day"},
				{"name": "views"},
				{"name": "estimatedMinutesWatched"},
				{"name": "subscribersGained"},
				{"name": "subscribersLost"},
				{"name": "likes"},
				{"name": "comments"},
				{"name": "shares"},
				{"name": "unknownMetric"}
			],
			"rows": [
				["2026-10-01", 120, 45, 4, 1, 12, 3, 2, 999],
				["2026-10-02", 0, 0, 0, 0, null, 0, 0, 1],
				["not-a-date", 10, 5, 1, 0, 1, 0, 0, 0],
				["2026-10-03", null, null, null, null, null, null, null, 5]
			]
		}`
		return &http.Response{
			StatusCode: http.StatusOK,
			Header:     make(http.Header),
			Body:       io.NopCloser(strings.NewReader(body)),
			Request:    req,
		}, nil
	})}

	adapter := NewYouTubeAdapter("", "", "")
	rows, err := adapter.FetchAccountDailyAnalytics(t.Context(), "yt-token", AccountAnalyticsRequest{
		AccountID:            "channel-1",
		ReportingPeriodStart: time.Date(2026, 10, 1, 15, 30, 0, 0, time.UTC),
		ReportingPeriodEnd:   time.Date(2026, 10, 3, 15, 30, 0, 0, time.UTC),
	})
	require.NoError(t, err)
	require.NotEmpty(t, capturedQuery)
	require.Len(t, rows, 2)

	day1 := rows[0]
	require.Equal(t, "2026-10-01", day1.Date)
	values1, meta1, err := day1.Measurements.ValuesAndMetadata("youtube")
	require.NoError(t, err)
	require.Equal(t, AnalyticsValues{
		MetricReportViews:        120,
		MetricEstimatedWatchTime: 45 * 60_000,
		MetricSubscribersGained:  4,
		MetricSubscribersLost:    1,
		MetricReportLikes:        12,
		MetricReportComments:     3,
		MetricReportShares:       2,
	}, values1)
	require.Equal(t, AnalyticsMetricUnitCount, meta1[MetricReportViews].Unit)
	require.Equal(t, youtubeAnalyticsMetricSource, meta1[MetricReportViews].Source)
	require.Equal(t, AnalyticsMetricAggregationReportingPeriodTotal, meta1[MetricReportViews].Aggregation)
	require.Equal(t, AnalyticsMetricUnitMilliseconds, meta1[MetricEstimatedWatchTime].Unit)
	require.Equal(t, time.Date(2026, 10, 1, 7, 0, 0, 0, time.UTC), *meta1[MetricReportViews].PeriodStart)
	require.Equal(t, time.Date(2026, 10, 2, 7, 0, 0, 0, time.UTC), *meta1[MetricReportViews].PeriodEnd)

	day2 := rows[1]
	require.Equal(t, "2026-10-02", day2.Date)
	values2, _, err := day2.Measurements.ValuesAndMetadata("youtube")
	require.NoError(t, err)
	require.Equal(t, AnalyticsValues{
		MetricReportViews:        0,
		MetricEstimatedWatchTime: 0,
		MetricSubscribersGained:  0,
		MetricSubscribersLost:    0,
		MetricReportComments:     0,
		MetricReportShares:       0,
	}, values2)
	_, hasLikes := values2[MetricReportLikes]
	require.False(t, hasLikes, "null column must be omitted rather than stored as zero")
}

func TestYouTubeFetchAccountDailyAnalyticsHandlesEmptyAndErrors(t *testing.T) {
	original := httpClient
	t.Cleanup(func() { httpClient = original })

	adapter := NewYouTubeAdapter("", "", "")
	_, err := adapter.FetchAccountDailyAnalytics(t.Context(), "yt-token", AccountAnalyticsRequest{})
	var invalidErr *AnalyticsError
	require.ErrorAs(t, err, &invalidErr)
	require.Equal(t, AnalyticsStatusFailed, invalidErr.Status)
	require.Equal(t, "invalid_reporting_period", invalidErr.Code)

	start := time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC)
	end := time.Date(2026, 10, 7, 0, 0, 0, 0, time.UTC)

	t.Run("empty rows", func(t *testing.T) {
		httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
			return &http.Response{
				StatusCode: http.StatusOK,
				Header:     make(http.Header),
				Body:       io.NopCloser(strings.NewReader(`{"columnHeaders":[{"name":"day"}],"rows":[]}`)),
				Request:    req,
			}, nil
		})}
		rows, err := adapter.FetchAccountDailyAnalytics(t.Context(), "yt-token", AccountAnalyticsRequest{
			ReportingPeriodStart: start,
			ReportingPeriodEnd:   end,
		})
		require.NoError(t, err)
		require.Empty(t, rows)
	})

	t.Run("permission error", func(t *testing.T) {
		httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
			return &http.Response{
				StatusCode: http.StatusForbidden,
				Header:     make(http.Header),
				Body:       io.NopCloser(strings.NewReader(`{"error":{"errors":[{"reason":"forbidden"}]}}`)),
				Request:    req,
			}, nil
		})}
		_, err := adapter.FetchAccountDailyAnalytics(t.Context(), "yt-token", AccountAnalyticsRequest{
			ReportingPeriodStart: start,
			ReportingPeriodEnd:   end,
		})
		var analyticsErr *AnalyticsError
		require.ErrorAs(t, err, &analyticsErr)
		require.Equal(t, AnalyticsStatusPermissionRequired, analyticsErr.Status)
		require.Equal(t, "forbidden", analyticsErr.Code)
	})

	t.Run("rate limit error", func(t *testing.T) {
		httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
			return &http.Response{
				StatusCode: http.StatusTooManyRequests,
				Header:     make(http.Header),
				Body:       io.NopCloser(strings.NewReader(`{"error":{"errors":[{"reason":"quotaExceeded"}]}}`)),
				Request:    req,
			}, nil
		})}
		_, err := adapter.FetchAccountDailyAnalytics(t.Context(), "yt-token", AccountAnalyticsRequest{
			ReportingPeriodStart: start,
			ReportingPeriodEnd:   end,
		})
		var analyticsErr *AnalyticsError
		require.ErrorAs(t, err, &analyticsErr)
		require.Equal(t, AnalyticsStatusRateLimited, analyticsErr.Status)
		require.Equal(t, "quotaExceeded", analyticsErr.Code)
	})
}
