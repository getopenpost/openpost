package analytics

import (
	"bufio"
	"context"
	"encoding/csv"
	"errors"
	"fmt"
	"io"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	_ "time/tzdata" // IANA zones must resolve on hosts without a system zoneinfo database.

	"github.com/openpost/backend/internal/textutil"

	"github.com/openpost/backend/internal/platform"
)

// Export groupings. "post" keeps one row per published destination output;
// every other value aggregates the same rows into buckets.
const (
	ExportGroupPost     = "post"
	ExportGroupDay      = "day"
	ExportGroupWeek     = "week"
	ExportGroupMonth    = "month"
	ExportGroupPlatform = "platform"
	ExportGroupAccount  = "account"
)

var (
	ErrInvalidExportOptions = errors.New("invalid analytics export options")

	exportMetricKeyPattern = regexp.MustCompile(`^[a-z][a-z0-9_]{0,39}$`)
	// exportMetricOrder keeps the common counters first so exports from
	// different workspaces line up; provider-specific keys follow alphabetically.
	exportMetricOrder = []string{
		platform.MetricViews, platform.MetricImpressions, platform.MetricReach,
		platform.MetricLikes, platform.MetricReactions, platform.MetricComments,
		platform.MetricReposts, platform.MetricQuotes, platform.MetricShares,
		platform.MetricSaves, platform.MetricClicks, platform.MetricVideoViews,
		"visibility",
	}
)

// ExportOptions selects what an export contains. The zero value exports every
// account and metric for all time, one row per post, in UTC.
type ExportOptions struct {
	From      string
	To        string
	Days      int
	AccountID string
	// AccountIDs selects individual accounts. Empty means every account.
	AccountIDs []string
	// Platforms limits posts, accounts and daily trends to these platforms.
	Platforms []string
	GroupBy   string
	// Metrics limits post and grouped-report columns. Empty means every measured metric.
	Metrics  []string
	Location *time.Location
}

// ExportTable is a header row plus typed cells. A nil cell means "not
// measured", which is different from a measured zero.
type ExportTable struct {
	Columns []string `json:"columns"`
	Rows    [][]any  `json:"rows"`
}

// ExportDataset From and To are calendar days in the Workspace timezone,
// matching the daily trend rows and the dashboard; only publish times and day,
// week and month groups follow Timezone.
type ExportDataset struct {
	GeneratedAt time.Time `json:"generated_at"`
	Timezone    string    `json:"timezone"`
	RangeDays   int       `json:"range_days"`
	From        string    `json:"from"`
	To          string    `json:"to"`
	GroupBy     string    `json:"group_by"`
	Metrics     []string  `json:"metrics"`
	// Grouped is the table for GroupBy; for "post" it equals Posts.
	Grouped  ExportTable `json:"grouped"`
	Posts    ExportTable `json:"posts"`
	Daily    ExportTable `json:"daily"`
	Accounts ExportTable `json:"accounts"`
}

func NormalizeExportGroupBy(value string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "", ExportGroupPost:
		return ExportGroupPost, nil
	case ExportGroupDay, ExportGroupWeek, ExportGroupMonth, ExportGroupPlatform, ExportGroupAccount:
		return strings.ToLower(strings.TrimSpace(value)), nil
	default:
		return "", ErrInvalidExportOptions
	}
}

// PreparedExport holds the filtered source rows for an analytics export so CSV
// can stream directly to an io.Writer without materializing intermediate
// [][]any tables or building unrelated datasets.
type PreparedExport struct {
	GeneratedAt time.Time
	Timezone    string
	RangeDays   int
	From        string
	To          string
	GroupBy     string
	Metrics     []string

	content  []ContentOverview
	trends   TrendSeries
	accounts []AccountOverview
	scope    exportScope
	location *time.Location
}

