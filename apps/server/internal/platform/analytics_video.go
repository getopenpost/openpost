package platform

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
	_ "time/tzdata" // YouTube reporting dates use Pacific time, including DST.
)

const tiktokVideoQueryURL = "https://open.tiktokapis.com/v2/video/query/?fields=id,like_count,comment_count,share_count,view_count"

func (t *TikTokAdapter) AnalyticsSupport() AnalyticsSupport {
	if !t.capabilities.Analytics {
		return AnalyticsSupport{
			Account:            false,
			Content:            false,
			AccountUnavailable: "TikTok analytics need the Display API scopes (user.info.stats for account totals, video.list for video metrics). This installation requests publishing scopes only.",
			ContentUnavailable: "TikTok analytics need the Display API scopes (user.info.stats for account totals, video.list for video metrics). This installation requests publishing scopes only.",
		}
	}
	return AnalyticsSupport{
		Account:               true,
		Content:               true,
		AccountRequiredScopes: []string{tiktokScopeUserInfoStats},
		ContentRequiredScopes: []string{tiktokScopeVideoList},
	}
}

func (t *TikTokAdapter) FetchAccountAnalytics(ctx context.Context, accessToken string, input AccountAnalyticsRequest) (AnalyticsValues, error) {
	endpoint := "https://open.tiktokapis.com/v2/user/info/?fields=open_id,follower_count,following_count,likes_count,video_count"
	body, err := DoRequest(ctx, http.MethodGet, endpoint, nil, map[string]string{
		headerAuthorization: bearerPrefix + accessToken,
	})
	if err != nil {
		return nil, fmt.Errorf("tiktok account analytics: %w", err)
	}
	var response struct {
		Data struct {
			User struct {
				OpenID         string `json:"open_id"`
				FollowerCount  *int64 `json:"follower_count"`
				FollowingCount *int64 `json:"following_count"`
				LikesCount     *int64 `json:"likes_count"`
				VideoCount     *int64 `json:"video_count"`
			} `json:"user"`
		} `json:"data"`
		Error tiktokAPIError `json:"error"`
	}
	if err := json.Unmarshal(body, &response); err != nil {
		return nil, fmt.Errorf("decoding tiktok account analytics: %w", err)
	}
	if response.Error.Code != "" && response.Error.Code != "ok" {
		return nil, tiktokAnalyticsError(response.Error.Code)
	}
	if input.AccountID != "" && response.Data.User.OpenID != input.AccountID {
		return nil, NewAnalyticsError(AnalyticsStatusPermissionRequired, "account_mismatch")
	}
	values := AnalyticsValues{}
	addOptionalMetric(values, MetricFollowers, response.Data.User.FollowerCount)
	addOptionalMetric(values, MetricFollowing, response.Data.User.FollowingCount)
	addOptionalMetric(values, MetricLikes, response.Data.User.LikesCount)
	addOptionalMetric(values, MetricPosts, response.Data.User.VideoCount)
	return values, nil
}

func (t *TikTokAdapter) FetchContentAnalytics(ctx context.Context, accessToken string, input ContentAnalyticsRequest) (AnalyticsValues, error) {
	ids := uniqueNonEmpty(input.ExternalIDs)
	if len(ids) == 0 {
		return nil, NewAnalyticsError(AnalyticsStatusNotFound, "missing_external_id")
	}
	return aggregateContentAnalytics(ctx, t, accessToken, ids)
}

func (*TikTokAdapter) ContentAnalyticsBatchSize() int { return 20 }

