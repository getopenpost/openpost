package zernio

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"net/url"
	"time"

	"github.com/openpost/backend/internal/platform"
)

type measurement struct {
	AccountID, ProfileID, Platform, PlatformPostID, SyncStatus string
	Metrics                                                    map[string]*json.Number
}

type metricsPage struct {
	Data []measurement
	Meta struct {
		FromDate string `json:"fromDate"`
		ToDate   string `json:"toDate"`
	}
}

type accountMetricSpec struct {
	metric      string
	unit        platform.AnalyticsMetricUnit
	aggregation platform.AnalyticsMetricAggregation
	signed      bool
}

var postMetrics = map[string]string{
	"likes": platform.MetricLikes, "comments": platform.MetricComments, "shares": platform.MetricShares,
	"saves": platform.MetricSaves, "clicks": platform.MetricClicks, "impressions": platform.MetricImpressions,
	"reach": platform.MetricReach, "views": platform.MetricViews, "engagement": platform.MetricEngagements,
}

// accountMetricSpecs maps every metric returned by GET /v2/metrics/accounts
// with its truthful unit and aggregation semantics.
var accountMetricSpecs = map[string]accountMetricSpec{
	// Account-wide current snapshots.
	"followers":    {metric: platform.MetricFollowers, unit: platform.AnalyticsMetricUnitCount, aggregation: platform.AnalyticsMetricAggregationCurrentSnapshot},
	"following":    {metric: platform.MetricFollowing, unit: platform.AnalyticsMetricUnitCount, aggregation: platform.AnalyticsMetricAggregationCurrentSnapshot},
	"mediaCount":   {metric: platform.MetricPosts, unit: platform.AnalyticsMetricUnitCount, aggregation: platform.AnalyticsMetricAggregationCurrentSnapshot},
	"videoCount":   {metric: platform.MetricPosts, unit: platform.AnalyticsMetricUnitCount, aggregation: platform.AnalyticsMetricAggregationCurrentSnapshot},
	"tweetCount":   {metric: platform.MetricPosts, unit: platform.AnalyticsMetricUnitCount, aggregation: platform.AnalyticsMetricAggregationCurrentSnapshot},
	"postsCount":   {metric: platform.MetricPosts, unit: platform.AnalyticsMetricUnitCount, aggregation: platform.AnalyticsMetricAggregationCurrentSnapshot},
	"pinCount":     {metric: platform.MetricPosts, unit: platform.AnalyticsMetricUnitCount, aggregation: platform.AnalyticsMetricAggregationCurrentSnapshot},
	"listedCount":  {metric: "listed_count", unit: platform.AnalyticsMetricUnitCount, aggregation: platform.AnalyticsMetricAggregationCurrentSnapshot},
	"boardCount":   {metric: "board_count", unit: platform.AnalyticsMetricUnitCount, aggregation: platform.AnalyticsMetricAggregationCurrentSnapshot},
	"monthlyViews": {metric: "monthly_views", unit: platform.AnalyticsMetricUnitCount, aggregation: platform.AnalyticsMetricAggregationCurrentSnapshot},

	// Account-wide lifetime totals.
	"channelViews": {metric: "channel_views", unit: platform.AnalyticsMetricUnitCount, aggregation: platform.AnalyticsMetricAggregationLifetimeTotal},
	"profileLikes": {metric: "profile_likes", unit: platform.AnalyticsMetricUnitCount, aggregation: platform.AnalyticsMetricAggregationLifetimeTotal},

	// Account reporting-period totals (across Zernio + external posts in [fromDate, toDate]).
	"impressions":     {metric: platform.MetricImpressions, unit: platform.AnalyticsMetricUnitCount, aggregation: platform.AnalyticsMetricAggregationReportingPeriodTotal},
	"reach":           {metric: platform.MetricReach, unit: platform.AnalyticsMetricUnitCount, aggregation: platform.AnalyticsMetricAggregationReportingPeriodTotal},
	"views":           {metric: platform.MetricViews, unit: platform.AnalyticsMetricUnitCount, aggregation: platform.AnalyticsMetricAggregationReportingPeriodTotal},
	"likes":           {metric: platform.MetricLikes, unit: platform.AnalyticsMetricUnitCount, aggregation: platform.AnalyticsMetricAggregationReportingPeriodTotal},
	"comments":        {metric: platform.MetricComments, unit: platform.AnalyticsMetricUnitCount, aggregation: platform.AnalyticsMetricAggregationReportingPeriodTotal},
	"shares":          {metric: platform.MetricShares, unit: platform.AnalyticsMetricUnitCount, aggregation: platform.AnalyticsMetricAggregationReportingPeriodTotal},
	"saves":           {metric: platform.MetricSaves, unit: platform.AnalyticsMetricUnitCount, aggregation: platform.AnalyticsMetricAggregationReportingPeriodTotal},
	"clicks":          {metric: platform.MetricClicks, unit: platform.AnalyticsMetricUnitCount, aggregation: platform.AnalyticsMetricAggregationReportingPeriodTotal},
	"engagement":      {metric: platform.MetricEngagements, unit: platform.AnalyticsMetricUnitCount, aggregation: platform.AnalyticsMetricAggregationReportingPeriodTotal},
	"postCount":       {metric: "period_posts", unit: platform.AnalyticsMetricUnitCount, aggregation: platform.AnalyticsMetricAggregationReportingPeriodTotal},
	"followersGrowth": {metric: "followers_growth", unit: platform.AnalyticsMetricUnitCount, aggregation: platform.AnalyticsMetricAggregationReportingPeriodTotal, signed: true},

	// Account reporting-period rates (percentages converted to integer basis points).
	"engagementRate":         {metric: "engagement_rate", unit: platform.AnalyticsMetricUnitBasisPoints, aggregation: platform.AnalyticsMetricAggregationReportingPeriodAverage},
	"followersGrowthPercent": {metric: "followers_growth_percent", unit: platform.AnalyticsMetricUnitBasisPoints, aggregation: platform.AnalyticsMetricAggregationReportingPeriodAverage, signed: true},
}