func (s *Service) PrepareExport(ctx context.Context, workspaceID string, options ExportOptions) (*PreparedExport, error) {
	groupBy, err := NormalizeExportGroupBy(options.GroupBy)
	if err != nil {
		return nil, err
	}
	location := options.Location
	if location == nil {
		location = time.UTC
	}
	accountIDs := normalizedOverviewAccountIDs(options.AccountID, options.AccountIDs)
	scope := exportScope{accounts: make(map[string]bool, len(accountIDs)), platforms: make(map[string]bool, len(options.Platforms))}
	for _, id := range accountIDs {
		scope.accounts[id] = true
	}
	for _, name := range options.Platforms {
		if name = strings.ToLower(strings.TrimSpace(name)); name != "" {
			scope.platforms[name] = true
		}
	}
	requested, err := normalizeExportMetrics(options.Metrics)
	if err != nil {
		return nil, err
	}

	// One unpaged pass keeps the export complete without rebuilding the
	// overview for every page of a large workspace.
	overview, err := s.OverviewWithOptions(ctx, workspaceID, options.Days, OverviewOptions{
		From: options.From, To: options.To, AccountIDs: accountIDs, Sort: "newest", Unpaged: true,
	})
	if err != nil {
		return nil, err
	}
	workspaceLocation, err := s.workspaceLocation(ctx, workspaceID)
	if err != nil {
		return nil, err
	}
	content := filterExportContent(overview.Content, scope)
	sort.SliceStable(content, func(i, j int) bool { return content[i].PublishedAt.Before(content[j].PublishedAt) })

	metrics := requested
	if len(metrics) == 0 {
		metrics = measuredContentMetrics(content)
	}

	return &PreparedExport{
		GeneratedAt: overview.GeneratedAt.In(location),
		Timezone:    location.String(),
		RangeDays:   overview.RangeDays,
		From:        overview.RangeStart.In(workspaceLocation).Format("2006-01-02"),
		To:          overview.RangeEnd.Add(-time.Nanosecond).In(workspaceLocation).Format("2006-01-02"),
		GroupBy:     groupBy,
		Metrics:     metrics,
		content:     content,
		trends:      overview.Trends,
		accounts:    overview.Accounts,
		scope:       scope,
		location:    location,
	}, nil
}

func (s *Service) BuildExport(ctx context.Context, workspaceID string, options ExportOptions) (ExportDataset, error) {
	prepared, err := s.PrepareExport(ctx, workspaceID, options)
	if err != nil {
		return ExportDataset{}, err
	}
	return prepared.Dataset(), nil
}

func (p *PreparedExport) Dataset() ExportDataset {
	dataset := ExportDataset{
		GeneratedAt: p.GeneratedAt,
		Timezone:    p.Timezone,
		RangeDays:   p.RangeDays,
		From:        p.From,
		To:          p.To,
		GroupBy:     p.GroupBy,
		Metrics:     p.Metrics,
		Posts:       exportPostsTable(p.content, p.Metrics, p.location),
		Daily:       exportDailyTable(p.trends, p.scope),
		Accounts:    exportAccountsTable(p.accounts, p.scope, p.location),
	}
	if p.GroupBy == ExportGroupPost {
		dataset.Grouped = dataset.Posts
	} else {
		dataset.Grouped = exportGroupedTable(p.content, p.Metrics, p.GroupBy, p.location)
	}
	return dataset
}

// Table materializes only the requested export table without allocating the
// other three datasets.
func (p *PreparedExport) Table(name string) ExportTable {
	switch name {
	case "posts":
		return exportPostsTable(p.content, p.Metrics, p.location)
	case "daily":
		return exportDailyTable(p.trends, p.scope)
	case "accounts":
		return exportAccountsTable(p.accounts, p.scope, p.location)
	default:
		if p.GroupBy == ExportGroupPost {
			return exportPostsTable(p.content, p.Metrics, p.location)
		}
		return exportGroupedTable(p.content, p.Metrics, p.GroupBy, p.location)
	}
}

