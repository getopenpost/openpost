package zernio

import (
	"context"
	"encoding/json"
	"net/url"
	"regexp"
	"time"

	"github.com/openpost/backend/internal/platform"
)

// Google Business exposes reporting periods for locations, never counters
// for individual updates. Keep the ordinary account snapshot path separate.
type locationFeatures struct{ *Features }

func (f *Features) ForAccount() platform.ConnectionFeatures {
	if f.network == "googlebusiness" {
		return locationFeatures{f}
	}
	return f
}

func (f locationFeatures) FetchContentAnalyticsMeasurements(context.Context, string, platform.ContentAnalyticsRequest) (platform.AnalyticsMeasurements, error) {
	return nil, platform.NewAnalyticsError(platform.AnalyticsStatusUnsupported, "no_local_post_insights")
}

func (f locationFeatures) FetchAccountAnalytics(ctx context.Context, token string, input platform.AccountAnalyticsRequest) (platform.AnalyticsValues, error) {
	data, err := f.FetchAccountAnalyticsMeasurements(ctx, token, input)
	if err != nil {
		return nil, err
	}
	values, _, err := data.ValuesAndMetadata("zernio")
	return values, err
}

type locationInsights struct {
	Meta struct {
		AccountID, Platform, PlatformPostID, FromDate, ToDate, Granularity, GroupBy, Entity string
		Stale, SyncPending                                                                  bool
	}
	Data []struct{ Metrics map[string]*json.Number }
}

var locationMetricName = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]{0,80}$`)

func (f locationFeatures) FetchAccountAnalyticsMeasurements(ctx context.Context, _ string, input platform.AccountAnalyticsRequest) (platform.AnalyticsMeasurements, error) {
	if f.network != "googlebusiness" || input.AccountID != f.user || !f.AnalyticsSupport().Account {
		return nil, ErrForbidden
	}
	start, end, err := platform.LocationPeriod(input)
	if err != nil {
		return nil, err
	}
	from, to := start.Format(time.DateOnly), end.AddDate(0, 0, -1).Format(time.DateOnly)
	q := url.Values{"accountId": {f.account}, "granularity": {"total"}, "fromDate": {from}, "toDate": {to}}
	var insights locationInsights
	if err = f.get(ctx, "/metrics/insights?"+q.Encode(), &insights); err != nil {
		return nil, err
	}
	if !insights.matches(f, from, to) {
		return nil, errResponse
	}
	if insights.Meta.Stale || insights.Meta.SyncPending || len(insights.Data) == 0 {
		return nil, platform.NewAnalyticsError(platform.AnalyticsStatusPending, "location_activity_unavailable")
	}
	return insights.measurements(start, end)
}

func (data locationInsights) matches(f locationFeatures, from, to string) bool {
	m := data.Meta
	return f.matches(m.AccountID, m.Platform) && m.PlatformPostID == "" && m.Entity == "insights" && m.FromDate == from && m.ToDate == to && m.GroupBy == "none" && m.Granularity == "total"
}

func (data locationInsights) measurements(start, end time.Time) (platform.AnalyticsMeasurements, error) {
	if len(data.Data) != 1 {
		return nil, errResponse
	}
	result := platform.AnalyticsMeasurements{}
	// The default Google Business insight series are counts. Preserve each
	// provider name, including distinct Search and Maps impressions.
	for name, value := range data.Data[0].Metrics {
		if value == nil || !locationMetricName.MatchString(name) {
			continue
		}
		n, err := value.Int64()
		if err != nil || n < 0 {
			return nil, errResponse
		}
		result[name] = platform.AnalyticsMeasurement{Value: n, AnalyticsMetricMetadata: platform.AnalyticsMetricMetadata{Unit: platform.AnalyticsMetricUnitCount, Aggregation: platform.AnalyticsMetricAggregationReportingPeriodTotal, Source: "zernio", PeriodStart: &start, PeriodEnd: &end}}
	}
	if len(result) == 0 {
		return nil, platform.NewAnalyticsError(platform.AnalyticsStatusPending, "location_activity_unavailable")
	}
	return result, nil
}