func (f *Features) fetchMetricsPage(ctx context.Context, path string) (metricsPage, error) {
	var page metricsPage
	if err := f.get(ctx, path, &page); err != nil {
		var httpErr *platform.HTTPError
		if errors.Is(err, ErrForbidden) || errors.Is(err, ErrUnauthorized) ||
			(errors.As(err, &httpErr) && httpErr.StatusCode == http.StatusPaymentRequired) {
			return metricsPage{}, platform.NewAnalyticsError(platform.AnalyticsStatusPermissionRequired, "zernio_access")
		}
		return metricsPage{}, err
	}
	return page, nil
}

func (f *Features) FetchAccountAnalytics(ctx context.Context, token string, input platform.AccountAnalyticsRequest) (platform.AnalyticsValues, error) {
	measurements, err := f.FetchAccountAnalyticsMeasurements(ctx, token, input)
	if err != nil {
		return nil, err
	}
	values, _, err := measurements.ValuesAndMetadata("zernio")
	return values, err
}

func (f *Features) FetchAccountAnalyticsMeasurements(ctx context.Context, _ string, input platform.AccountAnalyticsRequest) (platform.AnalyticsMeasurements, error) {
	if input.AccountID != f.user || !f.AnalyticsSupport().Account {
		return nil, ErrForbidden
	}
	q := url.Values{"accountId": {f.account}}
	if !input.ReportingPeriodStart.IsZero() && input.ReportingPeriodEnd.After(input.ReportingPeriodStart) {
		q.Set("fromDate", input.ReportingPeriodStart.UTC().Format(time.DateOnly))
		q.Set("toDate", input.ReportingPeriodEnd.UTC().Format(time.DateOnly))
	}
	page, err := f.fetchMetricsPage(ctx, "/metrics/accounts?"+q.Encode())
	if err != nil {
		return nil, err
	}
	periodStart, periodEnd := resolveAccountPeriod(page.Meta.FromDate, page.Meta.ToDate, input)
	for _, row := range page.Data {
		if !f.matches(row.AccountID, row.Platform) || row.ProfileID != f.state.ProfileID || row.PlatformPostID != "" {
			continue
		}
		measurements, err := row.accountMeasurements(periodStart, periodEnd)
		if err != nil {
			return nil, err
		}
		if len(measurements) > 0 {
			return measurements, nil
		}
	}
	return nil, platform.NewAnalyticsError(platform.AnalyticsStatusPending, "zernio_not_synced")
}

func (f *Features) FetchContentAnalytics(ctx context.Context, token string, input platform.ContentAnalyticsRequest) (platform.AnalyticsValues, error) {
	measurements, err := f.FetchContentAnalyticsMeasurements(ctx, token, input)
	if err != nil {
		return nil, err
	}
	values, _, err := measurements.ValuesAndMetadata("zernio")
	return values, err
}