// WriteCSV streams the selected dataset directly to w with a UTF-8 BOM,
// reusing one row slice and formatting typed values without intermediate
// [][]any allocation or full-file buffering.
func (p *PreparedExport) WriteCSV(w io.Writer, datasetName string, formatString func(string) string) error {
	if formatString == nil {
		formatString = func(value string) string { return value }
	}
	bw := bufio.NewWriterSize(w, 32*1024)
	if _, err := bw.Write([]byte{0xEF, 0xBB, 0xBF}); err != nil {
		return err
	}
	cw := csv.NewWriter(bw)

	var err error
	switch datasetName {
	case "posts":
		err = writePostsCSV(cw, p.content, p.Metrics, p.location, formatString)
	case "daily":
		err = writeDailyCSV(cw, p.trends, p.scope, formatString)
	case "accounts":
		err = writeAccountsCSV(cw, p.accounts, p.scope, p.location, formatString)
	default:
		if p.GroupBy == ExportGroupPost {
			err = writePostsCSV(cw, p.content, p.Metrics, p.location, formatString)
		} else {
			err = writeGroupedCSV(cw, p.content, p.Metrics, p.GroupBy, p.location, formatString)
		}
	}
	if err != nil {
		return err
	}
	cw.Flush()
	if err := cw.Error(); err != nil {
		return err
	}
	return bw.Flush()
}

// ExportMetricLabel turns a provider metric key into a column title.
func ExportMetricLabel(key string) string {
	label := strings.ReplaceAll(key, "_", " ")
	if len(label) > 0 && label[0] != ' ' {
		return strings.ToUpper(label[:1]) + label[1:]
	}
	return label
}

func normalizeExportMetrics(values []string) ([]string, error) {
	seen := make(map[string]bool, len(values))
	result := make([]string, 0, len(values))
	for _, value := range values {
		value = strings.ToLower(strings.TrimSpace(value))
		if value == "" || seen[value] {
			continue
		}
		if !exportMetricKeyPattern.MatchString(value) {
			return nil, ErrInvalidExportOptions
		}
		seen[value] = true
		result = append(result, value)
	}
	return result, nil
}

type exportScope struct {
	accounts  map[string]bool
	platforms map[string]bool
}

func (scope exportScope) includes(accountID, platformName string) bool {
	return (len(scope.accounts) == 0 || scope.accounts[accountID]) &&
		(len(scope.platforms) == 0 || scope.platforms[strings.ToLower(platformName)])
}

func filterExportContent(content []ContentOverview, scope exportScope) []ContentOverview {
	if len(scope.accounts) == 0 && len(scope.platforms) == 0 {
		return content
	}
	filtered := content[:0]
	for _, item := range content {
		if scope.includes(item.AccountID, item.Platform) {
			filtered = append(filtered, item)
		}
	}
	clear(content[len(filtered):])
	return filtered
}

func measuredContentMetrics(content []ContentOverview) []string {
	present := map[string]bool{}
	for _, item := range content {
		if item.Visibility != nil {
			present["visibility"] = true
		}
		for key := range item.Metrics {
			if key == "visibility" {
				continue
			}
			present[key] = true
		}
	}
	metrics := make([]string, 0, len(present))
	for _, key := range exportMetricOrder {
		if present[key] {
			metrics = append(metrics, key)
			delete(present, key)
		}
	}
	rest := make([]string, 0, len(present))
	for key := range present {
		rest = append(rest, key)
	}
	sort.Strings(rest)
	return append(metrics, rest...)
}

func exportMetricColumns(metrics []string) []string {
	columns := make([]string, 0, len(metrics))
	for _, key := range metrics {
		columns = append(columns, ExportMetricLabel(key))
	}
	return columns
}

func exportPostsColumns(metrics []string) []string {
	columns := make([]string, 0, 8+len(metrics))
	columns = append(columns, "Published at", "Title", "Platform", "Account", "Format", "URL", "Engagement")
	columns = append(columns, exportMetricColumns(metrics)...)
	columns = append(columns, "Last fetched at (UTC)")
	return columns
}

