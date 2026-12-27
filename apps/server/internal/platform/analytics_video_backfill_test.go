package platform

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestBackfillYouTubeChannelAndPacificDay(t *testing.T) {
	adapter := NewYouTubeAdapter("", "", "")
	ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if strings.HasSuffix(r.URL.Path, "/videos") {
			return jsonResponse(r, `{"items":[{"id":"video","statistics":{"viewCount":"50"}}]}`), nil
		}
		q := r.URL.Query()
		require.Equal(t, "channel==UCchosen", q.Get("ids"))
		require.Equal(t, "2026-03-08", q.Get("startDate"))
		require.Equal(t, "2026-03-08", q.Get("endDate"))
		if q.Get("dimensions") == "day" {
			return jsonResponse(r, `{"columnHeaders":[{"name":"day"},{"name":"views"}],"rows":[["2026-03-08",32]]}`), nil
		}
		require.Equal(t, "video==video", q.Get("filters"))
		return jsonResponse(r, `{"columnHeaders":[{"name":"views"}],"rows":[[32]]}`), nil
	})})
	// Published at 11:15 pm in California, already Monday in UTC.
	start := time.Date(2026, 3, 9, 6, 15, 0, 0, time.UTC)
	end := start.Add(30 * time.Minute)
	got, err := adapter.FetchContentAnalyticsMeasurements(t.Context(), "token", ContentAnalyticsRequest{
		AccountID: "UCchosen", ExternalIDs: []string{"video"}, ReportingPeriodStart: start, ReportingPeriodEnd: end,
	})
	require.NoError(t, err)
	require.Equal(t, int64(32), got[MetricReportViews].Value)
	rows, err := adapter.FetchAccountDailyAnalytics(t.Context(), "token", AccountAnalyticsRequest{AccountID: "UCchosen", ReportingPeriodStart: start, ReportingPeriodEnd: end})
	require.NoError(t, err)
	require.Len(t, rows, 1)
	require.Equal(t, "2026-03-08", rows[0].Date)
	day := rows[0].Measurements[MetricReportViews]
	require.Equal(t, time.Date(2026, 3, 8, 8, 0, 0, 0, time.UTC), day.PeriodStart.UTC())
	require.Equal(t, 23*time.Hour, day.PeriodEnd.Sub(*day.PeriodStart))
}

func TestBackfillYouTubeQuotaIsRetryable(t *testing.T) {
	adapter := NewYouTubeAdapter("", "", "")
	ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		return jsonResponseWithStatus(r, http.StatusForbidden, `{"error":{"code":403,"errors":[{"reason":"quotaExceeded"}]}}`), nil
	})})
	t.Run("discovery", func(t *testing.T) {
		_, err := adapter.ListNativePosts(t.Context(), "token", NativePostRequest{AccountID: "channel"})
		var failure *NativePostError
		require.ErrorAs(t, err, &failure)
		require.Equal(t, NativePostRateLimited, failure.Status)
	})
	t.Run("statistics", func(t *testing.T) {
		_, err := adapter.FetchContentAnalytics(t.Context(), "token", ContentAnalyticsRequest{ExternalIDs: []string{"video"}})
		var failure *HTTPError
		require.ErrorAs(t, err, &failure)
		require.Equal(t, http.StatusTooManyRequests, failure.StatusCode)
	})
	t.Run("report", func(t *testing.T) {
		_, err := adapter.FetchAccountDailyAnalytics(t.Context(), "token", AccountAnalyticsRequest{ReportingPeriodStart: time.Unix(1, 0), ReportingPeriodEnd: time.Unix(90000, 0)})
		var failure *AnalyticsError
		require.ErrorAs(t, err, &failure)
		require.Equal(t, AnalyticsStatusRateLimited, failure.Status)
	})
}

func TestBackfillTikTokCountsOnlyRequestedVideoOnce(t *testing.T) {
	ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		return jsonResponse(r, `{"error":{"code":"ok"},"data":{"videos":[{"id":"11","view_count":18},{"id":"11","view_count":18},{"id":"22","view_count":500}]}}`), nil
	})})
	got, err := NewTikTokAdapter("", "", "").FetchContentAnalytics(t.Context(), "token", ContentAnalyticsRequest{ExternalIDs: []string{"11"}})
	require.NoError(t, err)
	require.Equal(t, AnalyticsValues{MetricViews: 18}, got)
}

func TestBackfillRejectsMismatchedVideoIdentities(t *testing.T) {
	ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/channels"):
			return jsonResponse(r, `{"items":[{"id":"other","statistics":{"subscriberCount":"40"}}]}`), nil
		case strings.HasSuffix(r.URL.Path, "/videos"):
			return jsonResponse(r, `{"items":[{"id":"other","statistics":{"viewCount":"10"}}]}`), nil
		default:
			return jsonResponse(r, `{"data":{"user":{"open_id":"other","follower_count":12}},"error":{"code":"ok"}}`), nil
		}
	})})
	for _, provider := range []string{"youtube", "tiktok"} {
		t.Run(provider, func(t *testing.T) {
			reader, _ := NewNativePostReader(provider, "")
			metrics, err := reader.(AnalyticsAdapter).FetchAccountAnalytics(t.Context(), "token", AccountAnalyticsRequest{AccountID: "chosen"})
			require.Error(t, err)
			require.Empty(t, metrics)
		})
	}
	t.Run("youtube video", func(t *testing.T) {
		metrics, err := NewYouTubeAdapter("", "", "").FetchContentAnalytics(t.Context(), "token", ContentAnalyticsRequest{ExternalIDs: []string{"chosen"}})
		require.Error(t, err)
		require.Empty(t, metrics)
	})
}