func (f *Features) FetchContentAnalyticsMeasurements(ctx context.Context, _ string, input platform.ContentAnalyticsRequest) (platform.AnalyticsMeasurements, error) {
	if input.AccountID != f.user || !f.AnalyticsSupport().Content || len(input.ExternalIDs) != 1 {
		return nil, ErrForbidden
	}
	post := input.ExternalIDs[0]
	if !socialIdentifier.MatchString(post) {
		return nil, errRequest
	}
	page, err := f.fetchMetricsPage(ctx, "/metrics/posts?platformPostId="+url.QueryEscape(post))
	if err != nil {
		return nil, err
	}
	for _, row := range page.Data {
		if !f.matches(row.AccountID, row.Platform) || row.ProfileID != f.state.ProfileID || row.PlatformPostID != post {
			continue
		}
		if row.SyncStatus != "synced" {
			if row.SyncStatus == "unavailable" {
				return nil, platform.NewAnalyticsError(platform.AnalyticsStatusUnsupported, "zernio_unavailable")
			}
			if row.SyncStatus == "failed" {
				return nil, platform.NewAnalyticsError(platform.AnalyticsStatusFailed, "zernio_sync_failed")
			}
			break
		}
		measurements, err := row.contentMeasurements()
		if err != nil {
			return nil, err
		}
		if len(measurements) > 0 {
			return measurements, nil
		}
	}
	return nil, platform.NewAnalyticsError(platform.AnalyticsStatusPending, "zernio_not_synced")
}

func resolveAccountPeriod(metaFrom, metaTo string, input platform.AccountAnalyticsRequest) (*time.Time, *time.Time) {
	if metaFrom != "" && metaTo != "" {
		from, errFrom := time.Parse(time.DateOnly, metaFrom)
		to, errTo := time.Parse(time.DateOnly, metaTo)
		if errFrom == nil && errTo == nil && !to.Before(from) {
			start := from.UTC()
			end := to.UTC().AddDate(0, 0, 1)
			return &start, &end
		}
	}
	if !input.ReportingPeriodStart.IsZero() && input.ReportingPeriodEnd.After(input.ReportingPeriodStart) {
		start := input.ReportingPeriodStart.UTC()
		end := input.ReportingPeriodEnd.UTC()
		return &start, &end
	}
	return nil, nil
}

func (row measurement) accountMeasurements(periodStart, periodEnd *time.Time) (platform.AnalyticsMeasurements, error) {
	measurements := make(platform.AnalyticsMeasurements)
	for key, spec := range accountMetricSpecs {
		raw := row.Metrics[key]
		if raw == nil {
			continue
		}
		isPeriod := spec.aggregation == platform.AnalyticsMetricAggregationReportingPeriodTotal ||
			spec.aggregation == platform.AnalyticsMetricAggregationReportingPeriodAverage
		if isPeriod && (periodStart == nil || periodEnd == nil) {
			continue
		}
		value, err := parseMetricNumber(raw, spec.unit, spec.signed)
		if err != nil {
			return nil, err
		}
		meta := platform.AnalyticsMetricMetadata{
			Unit:        spec.unit,
			Aggregation: spec.aggregation,
			Source:      "zernio",
		}
		if isPeriod {
			meta.PeriodStart = periodStart
			meta.PeriodEnd = periodEnd
		}
		if previous, ok := measurements[spec.metric]; !ok || previous.Value < value {
			measurements[spec.metric] = platform.AnalyticsMeasurement{Value: value, AnalyticsMetricMetadata: meta}
		}
	}
	return measurements, nil
}

func (row measurement) contentMeasurements() (platform.AnalyticsMeasurements, error) {
	measurements := make(platform.AnalyticsMeasurements)
	for key, metric := range postMetrics {
		raw := row.Metrics[key]
		if raw == nil {
			continue
		}
		value, err := parseMetricNumber(raw, platform.AnalyticsMetricUnitCount, false)
		if err != nil {
			return nil, err
		}
		if previous, ok := measurements[metric]; !ok || previous.Value < value {
			measurements[metric] = platform.AnalyticsMeasurement{
				Value: value,
				AnalyticsMetricMetadata: platform.AnalyticsMetricMetadata{
					Unit:        platform.AnalyticsMetricUnitCount,
					Aggregation: platform.AnalyticsMetricAggregationLifetimeTotal,
					Source:      "zernio",
				},
			}
		}
	}
	return measurements, nil
}

func parseMetricNumber(raw *json.Number, unit platform.AnalyticsMetricUnit, signed bool) (int64, error) {
	if unit == platform.AnalyticsMetricUnitBasisPoints {
		v, err := raw.Float64()
		if err != nil || math.IsNaN(v) || math.IsInf(v, 0) || (!signed && v < 0) {
			return 0, errResponse
		}
		return int64(math.Round(v * 100)), nil
	}
	v, err := raw.Int64()
	if err != nil || (!signed && v < 0) {
		return 0, errResponse
	}
	return v, nil
}