func writePostsCSV(cw *csv.Writer, content []ContentOverview, metrics []string, location *time.Location, formatString func(string) string) error {
	columns := exportPostsColumns(metrics)
	if err := cw.Write(columns); err != nil {
		return err
	}
	record := make([]string, len(columns))
	for i := range content {
		item := &content[i]
		record[0] = formatString(item.PublishedAt.In(location).Format("2006-01-02 15:04"))
		record[1] = formatString(textutil.FirstNonEmptyRaw(item.Title, item.Excerpt))
		record[2] = formatString(item.Platform)
		record[3] = formatString(item.Username)
		record[4] = formatString(item.ContentProfile)
		record[5] = formatString(item.ExternalURL)
		if engagement, ok := exportEngagementInt(*item); ok {
			record[6] = strconv.FormatInt(engagement, 10)
		} else {
			record[6] = ""
		}
		for mIdx, key := range metrics {
			if value, ok := exportContentMetricInt(*item, key); ok {
				record[7+mIdx] = strconv.FormatInt(value, 10)
			} else {
				record[7+mIdx] = ""
			}
		}
		if item.CollectedAt.IsZero() {
			record[7+len(metrics)] = ""
		} else {
			record[7+len(metrics)] = formatString(item.CollectedAt.UTC().Format(time.RFC3339Nano))
		}
		if err := cw.Write(record); err != nil {
			return err
		}
	}
	return nil
}

func exportPostsTable(content []ContentOverview, metrics []string, location *time.Location) ExportTable {
	table := ExportTable{
		Columns: exportPostsColumns(metrics),
		Rows:    make([][]any, 0, len(content)),
	}
	for i := range content {
		item := content[i]
		row := make([]any, 0, 8+len(metrics))
		row = append(row,
			item.PublishedAt.In(location).Format("2006-01-02 15:04"),
			textutil.FirstNonEmptyRaw(item.Title, item.Excerpt), item.Platform, item.Username, item.ContentProfile, item.ExternalURL,
			exportEngagement(item),
		)
		for _, key := range metrics {
			row = append(row, exportContentMetricValue(item, key))
		}
		row = append(row, exportFetchedAt(item.CollectedAt))
		table.Rows = append(table.Rows, row)
	}
	return table
}

func exportFetchedAt(at time.Time) any {
	if at.IsZero() {
		return nil
	}
	return at.UTC().Format(time.RFC3339Nano)
}

func exportEngagementInt(item ContentOverview) (int64, bool) {
	if item.Platform == "youtube" || item.MetricAvailability != "available" {
		return 0, false
	}
	var total int64
	measured := false
	// An aggregate engagement value takes precedence over its components.
	// Missing or incompatible metadata must not turn that projection into zero.
	for _, metric := range engagementProjectionMetricNames(item.Metrics) {
		if value, ok := compatibleCountMetricValue(item.Metrics, item.MetricMetadata, metric, platform.AnalyticsMetricAggregationLifetimeTotal); ok {
			total += value
			measured = true
		}
	}
	return total, measured
}

func exportEngagement(item ContentOverview) any {
	if total, ok := exportEngagementInt(item); ok {
		return total
	}
	return nil
}

func exportMetricValue(values platform.AnalyticsValues, key string) any {
	if value, ok := values[key]; ok {
		return value
	}
	return nil
}

func exportContentMetricInt(item ContentOverview, key string) (int64, bool) {
	if key == "visibility" {
		if item.Visibility != nil {
			return item.Visibility.Value, true
		}
		return 0, false
	}
	value, ok := item.Metrics[key]
	return value, ok
}

func exportContentMetricValue(item ContentOverview, key string) any {
	if value, ok := exportContentMetricInt(item, key); ok {
		return value
	}
	return nil
}

