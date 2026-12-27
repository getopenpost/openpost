package analytics

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/uptrace/bun"
)

type AccountDailyMetric struct {
	Key    string `json:"key"`
	Unit   string `json:"unit"`
	Source string `json:"source"`
}

type AccountDailyPoint struct {
	Date   string           `json:"date"`
	Values map[string]int64 `json:"values"`
}

type AccountDailyReport struct {
	AccountID          string               `json:"account_id"`
	Platform           string               `json:"platform"`
	Source             string               `json:"source"`
	CurrentFollowers   *int64               `json:"current_followers,omitempty"`
	CurrentFollowersAt *time.Time           `json:"current_followers_at,omitempty"`
	Metrics            []AccountDailyMetric `json:"metrics" nullable:"false"`
	Days               []AccountDailyPoint  `json:"days" nullable:"false"`
}

var accountDailyMetricOrder = []string{
	platform.MetricReportViews,
	platform.MetricEstimatedWatchTime,
	platform.MetricSubscribersGained,
	platform.MetricSubscribersLost,
	platform.MetricReportLikes,
	platform.MetricReportComments,
	platform.MetricReportShares,
}

func prepareAccountDailyReportRows(
	account models.SocialAccount,
	rows []platform.AccountDailyReportRow,
	capturedAt time.Time,
) ([]models.AnalyticsAccountDailyReport, error) {
	if len(rows) == 0 {
		return nil, nil
	}
	byDate := make(map[string]models.AnalyticsAccountDailyReport, len(rows))
	dates := make([]string, 0, len(rows))
	for _, row := range rows {
		parsedDate, err := time.Parse(time.DateOnly, strings.TrimSpace(row.Date))
		if err != nil {
			return nil, fmt.Errorf("parse account daily report date %q: %w", row.Date, err)
		}
		reportDate := parsedDate.UTC()
		dateKey := reportDate.Format(time.DateOnly)
		values, metadata, err := row.Measurements.ValuesAndMetadata(account.Platform)
		if err != nil {
			return nil, fmt.Errorf("validate account daily report %s: %w", dateKey, err)
		}
		if len(values) == 0 {
			continue
		}
		metricsJSON, err := json.Marshal(values)
		if err != nil {
			return nil, fmt.Errorf("encode account daily report values %s: %w", dateKey, err)
		}
		metadataJSON, err := encodeMetricMetadata(metadata)
		if err != nil {
			return nil, err
		}
		if _, exists := byDate[dateKey]; !exists {
			dates = append(dates, dateKey)
		}
		byDate[dateKey] = models.AnalyticsAccountDailyReport{
			ID:                 uuid.NewString(),
			WorkspaceID:        account.WorkspaceID,
			SocialAccountID:    account.ID,
			Platform:           account.Platform,
			ReportDate:         reportDate,
			MetricsJSON:        string(metricsJSON),
			MetricMetadataJSON: metadataJSON,
			CapturedAt:         capturedAt,
		}
	}
	if len(dates) == 0 {
		return nil, nil
	}
	sort.Strings(dates)
	records := make([]models.AnalyticsAccountDailyReport, 0, len(dates))
	for _, dateKey := range dates {
		records = append(records, byDate[dateKey])
	}
	return records, nil
}

func upsertAccountDailyReports(ctx context.Context, db bun.IDB, records []models.AnalyticsAccountDailyReport) error {
	if len(records) == 0 {
		return nil
	}
	_, err := db.NewInsert().
		Model(&records).
		On("CONFLICT (social_account_id, report_date) DO UPDATE").
		Set("platform = EXCLUDED.platform").
		Set("metrics_json = EXCLUDED.metrics_json").
		Set("metric_metadata_json = EXCLUDED.metric_metadata_json").
		Set("captured_at = EXCLUDED.captured_at").
		Exec(ctx)
	if err != nil {
		return fmt.Errorf("store account daily analytics reports: %w", err)
	}
	return nil
}

func (s *Service) loadAccountDailyReport(
	ctx context.Context,
	workspaceID string,
	selectedAccounts []AccountOverview,
	performance []AccountPerformance,
	trends TrendSeries,
	days int,
	options OverviewOptions,
	start, end time.Time,
	location *time.Location,
) (*AccountDailyReport, error) {
	// Never combine or project daily provider reports across multiple accounts.
	if len(selectedAccounts) != 1 || len(options.AccountIDs) > 1 {
		return nil, nil
	}
	account := selectedAccounts[0]
	if len(options.AccountIDs) == 0 && overviewIncludesOtherAccount(account.ID, performance, trends) {
		return nil, nil
	}
	endDate := end.Add(-time.Nanosecond).In(location).Format(time.DateOnly)
	query := s.db.NewSelect().
		Model((*models.AnalyticsAccountDailyReport)(nil)).
		Where("workspace_id = ?", workspaceID).
		Where("social_account_id = ?", account.ID).
		Where("report_date <= ?", endDate).
		Order("report_date ASC")
	if days != 0 || options.From != "" {
		startDate := start.In(location).Format(time.DateOnly)
		query = query.Where("report_date >= ?", startDate)
	}

	var rows []models.AnalyticsAccountDailyReport
	if err := query.Scan(ctx, &rows); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("load account daily analytics reports: %w", err)
	}
	if len(rows) == 0 && account.Platform != "youtube" {
		return nil, nil
	}

	points, metricByKey := decodeAccountDailyReportRows(rows)
	metrics := orderedAccountDailyMetrics(metricByKey)
	return buildAccountDailyReport(account, points, metrics), nil
}