func (t *TikTokAdapter) FetchContentAnalyticsBatch(ctx context.Context, accessToken string, ids []string) (map[string]AnalyticsValues, error) {
	if len(ids) == 0 || len(ids) > t.ContentAnalyticsBatchSize() {
		return nil, NewAnalyticsError(AnalyticsStatusFailed, "invalid_batch_size")
	}
	body, err := DoJSON(ctx, http.MethodPost, tiktokVideoQueryURL, map[string]any{
		"filters": map[string]any{"video_ids": ids},
	}, map[string]string{
		headerAuthorization: bearerPrefix + accessToken,
	})
	if err != nil {
		return nil, fmt.Errorf("tiktok content analytics: %w", err)
	}
	var response struct {
		Data struct {
			Videos []struct {
				ID           string `json:"id"`
				LikeCount    *int64 `json:"like_count"`
				CommentCount *int64 `json:"comment_count"`
				ShareCount   *int64 `json:"share_count"`
				ViewCount    *int64 `json:"view_count"`
			} `json:"videos"`
		} `json:"data"`
		Error tiktokAPIError `json:"error"`
	}
	if err := json.Unmarshal(body, &response); err != nil {
		return nil, fmt.Errorf("decoding tiktok content analytics: %w", err)
	}
	if response.Error.Code != "" && response.Error.Code != "ok" {
		return nil, tiktokAnalyticsError(response.Error.Code)
	}
	results := make(map[string]AnalyticsValues, len(ids))
	for _, video := range response.Data.Videos {
		id, ok := matchAnalyticsID(ids, results, video.ID, len(response.Data.Videos))
		if !ok {
			continue
		}
		values := AnalyticsValues{}
		addOptionalMetric(values, MetricLikes, video.LikeCount)
		addOptionalMetric(values, MetricComments, video.CommentCount)
		addOptionalMetric(values, MetricShares, video.ShareCount)
		addOptionalMetric(values, MetricViews, video.ViewCount)
		results[id] = values
	}
	return results, nil
}

func tiktokAnalyticsError(code string) error {
	normalized := strings.ToLower(strings.TrimSpace(code))
	status := AnalyticsStatusFailed
	switch {
	case strings.Contains(normalized, "scope"),
		strings.Contains(normalized, "access_token"),
		strings.Contains(normalized, "permission"):
		status = AnalyticsStatusPermissionRequired
	case strings.Contains(normalized, "rate"),
		strings.Contains(normalized, "too_many"):
		status = AnalyticsStatusRateLimited
	case strings.Contains(normalized, "not_found"):
		status = AnalyticsStatusNotFound
	}
	return NewAnalyticsError(status, code)
}

const (
	youtubeAnalyticsAPIBaseURL   = "https://youtubeanalytics.googleapis.com/v2"
	youtubeAnalyticsReadScope    = "https://www.googleapis.com/auth/yt-analytics.readonly"
	youtubeAnalyticsMetricSource = "youtube_analytics_api"
)

var youtubeAnalyticsReportMetrics = []string{
	"views",
	"estimatedMinutesWatched",
	"averageViewDuration",
	"averageViewPercentage",
	"subscribersGained",
	"subscribersLost",
	"likes",
	"comments",
	"shares",
}

var youtubeAccountDailyReportMetrics = []string{
	"views",
	"estimatedMinutesWatched",
	"subscribersGained",
	"subscribersLost",
	"likes",
	"comments",
	"shares",
}

func (y *YouTubeAdapter) AnalyticsSupport() AnalyticsSupport {
	return AnalyticsSupport{
		Account:               true,
		Content:               true,
		AccountRequiredScopes: []string{youtubeAnalyticsReadScope},
		ContentRequiredScopes: []string{youtubeAnalyticsReadScope},
	}
}

func youtubeQuotaReason(reason string) bool {
	switch reason {
	case "quotaExceeded", "dailyLimitExceeded", "rateLimitExceeded", "userRateLimitExceeded":
		return true
	}
	return false
}

// The Data API also uses HTTP 403 for quota exhaustion. Preserve its
// typed reason before the shared request path discards the response body.
func readYouTubeData(ctx context.Context, token, endpoint string) ([]byte, error) {
	body, _, err := sendProviderRequest(ctx, httpClient, http.MethodGet, endpoint, nil, bearerHeaders(token))
	var failure *HTTPError
	if errors.As(err, &failure) && failure.StatusCode == http.StatusForbidden {
		if reason := youtubeErrorReason(body); youtubeQuotaReason(reason) {
			failure.StatusCode = http.StatusTooManyRequests
			failure.Code = reason
		}
	}
	if err != nil {
		return nil, err
	}
	return body, nil
}