type exportBucket struct {
	key, label   string
	posts        int
	engagement   int64
	measuredEng  bool
	metrics      map[string]int64
	oldestFetch  time.Time
	unknownFetch bool
}

func (bucket *exportBucket) includeFetchedAt(at time.Time) {
	if at.IsZero() {
		bucket.unknownFetch = true
	} else if at.Before(bucket.oldestFetch) {
		bucket.oldestFetch = at
	}
}

func (bucket *exportBucket) fetchedAtCell() any {
	if bucket.unknownFetch {
		return nil
	}
	return exportFetchedAt(bucket.oldestFetch)
}

func (bucket *exportBucket) includeContent(item ContentOverview, metrics []string) {
	bucket.posts++
	bucket.includeFetchedAt(item.CollectedAt)
	if item.Platform == "youtube" {
		return
	}
	if engagement, ok := exportEngagementInt(item); ok {
		bucket.engagement += engagement
		bucket.measuredEng = true
	}
	for _, metric := range metrics {
		if metric == "visibility" {
			if item.Visibility != nil {
				bucket.metrics[metric] += item.Visibility.Value
			}
			continue
		}
		// Publish-date buckets can sum lifetime counters, not averages or
		// values measured over separate provider reporting periods.
		if value, ok := compatibleCountMetricValue(item.Metrics, item.MetricMetadata, metric, platform.AnalyticsMetricAggregationLifetimeTotal); ok {
			bucket.metrics[metric] += value
		}
	}
}

func exportGroupedColumns(metrics []string, groupBy string) []string {
	var title string
	switch groupBy {
	case ExportGroupDay:
		title = "Day"
	case ExportGroupWeek:
		title = "Week starting"
	case ExportGroupMonth:
		title = "Month"
	case ExportGroupPlatform:
		title = "Platform"
	default:
		title = "Account"
	}
	columns := make([]string, 0, 4+len(metrics))
	columns = append(columns, title, "Posts", "Engagement")
	columns = append(columns, exportMetricColumns(metrics)...)
	columns = append(columns, "Oldest fetch at (UTC)")
	return columns
}

func buildExportGroupedBuckets(content []ContentOverview, metrics []string, groupBy string, location *time.Location) []*exportBucket {
	buckets := map[string]*exportBucket{}
	for i := range content {
		item := content[i]
		key, label := exportGroupKey(item, groupBy, location)
		bucket := buckets[key]
		if bucket == nil {
			bucket = &exportBucket{key: key, label: label, metrics: make(map[string]int64, len(metrics)), oldestFetch: item.CollectedAt}
			buckets[key] = bucket
		}
		bucket.includeContent(item, metrics)
	}
	ordered := make([]*exportBucket, 0, len(buckets))
	for _, bucket := range buckets {
		ordered = append(ordered, bucket)
	}
	switch groupBy {
	case ExportGroupPlatform, ExportGroupAccount:
		sort.SliceStable(ordered, func(i, j int) bool {
			if ordered[i].engagement != ordered[j].engagement {
				return ordered[i].engagement > ordered[j].engagement
			}
			return ordered[i].key < ordered[j].key
		})
	default:
		sort.SliceStable(ordered, func(i, j int) bool { return ordered[i].key < ordered[j].key })
	}
	return ordered
}

func writeGroupedCSV(cw *csv.Writer, content []ContentOverview, metrics []string, groupBy string, location *time.Location, formatString func(string) string) error {
	columns := exportGroupedColumns(metrics, groupBy)
	if err := cw.Write(columns); err != nil {
		return err
	}
	ordered := buildExportGroupedBuckets(content, metrics, groupBy, location)
	record := make([]string, len(columns))
	for _, bucket := range ordered {
		record[0] = formatString(bucket.label)
		record[1] = strconv.Itoa(bucket.posts)
		if bucket.measuredEng {
			record[2] = strconv.FormatInt(bucket.engagement, 10)
		} else {
			record[2] = ""
		}
		for mIdx, metric := range metrics {
			if value, ok := bucket.metrics[metric]; ok {
				record[3+mIdx] = strconv.FormatInt(value, 10)
			} else {
				record[3+mIdx] = ""
			}
		}
		if bucket.unknownFetch || bucket.oldestFetch.IsZero() {
			record[3+len(metrics)] = ""
		} else {
			record[3+len(metrics)] = formatString(bucket.oldestFetch.UTC().Format(time.RFC3339Nano))
		}
		if err := cw.Write(record); err != nil {
			return err
		}
	}
	return nil
}