func decodeAccountDailyReportRows(rows []models.AnalyticsAccountDailyReport) ([]AccountDailyPoint, map[string]AccountDailyMetric) {
	metricByKey := make(map[string]AccountDailyMetric)
	points := make([]AccountDailyPoint, 0, len(rows))
	for _, row := range rows {
		values, metadata := decodeAnalyticsMetrics(
			row.MetricsJSON,
			row.MetricMetadataJSON,
			platform.AnalyticsMetricSubjectAccount,
			row.Platform,
		)
		if len(values) == 0 {
			continue
		}
		pointValues := make(map[string]int64, len(values))
		for key, value := range values {
			pointValues[key] = value
			if _, exists := metricByKey[key]; !exists {
				metricByKey[key] = accountDailyMetricDescriptor(key, row.Platform, metadata[key])
			}
		}
		points = append(points, AccountDailyPoint{
			Date:   row.ReportDate.UTC().Format(time.DateOnly),
			Values: pointValues,
		})
	}
	return points, metricByKey
}

func accountDailyMetricDescriptor(key, platformName string, meta platform.AnalyticsMetricMetadata) AccountDailyMetric {
	unit := string(meta.Unit)
	if unit == "" {
		unit = string(platform.AnalyticsMetricUnitCount)
	}
	metricSource := strings.TrimSpace(meta.Source)
	if metricSource == "" {
		metricSource = platformName
	}
	return AccountDailyMetric{
		Key:    key,
		Unit:   unit,
		Source: metricSource,
	}
}

func buildAccountDailyReport(account AccountOverview, points []AccountDailyPoint, metrics []AccountDailyMetric) *AccountDailyReport {
	source := account.Platform
	if followersMeta, ok := account.MetricMetadata[platform.MetricFollowers]; ok && strings.TrimSpace(followersMeta.Source) != "" {
		source = strings.TrimSpace(followersMeta.Source)
	}
	if len(metrics) > 0 && strings.TrimSpace(metrics[0].Source) != "" {
		source = strings.TrimSpace(metrics[0].Source)
	}

	report := &AccountDailyReport{
		AccountID: account.ID,
		Platform:  account.Platform,
		Source:    source,
		Metrics:   metrics,
		Days:      points,
	}
	if followers, ok := compatibleCountMetricValue(
		account.Metrics,
		account.MetricMetadata,
		platform.MetricFollowers,
		platform.AnalyticsMetricAggregationCurrentSnapshot,
	); ok {
		value := followers
		report.CurrentFollowers = &value
		if !account.LastSyncedAt.IsZero() {
			syncedAt := account.LastSyncedAt.UTC()
			report.CurrentFollowersAt = &syncedAt
		}
	}
	return report
}

func overviewIncludesOtherAccount(accountID string, performance []AccountPerformance, trends TrendSeries) bool {
	for _, item := range performance {
		if item.AccountID != "" && item.AccountID != accountID {
			return true
		}
	}
	for _, series := range [][]DailyBreakdownPoint{trends.Visibility, trends.Engagement, trends.Views, trends.Followers} {
		for _, point := range series {
			for _, part := range point.Items {
				if part.AccountID != "" && part.AccountID != accountID {
					return true
				}
			}
		}
	}
	return false
}

func orderedAccountDailyMetrics(byKey map[string]AccountDailyMetric) []AccountDailyMetric {
	if len(byKey) == 0 {
		return []AccountDailyMetric{}
	}
	ordered := make([]AccountDailyMetric, 0, len(byKey))
	for _, key := range accountDailyMetricOrder {
		if metric, ok := byKey[key]; ok {
			ordered = append(ordered, metric)
		}
	}
	extraKeys := make([]string, 0, len(byKey))
	for key := range byKey {
		if !slices.Contains(accountDailyMetricOrder, key) {
			extraKeys = append(extraKeys, key)
		}
	}
	sort.Strings(extraKeys)
	for _, key := range extraKeys {
		ordered = append(ordered, byKey[key])
	}
	return ordered
}