func (y *YouTubeAdapter) FetchAccountAnalytics(ctx context.Context, accessToken string, input AccountAnalyticsRequest) (AnalyticsValues, error) {
	query := url.Values{
		"part": {"statistics"},
		"id":   {input.AccountID},
	}
	body, err := readYouTubeData(ctx, accessToken, youtubeAPIBaseURL+"/channels?"+query.Encode())
	if err != nil {
		return nil, fmt.Errorf("youtube account analytics: %w", err)
	}
	var response struct {
		Items []struct {
			ID         string `json:"id"`
			Statistics struct {
				SubscriberCount string `json:"subscriberCount"`
				VideoCount      string `json:"videoCount"`
				ViewCount       string `json:"viewCount"`
			} `json:"statistics"`
		} `json:"items"`
	}
	if err := json.Unmarshal(body, &response); err != nil {
		return nil, fmt.Errorf("decoding youtube account analytics: %w", err)
	}
	if len(response.Items) != 1 || (response.Items[0].ID != "" && response.Items[0].ID != input.AccountID) {
		return nil, NewAnalyticsError(AnalyticsStatusNotFound, "channel_not_found")
	}
	values := AnalyticsValues{}
	addStringMetric(values, MetricFollowers, response.Items[0].Statistics.SubscriberCount)
	addStringMetric(values, MetricPosts, response.Items[0].Statistics.VideoCount)
	addStringMetric(values, MetricViews, response.Items[0].Statistics.ViewCount)
	return values, nil
}

func (y *YouTubeAdapter) FetchContentAnalytics(ctx context.Context, accessToken string, input ContentAnalyticsRequest) (AnalyticsValues, error) {
	ids := uniqueNonEmpty(input.ExternalIDs)
	if len(ids) == 0 {
		return nil, NewAnalyticsError(AnalyticsStatusNotFound, "missing_external_id")
	}
	if len(ids) != 1 || strings.Contains(ids[0], ",") {
		return nil, NewAnalyticsError(AnalyticsStatusUnsupported, "youtube_single_video_required")
	}
	query := url.Values{
		"part": {"statistics"},
		"id":   {ids[0]},
	}
	body, err := readYouTubeData(ctx, accessToken, youtubeAPIBaseURL+"/videos?"+query.Encode())
	if err != nil {
		return nil, fmt.Errorf("youtube content analytics: %w", err)
	}
	var response struct {
		Items []struct {
			ID         string `json:"id"`
			Statistics struct {
				ViewCount    string `json:"viewCount"`
				LikeCount    string `json:"likeCount"`
				CommentCount string `json:"commentCount"`
			} `json:"statistics"`
		} `json:"items"`
	}
	if err := json.Unmarshal(body, &response); err != nil {
		return nil, fmt.Errorf("decoding youtube content analytics: %w", err)
	}
	if len(response.Items) != 1 || (response.Items[0].ID != "" && response.Items[0].ID != ids[0]) {
		return nil, NewAnalyticsError(AnalyticsStatusNotFound, "content_not_found")
	}
	stats := response.Items[0].Statistics
	values := AnalyticsValues{}
	addStringMetric(values, MetricViews, stats.ViewCount)
	addStringMetric(values, MetricLikes, stats.LikeCount)
	addStringMetric(values, MetricComments, stats.CommentCount)
	return values, nil
}