func exportGroupedTable(content []ContentOverview, metrics []string, groupBy string, location *time.Location) ExportTable {
	ordered := buildExportGroupedBuckets(content, metrics, groupBy, location)
	table := ExportTable{
		Columns: exportGroupedColumns(metrics, groupBy),
		Rows:    make([][]any, 0, len(ordered)),
	}
	for _, bucket := range ordered {
		row := make([]any, 0, 4+len(metrics))
		row = append(row, bucket.label, bucket.posts, nil)
		if bucket.measuredEng {
			row[2] = bucket.engagement
		}
		for _, metric := range metrics {
			if value, ok := bucket.metrics[metric]; ok {
				row = append(row, value)
			} else {
				row = append(row, nil)
			}
		}
		row = append(row, bucket.fetchedAtCell())
		table.Rows = append(table.Rows, row)
	}
	return table
}

func exportGroupKey(item ContentOverview, groupBy string, location *time.Location) (string, string) {
	published := item.PublishedAt.In(location)
	switch groupBy {
	case ExportGroupDay:
		day := published.Format("2006-01-02")
		return day, day
	case ExportGroupWeek:
		offset := (int(published.Weekday()) + 6) % 7 // weeks start on Monday
		monday := time.Date(published.Year(), published.Month(), published.Day()-offset, 0, 0, 0, 0, location)
		day := monday.Format("2006-01-02")
		return day, day
	case ExportGroupMonth:
		month := published.Format("2006-01")
		return month, month
	case ExportGroupPlatform:
		return item.Platform, item.Platform
	default:
		label := textutil.FirstNonEmptyRaw(item.Username, item.AccountID)
		return item.Platform + "/" + item.AccountID, fmt.Sprintf("%s (%s)", label, item.Platform)
	}
}

type exportDailyDay struct {
	followers, engagement, views, visibility             int64
	hasFollowers, hasEngagement, hasViews, hasVisibility bool
}

func buildExportDailyDays(trends TrendSeries, scope exportScope) ([]string, map[string]*exportDailyDay) {
	days := map[string]*exportDailyDay{}
	add := func(points []DailyBreakdownPoint, apply func(*exportDailyDay, int64)) {
		for _, point := range points {
			var value int64
			measured := false
			for _, item := range point.Items {
				if scope.includes(item.AccountID, item.Platform) {
					value += item.Value
					measured = true
				}
			}
			if !measured {
				continue
			}

			entry := days[point.Date]
			if entry == nil {
				entry = &exportDailyDay{}
				days[point.Date] = entry
			}
			apply(entry, value)
		}
	}
	add(trends.Followers, func(d *exportDailyDay, v int64) { d.followers, d.hasFollowers = v, true })
	add(trends.Engagement, func(d *exportDailyDay, v int64) { d.engagement, d.hasEngagement = v, true })
	add(trends.Views, func(d *exportDailyDay, v int64) { d.views, d.hasViews = v, true })
	add(trends.Visibility, func(d *exportDailyDay, v int64) { d.visibility, d.hasVisibility = v, true })

	dates := make([]string, 0, len(days))
	for date := range days {
		dates = append(dates, date)
	}
	sort.Strings(dates)
	return dates, days
}

var exportDailyColumns = []string{"Date", "Follower change", "Engagement", "Views", "Visibility"}

