package platform

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"slices"
	"strings"
	"time"
)

// FetchAccountDailyAnalytics uses LinkedIn's member-wide report. It includes
// posts we cannot list and must stay separate from per-post measurements.
func (l *LinkedInAdapter) FetchAccountDailyAnalytics(ctx context.Context, token string, input AccountAnalyticsRequest) ([]AccountDailyReportRow, error) {
	// A Page admin's grant may include their personal scopes as well.
	if !l.enableMemberAnalytics || linkedinAnalyticsAccountType(input.AccountID, input.CapabilityState) != "person" ||
		!strings.HasPrefix(linkedInAuthorURN(input.AccountID), "urn:li:person:") ||
		len(MissingAnalyticsScopes(strings.Join(input.GrantedScopes, " "), []string{linkedinScopeMemberPostAnalytics})) != 0 {
		return nil, nil
	}
	start := input.ReportingPeriodStart.UTC().Truncate(24 * time.Hour)
	end := input.ReportingPeriodEnd.UTC().Truncate(24 * time.Hour)
	if start.IsZero() || !start.Before(end) {
		return nil, NewAnalyticsError(AnalyticsStatusFailed, "invalid_reporting_period")
	}
	// Rest.li expects literal date punctuation and an exclusive end date.
	dateRange := fmt.Sprintf("(start:(day:%d,month:%d,year:%d),end:(day:%d,month:%d,year:%d))",
		start.Day(), start.Month(), start.Year(), end.Day(), end.Month(), end.Year())
	byDay := make(map[string]AnalyticsMeasurements)
	// Reach and link clicks can only be queried as totals, not by day.
	for _, metric := range []struct{ query, key string }{
		{"IMPRESSION", MetricImpressions}, {"REACTION", MetricReactions}, {"COMMENT", MetricComments},
		{"RESHARE", MetricReposts}, {"POST_SAVE", MetricSaves}, {"POST_SEND", "sends"},
	} {
		endpoint := "https://api.linkedin.com/rest/memberCreatorPostAnalytics?q=me&aggregation=DAILY&queryType=" + metric.query + "&dateRange=" + dateRange + "&count=100"
		if err := fetchLinkedInDailyMetric(ctx, token, endpoint, metric.key, start, end, byDay); err != nil {
			return nil, fmt.Errorf("linkedin member daily %s: %w", metric.key, err)
		}
	}
	rows := make([]AccountDailyReportRow, 0, len(byDay))
	for _, date := range slices.Sorted(maps.Keys(byDay)) {
		rows = append(rows, AccountDailyReportRow{Date: date, Measurements: byDay[date]})
	}
	return rows, nil
}

func fetchLinkedInDailyMetric(ctx context.Context, token, endpoint, key string, start, end time.Time, byDay map[string]AnalyticsMeasurements) error {
	headers := linkedinHeaders(token, linkedInAPIVersion())
	cursor := ""
	for range 8 {
		offset, err := nativePostOffset(cursor)
		if err != nil {
			return err
		}
		body, err := DoRequest(ctx, http.MethodGet, fmt.Sprintf("%s&start=%d", endpoint, offset), nil, headers)
		if err != nil {
			return err
		}
		var result struct {
			Elements []linkedinDailyPoint
			Paging   struct{ Links []nativeLinkedInLink }
		}
		if json.Unmarshal(body, &result) != nil || result.Elements == nil {
			return NewAnalyticsError(AnalyticsStatusFailed, "invalid_linkedin_daily_report")
		}
		for _, point := range result.Elements {
			if err := point.add(byDay, key, start, end); err != nil {
				return err
			}
		}
		page, err := nativeLinkedInContinuation(result.Paging.Links, offset, cursor)
		if err != nil || page.NextCursor == "" {
			return err
		}
		cursor = page.NextCursor
	}
	return NewAnalyticsError(AnalyticsStatusFailed, "linkedin_daily_page_limit")
}

type linkedinDailyPoint struct {
	Count     *int64
	DateRange struct{ Start, End linkedinReportDate }
}

type linkedinReportDate struct{ Year, Month, Day int }

func (p linkedinDailyPoint) add(byDay map[string]AnalyticsMeasurements, key string, start, end time.Time) error {
	d := p.DateRange.Start
	day := time.Date(d.Year, time.Month(d.Month), d.Day, 0, 0, 0, 0, time.UTC)
	next := day.AddDate(0, 0, 1)
	if day.Before(start) || !day.Before(end) || day.Day() != d.Day || int(day.Month()) != d.Month ||
		p.DateRange.End != (linkedinReportDate{next.Year(), int(next.Month()), next.Day()}) {
		return NewAnalyticsError(AnalyticsStatusFailed, "invalid_linkedin_daily_period")
	}
	date := day.Format(time.DateOnly)
	if byDay[date] == nil {
		byDay[date] = AnalyticsMeasurements{}
	}
	if _, duplicate := byDay[date][key]; duplicate || p.Count == nil || *p.Count < 0 {
		return NewAnalyticsError(AnalyticsStatusFailed, "invalid_linkedin_daily_count")
	}
	byDay[date][key] = AnalyticsMeasurement{
		Value: *p.Count,
		AnalyticsMetricMetadata: AnalyticsMetricMetadata{
			Unit: AnalyticsMetricUnitCount, Aggregation: AnalyticsMetricAggregationReportingPeriodTotal,
			PeriodStart: &day, PeriodEnd: &next,
		},
	}
	return nil
}