func (y *YouTubeAdapter) FetchAccountAnalyticsMeasurements(ctx context.Context, accessToken string, input AccountAnalyticsRequest) (AnalyticsMeasurements, error) {
	lifetime, err := y.FetchAccountAnalytics(ctx, accessToken, input)
	if err != nil {
		return nil, err
	}
	measurements := youtubeLifetimeMeasurements(lifetime, AnalyticsMetricSubjectAccount)
	report, err := y.fetchYouTubeAnalyticsReport(ctx, accessToken, input.AccountID, input.ReportingPeriodStart, input.ReportingPeriodEnd, nil)
	if err != nil {
		return nil, err
	}
	addAnalyticsMeasurements(measurements, report)
	return measurements, nil
}

var youtubeReportingZone = sync.OnceValues(func() (*time.Location, error) {
	return time.LoadLocation("America/Los_Angeles")
})

func youtubeReportQuery(channelID string, start, end time.Time, metrics []string) (url.Values, error) {
	if start.IsZero() || end.IsZero() || !start.Before(end) {
		return nil, NewAnalyticsError(AnalyticsStatusFailed, "invalid_reporting_period")
	}
	zone, err := youtubeReportingZone()
	if err != nil {
		return nil, err
	}
	if channelID == "" {
		channelID = "MINE"
	}
	return url.Values{
		"ids":       {"channel==" + channelID},
		"startDate": {start.In(zone).Format(time.DateOnly)},
		"endDate":   {end.In(zone).Format(time.DateOnly)},
		"metrics":   {strings.Join(metrics, ",")},
	}, nil
}

func (y *YouTubeAdapter) FetchAccountDailyAnalytics(
	ctx context.Context,
	accessToken string,
	input AccountAnalyticsRequest,
) ([]AccountDailyReportRow, error) {
	query, err := youtubeReportQuery(input.AccountID, input.ReportingPeriodStart, input.ReportingPeriodEnd, youtubeAccountDailyReportMetrics)
	if err != nil {
		return nil, err
	}
	query.Set("dimensions", "day")
	query.Set("sort", "day")
	response, err := doYouTubeRequest(ctx, http.MethodGet, youtubeAnalyticsAPIBaseURL+"/reports?"+query.Encode(), nil, bearerHeaders(accessToken))
	if err != nil {
		return nil, fmt.Errorf("youtube daily analytics report: %w", err)
	}
	if response.statusCode < http.StatusOK || response.statusCode >= http.StatusMultipleChoices {
		return nil, youtubeAnalyticsError(response)
	}
	rows, err := decodeYouTubeDailyAnalyticsReport(response.body)
	if err != nil {
		return nil, fmt.Errorf("decoding youtube daily analytics report: %w", err)
	}
	return rows, nil
}

func (y *YouTubeAdapter) FetchContentAnalyticsMeasurements(ctx context.Context, accessToken string, input ContentAnalyticsRequest) (AnalyticsMeasurements, error) {
	lifetime, err := y.FetchContentAnalytics(ctx, accessToken, input)
	if err != nil {
		return nil, err
	}
	measurements := youtubeLifetimeMeasurements(lifetime, AnalyticsMetricSubjectContent)
	report, err := y.fetchYouTubeAnalyticsReport(ctx, accessToken, input.AccountID, input.ReportingPeriodStart, input.ReportingPeriodEnd, uniqueNonEmpty(input.ExternalIDs))
	if err != nil {
		return nil, err
	}
	addAnalyticsMeasurements(measurements, report)
	return measurements, nil
}

func youtubeLifetimeMeasurements(values AnalyticsValues, subject string) AnalyticsMeasurements {
	measurements := make(AnalyticsMeasurements, len(values))
	for metric, value := range values {
		aggregation := AnalyticsMetricAggregationLifetimeTotal
		if subject == AnalyticsMetricSubjectAccount && (metric == MetricFollowers || metric == MetricPosts) {
			aggregation = AnalyticsMetricAggregationCurrentSnapshot
		}
		measurements[metric] = AnalyticsMeasurement{
			Value: value,
			AnalyticsMetricMetadata: AnalyticsMetricMetadata{
				Unit:        AnalyticsMetricUnitCount,
				Aggregation: aggregation,
				Source:      youtubeDataAPIMetricSource,
			},
		}
	}
	return measurements
}