func writeDailyCSV(cw *csv.Writer, trends TrendSeries, scope exportScope, formatString func(string) string) error {
	if err := cw.Write(exportDailyColumns); err != nil {
		return err
	}
	dates, days := buildExportDailyDays(trends, scope)
	record := make([]string, len(exportDailyColumns))
	for _, date := range dates {
		entry := days[date]
		record[0] = formatString(date)
		if entry.hasFollowers {
			record[1] = strconv.FormatInt(entry.followers, 10)
		} else {
			record[1] = ""
		}
		if entry.hasEngagement {
			record[2] = strconv.FormatInt(entry.engagement, 10)
		} else {
			record[2] = ""
		}
		if entry.hasViews {
			record[3] = strconv.FormatInt(entry.views, 10)
		} else {
			record[3] = ""
		}
		if entry.hasVisibility {
			record[4] = strconv.FormatInt(entry.visibility, 10)
		} else {
			record[4] = ""
		}
		if err := cw.Write(record); err != nil {
			return err
		}
	}
	return nil
}

// exportDailyTable merges the daily trend series on calendar day. Trend
// days are the Workspace-local days the dashboard charts use, so they do not
// shift with the export timezone.
func exportDailyTable(trends TrendSeries, scope exportScope) ExportTable {
	dates, days := buildExportDailyDays(trends, scope)
	table := ExportTable{
		Columns: append([]string(nil), exportDailyColumns...),
		Rows:    make([][]any, 0, len(dates)),
	}
	for _, date := range dates {
		entry := days[date]
		row := []any{date, nil, nil, nil, nil}
		if entry.hasFollowers {
			row[1] = entry.followers
		}
		if entry.hasEngagement {
			row[2] = entry.engagement
		}
		if entry.hasViews {
			row[3] = entry.views
		}
		if entry.hasVisibility {
			row[4] = entry.visibility
		}
		table.Rows = append(table.Rows, row)
	}
	return table
}

var exportAccountColumns = []string{"Platform", "Account", "Status", "Followers", "Follower change", "Last synced"}

func writeAccountsCSV(cw *csv.Writer, accounts []AccountOverview, scope exportScope, location *time.Location, formatString func(string) string) error {
	if err := cw.Write(exportAccountColumns); err != nil {
		return err
	}
	record := make([]string, len(exportAccountColumns))
	for i := range accounts {
		account := &accounts[i]
		if !scope.includes(account.ID, account.Platform) {
			continue
		}
		record[0] = formatString(account.Platform)
		record[1] = formatString(account.Username)
		record[2] = formatString(account.Status)
		if followers, ok := account.Metrics[platform.MetricFollowers]; ok {
			record[3] = strconv.FormatInt(followers, 10)
		} else {
			record[3] = ""
		}
		if account.FollowerDelta != nil {
			record[4] = strconv.FormatInt(*account.FollowerDelta, 10)
		} else {
			record[4] = ""
		}
		if !account.LastSyncedAt.IsZero() {
			record[5] = formatString(account.LastSyncedAt.In(location).Format("2006-01-02 15:04"))
		} else {
			record[5] = ""
		}
		if err := cw.Write(record); err != nil {
			return err
		}
	}
	return nil
}

func exportAccountsTable(accounts []AccountOverview, scope exportScope, location *time.Location) ExportTable {
	table := ExportTable{
		Columns: append([]string(nil), exportAccountColumns...),
		Rows:    make([][]any, 0, len(accounts)),
	}
	for _, account := range accounts {
		if !scope.includes(account.ID, account.Platform) {
			continue
		}
		row := []any{account.Platform, account.Username, account.Status, exportMetricValue(account.Metrics, platform.MetricFollowers), nil, ""}
		if account.FollowerDelta != nil {
			row[4] = *account.FollowerDelta
		}
		if !account.LastSyncedAt.IsZero() {
			row[5] = account.LastSyncedAt.In(location).Format("2006-01-02 15:04")
		}
		table.Rows = append(table.Rows, row)
	}
	return table
}
