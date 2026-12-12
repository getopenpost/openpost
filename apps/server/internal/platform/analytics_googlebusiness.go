package platform

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Local posts have no insights. A location can report daily counts, including
// the four separate impression series. Adding them would double-count people.
var businessDailyMetrics = []string{
	"WEBSITE_CLICKS", "CALL_CLICKS", "BUSINESS_DIRECTION_REQUESTS", "BUSINESS_BOOKINGS",
	"BUSINESS_IMPRESSIONS_DESKTOP_MAPS", "BUSINESS_IMPRESSIONS_DESKTOP_SEARCH",
	"BUSINESS_IMPRESSIONS_MOBILE_MAPS", "BUSINESS_IMPRESSIONS_MOBILE_SEARCH",
}
var performanceLocation = regexp.MustCompile(`^accounts/[0-9]+/(locations/[0-9]+)$`)

func (*GoogleBusinessAdapter) AnalyticsSupport() AnalyticsSupport {
	return AnalyticsSupport{Account: true, AccountRequiredScopes: []string{googleBusinessOAuthScopes[0]}}
}

func (*GoogleBusinessAdapter) FetchContentAnalytics(context.Context, string, ContentAnalyticsRequest) (AnalyticsValues, error) {
	return nil, NewAnalyticsError(AnalyticsStatusUnsupported, "no_local_post_insights")
}
func (*GoogleBusinessAdapter) FetchContentAnalyticsMeasurements(context.Context, string, ContentAnalyticsRequest) (AnalyticsMeasurements, error) {
	return nil, NewAnalyticsError(AnalyticsStatusUnsupported, "no_local_post_insights")
}

func (g *GoogleBusinessAdapter) FetchAccountAnalytics(ctx context.Context, token string, input AccountAnalyticsRequest) (AnalyticsValues, error) {
	data, err := g.FetchAccountAnalyticsMeasurements(ctx, token, input)
	if err != nil {
		return nil, err
	}
	values, _, err := data.ValuesAndMetadata(providerGoogleBusiness)
	return values, err
}

// LocationPeriod uses completed UTC dates. Both provider APIs take inclusive
// dates. Persisted measurements use the following midnight as the exclusive end.
func LocationPeriod(input AccountAnalyticsRequest) (time.Time, time.Time, error) {
	start, end := input.ReportingPeriodStart.UTC().Truncate(24*time.Hour), input.ReportingPeriodEnd.UTC().Truncate(24*time.Hour)
	if start.IsZero() || !end.After(start) || end.Sub(start) > 90*24*time.Hour {
		return time.Time{}, time.Time{}, NewAnalyticsError(AnalyticsStatusFailed, "invalid_location_period")
	}
	return start, end, nil
}

type businessDailyValue struct {
	Date  struct{ Year, Month, Day int }
	Value string
}

type businessDailyGroup struct{ DailyMetricTimeSeries []businessDailySeries }

type businessDailySeries struct {
	DailyMetric        string
	DailySubEntityType json.RawMessage
	TimeSeries         struct{ DatedValues []businessDailyValue }
}

func (g *GoogleBusinessAdapter) FetchAccountAnalyticsMeasurements(ctx context.Context, token string, input AccountAnalyticsRequest) (AnalyticsMeasurements, error) {
	match := performanceLocation.FindStringSubmatch(input.AccountID)
	if match == nil {
		return nil, NewAnalyticsError(AnalyticsStatusFailed, "invalid_location")
	}
	start, end, err := LocationPeriod(input)
	if err != nil {
		return nil, err
	}
	q := url.Values{"dailyMetrics": businessDailyMetrics}
	for field, date := range map[string]time.Time{"startDate": start, "endDate": end.AddDate(0, 0, -1)} {
		prefix := "dailyRange." + field + "."
		q.Set(prefix+"year", strconv.Itoa(date.Year()))
		q.Set(prefix+"month", strconv.Itoa(int(date.Month())))
		q.Set(prefix+"day", strconv.Itoa(date.Day()))
	}
	path := "https://businessprofileperformance.googleapis.com/v1/" + match[1] + ":fetchMultiDailyMetricsTimeSeries?" + q.Encode()
	body, err := DoRequestNoRedirect(ctx, http.MethodGet, path, nil, map[string]string{headerAuthorization: bearerPrefix + token})
	if err != nil {
		var remote *HTTPError
		if errors.As(err, &remote) && (remote.StatusCode == 401 || remote.StatusCode == 403) {
			return nil, NewAnalyticsError(AnalyticsStatusPermissionRequired, "location_access")
		}
		return nil, err
	}
	var data struct{ MultiDailyMetricTimeSeries []businessDailyGroup }
	if json.Unmarshal(body, &data) != nil {
		return nil, NewAnalyticsError(AnalyticsStatusFailed, "invalid_location_response")
	}
	return locationMeasurements(data.MultiDailyMetricTimeSeries, start, end)
}

func locationMeasurements(groups []businessDailyGroup, start, end time.Time) (AnalyticsMeasurements, error) {
	result := AnalyticsMeasurements{}
	for _, group := range groups {
		for _, series := range group.DailyMetricTimeSeries {
			if !slices.Contains(businessDailyMetrics, series.DailyMetric) || len(series.DailySubEntityType) > 0 || len(series.TimeSeries.DatedValues) == 0 {
				continue
			}
			name := strings.ToLower(series.DailyMetric)
			if _, ok := result[name]; ok {
				return nil, NewAnalyticsError(AnalyticsStatusFailed, "duplicate_location_metric")
			}
			total, err := series.total(start, end)
			if err != nil {
				return nil, err
			}
			if total.PeriodEnd != nil {
				result[name] = total
			}
		}
	}
	if len(result) == 0 {
		return nil, NewAnalyticsError(AnalyticsStatusPending, "location_activity_unavailable")
	}
	return result, nil
}

func (s businessDailySeries) total(start, end time.Time) (AnalyticsMeasurement, error) {
	seen := map[time.Time]bool{}
	var sum int64
	for _, item := range s.TimeSeries.DatedValues {
		d := item.Date
		day := time.Date(d.Year, time.Month(d.Month), d.Day, 0, 0, 0, 0, time.UTC)
		if day.Before(start) || !day.Before(end) || day.Day() != d.Day || int(day.Month()) != d.Month || seen[day] {
			return AnalyticsMeasurement{}, NewAnalyticsError(AnalyticsStatusFailed, "invalid_location_day")
		}
		seen[day] = true
		// Google omits the value field for a measured zero, not the date.
		if item.Value != "" {
			n, err := strconv.ParseInt(item.Value, 10, 64)
			if err != nil || n < 0 || sum > math.MaxInt64-n {
				return AnalyticsMeasurement{}, NewAnalyticsError(AnalyticsStatusFailed, "invalid_location_count")
			}
			sum += n
		}
	}
	// Google can lag. Preserve the actual covered interval, never fill gaps.
	for end.After(start) && !seen[end.AddDate(0, 0, -1)] {
		end = end.AddDate(0, 0, -1)
	}
	if int(end.Sub(start)/(24*time.Hour)) != len(seen) {
		return AnalyticsMeasurement{}, nil
	}
	return AnalyticsMeasurement{Value: sum, AnalyticsMetricMetadata: AnalyticsMetricMetadata{Unit: AnalyticsMetricUnitCount, Aggregation: AnalyticsMetricAggregationReportingPeriodTotal, PeriodStart: &start, PeriodEnd: &end}}, nil
}