func addAnalyticsMeasurements(target, source AnalyticsMeasurements) {
	for metric, measurement := range source {
		target[metric] = measurement
	}
}

func (y *YouTubeAdapter) fetchYouTubeAnalyticsReport(
	ctx context.Context,
	accessToken, channelID string,
	start, end time.Time,
	videoIDs []string,
) (AnalyticsMeasurements, error) {
	query, err := youtubeReportQuery(channelID, start, end, youtubeAnalyticsReportMetrics)
	if err != nil {
		return nil, err
	}
	if len(videoIDs) > 0 {
		query.Set("filters", "video=="+strings.Join(videoIDs, ","))
	}
	response, err := doYouTubeRequest(ctx, http.MethodGet, youtubeAnalyticsAPIBaseURL+"/reports?"+query.Encode(), nil, bearerHeaders(accessToken))
	if err != nil {
		return nil, fmt.Errorf("youtube analytics report: %w", err)
	}
	if response.statusCode < http.StatusOK || response.statusCode >= http.StatusMultipleChoices {
		return nil, youtubeAnalyticsError(response)
	}
	measurements, err := decodeYouTubeAnalyticsReport(response.body, start, end)
	if err != nil {
		return nil, fmt.Errorf("decoding youtube analytics report: %w", err)
	}
	return measurements, nil
}

type youtubeAnalyticsColumnHeader struct {
	Name string `json:"name"`
}

type youtubeAnalyticsReportResponse struct {
	ColumnHeaders []youtubeAnalyticsColumnHeader `json:"columnHeaders"`
	Rows          [][]json.RawMessage            `json:"rows"`
}

func decodeYouTubeAnalyticsReport(body []byte, start, end time.Time) (AnalyticsMeasurements, error) {
	var report youtubeAnalyticsReportResponse
	if err := json.Unmarshal(body, &report); err != nil {
		return nil, err
	}
	if len(report.Rows) == 0 {
		return AnalyticsMeasurements{}, nil
	}
	return decodeYouTubeAnalyticsMeasurementsRow(report.ColumnHeaders, report.Rows[0], -1, start, end), nil
}

func decodeYouTubeDailyAnalyticsReport(body []byte) ([]AccountDailyReportRow, error) {
	var report youtubeAnalyticsReportResponse
	if err := json.Unmarshal(body, &report); err != nil {
		return nil, err
	}
	if len(report.Rows) == 0 {
		return []AccountDailyReportRow{}, nil
	}
	dayColumn := findYouTubeAnalyticsColumn(report.ColumnHeaders, "day")
	if dayColumn < 0 {
		return []AccountDailyReportRow{}, nil
	}
	zone, err := youtubeReportingZone()
	if err != nil {
		return nil, err
	}
	rows := make([]AccountDailyReportRow, 0, len(report.Rows))
	for _, row := range report.Rows {
		dayStart, ok := parseYouTubeAnalyticsDayCell(row, dayColumn, zone)
		if !ok {
			continue
		}
		measurements := decodeYouTubeAnalyticsMeasurementsRow(report.ColumnHeaders, row, dayColumn, dayStart, dayStart.AddDate(0, 0, 1))
		if len(measurements) == 0 {
			continue
		}
		rows = append(rows, AccountDailyReportRow{
			Date:         dayStart.Format(time.DateOnly),
			Measurements: measurements,
		})
	}
	return rows, nil
}

func findYouTubeAnalyticsColumn(headers []youtubeAnalyticsColumnHeader, name string) int {
	for column, header := range headers {
		if header.Name == name {
			return column
		}
	}
	return -1
}

func parseYouTubeAnalyticsDayCell(row []json.RawMessage, dayColumn int, zone *time.Location) (time.Time, bool) {
	if dayColumn >= len(row) || string(row[dayColumn]) == "null" {
		return time.Time{}, false
	}
	var rawDate string
	if err := json.Unmarshal(row[dayColumn], &rawDate); err != nil {
		return time.Time{}, false
	}
	dayTime, err := time.ParseInLocation(time.DateOnly, strings.TrimSpace(rawDate), zone)
	if err != nil {
		return time.Time{}, false
	}
	return dayTime, true
}

func decodeYouTubeAnalyticsMeasurementsRow(
	headers []youtubeAnalyticsColumnHeader,
	row []json.RawMessage,
	skipColumn int,
	start, end time.Time,
) AnalyticsMeasurements {
	measurements := AnalyticsMeasurements{}
	for column, header := range headers {
		if column == skipColumn || column >= len(row) || string(row[column]) == "null" {
			continue
		}
		value, err := strconv.ParseFloat(strings.Trim(string(row[column]), `"`), 64)
		if err != nil || math.IsNaN(value) || math.IsInf(value, 0) {
			continue
		}
		metric, normalized, unit, aggregation, ok := normalizeYouTubeAnalyticsMetric(header.Name, value)
		if !ok {
			continue
		}
		periodStart, periodEnd := start, end
		measurements[metric] = AnalyticsMeasurement{
			Value: normalized,
			AnalyticsMetricMetadata: AnalyticsMetricMetadata{
				Unit:        unit,
				Aggregation: aggregation,
				Source:      youtubeAnalyticsMetricSource,
				PeriodStart: &periodStart,
				PeriodEnd:   &periodEnd,
			},
		}
	}
	return measurements
}

func normalizeYouTubeAnalyticsMetric(name string, value float64) (string, int64, AnalyticsMetricUnit, AnalyticsMetricAggregation, bool) {
	metric := ""
	multiplier := float64(1)
	unit := AnalyticsMetricUnitCount
	aggregation := AnalyticsMetricAggregationReportingPeriodTotal
	switch name {
	case "views":
		metric = MetricReportViews
	case "estimatedMinutesWatched":
		metric = MetricEstimatedWatchTime
		multiplier = 60_000
		unit = AnalyticsMetricUnitMilliseconds
	case "averageViewDuration":
		metric = MetricAverageViewDuration
		multiplier = 1_000
		unit = AnalyticsMetricUnitMilliseconds
		aggregation = AnalyticsMetricAggregationReportingPeriodAverage
	case "averageViewPercentage":
		metric = MetricAverageViewPercentage
		multiplier = 100
		unit = AnalyticsMetricUnitBasisPoints
		aggregation = AnalyticsMetricAggregationReportingPeriodAverage
	case "subscribersGained":
		metric = MetricSubscribersGained
	case "subscribersLost":
		metric = MetricSubscribersLost
	case "likes":
		metric = MetricReportLikes
	case "comments":
		metric = MetricReportComments
	case "shares":
		metric = MetricReportShares
	default:
		return "", 0, "", "", false
	}
	return metric, int64(math.Round(value * multiplier)), unit, aggregation, true
}

func youtubeAnalyticsError(response *youtubeHTTPResponse) error {
	code := strings.TrimSpace(youtubeErrorReason(response.body))
	if !safeProviderCode.MatchString(code) {
		code = "provider_request_failed"
	}
	status := AnalyticsStatusFailed
	switch response.statusCode {
	case http.StatusUnauthorized, http.StatusForbidden:
		status = AnalyticsStatusPermissionRequired
		if response.statusCode == http.StatusForbidden && youtubeQuotaReason(code) {
			status = AnalyticsStatusRateLimited
		}
	case http.StatusTooManyRequests:
		status = AnalyticsStatusRateLimited
	case http.StatusNotFound:
		status = AnalyticsStatusNotFound
	}
	return NewAnalyticsError(status, code)
}

func addStringMetric(values AnalyticsValues, metric, raw string) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return
	}
	count, err := strconv.ParseInt(raw, 10, 64)
	if err == nil {
		values[metric] += count
	}
}
