package analytics

import (
	"bytes"
	"cmp"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/openpost/backend/internal/services/contentfreshness"
	"github.com/openpost/backend/internal/textutil"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/dataretention"
	"github.com/openpost/backend/internal/weblink"
	"github.com/uptrace/bun"
	"golang.org/x/sync/errgroup"
)

type MetricSummary struct {
	Value    int64  `json:"value"`
	Delta    *int64 `json:"delta,omitempty"`
	Measured int    `json:"measured"`
}

type Summary struct {
	Visibility    MetricSummary `json:"visibility"`
	Followers     MetricSummary `json:"followers"`
	FollowerScope string        `json:"follower_scope" enum:"account_wide"`
	Engagement    MetricSummary `json:"engagement"`
	Views         MetricSummary `json:"views"`
	Impressions   MetricSummary `json:"impressions"`
	Reach         MetricSummary `json:"reach"`
	// Published counts published destination outputs (renditions where both
	// the publication and the rendition are published) and tracked posts made
	// outside OpenPost, not publications.
	// One publication delivered to three destinations contributes 3. Use
	// Overview.PublicationTotal for the distinct-post count when reconciling
	// with the Posts "Published" tab, which filters by publication status.
	Published int `json:"published"`
}

type SeriesPoint struct {
	Date  string `json:"date"`
	Value int64  `json:"value"`
}

// DailyBreakdownItem is one account's part of a day. TopPosts names the posts.
type DailyBreakdownItem struct {
	AccountID string `json:"account_id,omitempty"`
	Key       string `json:"key"`
	Label     string `json:"label"`
	Platform  string `json:"platform"`
	Value     int64  `json:"value"`
	Since     string `json:"since,omitempty" doc:"Date of the reading this change starts from, when days without a reading lie between"`
}

type DailyBreakdownPoint struct {
	Date  string               `json:"date"`
	Value int64                `json:"value"`
	Items []DailyBreakdownItem `json:"items"`
}

type TrendSeries struct {
	Visibility []DailyBreakdownPoint `json:"visibility"`
	Followers  []DailyBreakdownPoint `json:"followers"`
	Engagement []DailyBreakdownPoint `json:"engagement"`
	Views      []DailyBreakdownPoint `json:"views"`
}

type AccountOverview struct {
	ID                   string                                      `json:"id"`
	Platform             string                                      `json:"platform"`
	Username             string                                      `json:"username"`
	AvatarURL            string                                      `json:"avatar_url,omitempty"`
	Status               string                                      `json:"status"`
	ErrorCode            string                                      `json:"error_code,omitempty"`
	ErrorMessage         string                                      `json:"error_message,omitempty"`
	AccountSupported     bool                                        `json:"account_supported"`
	ContentSupported     bool                                        `json:"content_supported"`
	MissingAccountScopes []string                                    `json:"missing_account_scopes"`
	MissingContentScopes []string                                    `json:"missing_content_scopes"`
	Metrics              platform.AnalyticsValues                    `json:"metrics"`
	MetricMetadata       map[string]platform.AnalyticsMetricMetadata `json:"metric_metadata"`
	FollowerDelta        *int64                                      `json:"follower_delta,omitempty"`
	FollowerSeries       []SeriesPoint                               `json:"follower_series"`
	LastSyncedAt         time.Time                                   `json:"last_synced_at,omitempty"`
	NextSyncAt           time.Time                                   `json:"next_sync_at,omitempty"`
	Stale                bool                                        `json:"stale"`

	// followerBaseline is the reading just before the range. Without one, the
	// range's first reading has no known change.
	followerBaseline *SeriesPoint
}

type ContentReference struct {
	Type           string `json:"type" enum:"openpost,external"`
	PublicationID  string `json:"publication_id,omitempty"`
	RenditionID    string `json:"rendition_id,omitempty"`
	ExternalPostID string `json:"external_post_id,omitempty" doc:"A post published outside OpenPost. Set instead of the publication and rendition."`
}

type ContentMeasurement struct {
	Value        int64                            `json:"value"`
	Availability string                           `json:"availability" enum:"available"`
	CollectedAt  time.Time                        `json:"collected_at"`
	Metadata     platform.AnalyticsMetricMetadata `json:"metadata"`
}

type ContentOverview struct {
	Freshness          *contentfreshness.ContentFreshness          `json:"freshness,omitempty"`
	Visibility         *ContentVisibility                          `json:"visibility,omitempty"`
	Usual              *UsualResult                                `json:"usual,omitempty" doc:"Median result of the same account's other recent posts. Set on highlights and on one post's results."`
	Reference          ContentReference                            `json:"reference"`
	PublicationID      string                                      `json:"publication_id,omitempty"`
	RenditionID        string                                      `json:"rendition_id,omitempty"`
	Title              string                                      `json:"title"`
	Excerpt            string                                      `json:"excerpt"`
	ContentProfile     string                                      `json:"content_profile"`
	Platform           string                                      `json:"platform"`
	AccountID          string                                      `json:"account_id"`
	Username           string                                      `json:"username"`
	ExternalURL        weblink.Link                                `json:"external_url,omitempty"`
	PublishedAt        time.Time                                   `json:"published_at"`
	Status             string                                      `json:"status"`
	MetricAvailability string                                      `json:"metric_availability" enum:"available,pending,unavailable"`
	CollectedAt        time.Time                                   `json:"collected_at,omitempty"`
	ErrorCode          string                                      `json:"error_code,omitempty"`
	ErrorMessage       string                                      `json:"error_message,omitempty"`
	Metrics            platform.AnalyticsValues                    `json:"metrics"`
	MetricMetadata     map[string]platform.AnalyticsMetricMetadata `json:"metric_metadata"`
	Measurements       map[string]ContentMeasurement               `json:"measurements"`
	Engagement         int64                                       `json:"engagement"`
	LastSyncedAt       time.Time                                   `json:"last_synced_at,omitempty"`
	NextSyncAt         time.Time                                   `json:"next_sync_at,omitempty"`
	Stale              bool                                        `json:"stale"`

	RemoteUnavailableAt time.Time `json:"remote_unavailable_at,omitempty,omitzero" doc:"When the provider reported this post unavailable. Omitted without active evidence."`
}

type PublicationOverview struct {
	Visibility         MetricSummary            `json:"visibility"`
	PublicationID      string                   `json:"publication_id"`
	Title              string                   `json:"title"`
	Excerpt            string                   `json:"excerpt"`
	PublishedAt        time.Time                `json:"published_at"`
	Metrics            platform.AnalyticsValues `json:"metrics"`
	Measured           map[string]int           `json:"measured"`
	Engagement         int64                    `json:"engagement"`
	EngagementMeasured int                      `json:"engagement_measured"`
	LastSyncedAt       time.Time                `json:"last_synced_at,omitempty"`
	Renditions         []ContentOverview        `json:"renditions"`
}

type Overview struct {
	VisibilityBreakdown []VisibilityBreakdown `json:"visibility_breakdown"`
	Performance         []AccountPerformance  `json:"performance"`
	Highlights          []ContentOverview     `json:"highlights"`
	Takeaways           []Takeaway            `json:"takeaways"`
	GeneratedAt         time.Time             `json:"generated_at"`
	LastSyncedAt        time.Time             `json:"last_synced_at,omitempty"`
	RangeDays           int                   `json:"range_days"`
	RangeStart          time.Time             `json:"range_start,omitempty"`
	RangeEnd            time.Time             `json:"range_end,omitempty"`
	Summary             Summary               `json:"summary"`
	Accounts            []AccountOverview     `json:"accounts"`
	FollowerSeries      []SeriesPoint         `json:"follower_series"`
	Trends              TrendSeries           `json:"trends"`
	PeriodTotals        PeriodTotals          `json:"period_totals"`
	Posts               []TimelinePost        `json:"posts"`
	PostingTimes        PostingTimes          `json:"posting_times"`
	Publications        []PublicationOverview `json:"publications"`
	Content             []ContentOverview     `json:"content"`
	// ContentMetricKeys covers the complete filtered population, independent of pagination.
	ContentMetricKeys  []string  `json:"content_metric_keys,omitempty"`
	Insights           []Insight `json:"insights"`
	AccountGrowthScope string    `json:"account_growth_scope" enum:"account_wide"`
	// PublicationTotal is the distinct-post count behind Content: the number
	// of publications with at least one published rendition in range. It is
	// the field to compare against the Posts "Published" tab (after aligning
	// date range and account scope); Summary.Published counts destinations.
	PublicationTotal      int    `json:"publication_total"`
	PublicationNextCursor string `json:"publication_next_cursor,omitempty"`
	ContentNextCursor     string `json:"content_next_cursor,omitempty"`
	// ContentTotal is the number of published destination outputs and tracked
	// external posts in range.
	// It always equals Summary.Published for the same request.
	ContentTotal int `json:"content_total"`
	// AccountDailyReport holds verbatim per-day provider measurements for a
	// single selected account (for example one YouTube channel). It is omitted
	// whenever multiple accounts are in scope and never aggregates across days.
	AccountDailyReport *AccountDailyReport `json:"account_daily_report,omitempty"`
}

type OverviewOptions struct {
	From       string
	To         string
	AccountID  string
	AccountIDs []string
	Sort       string
	Cursor     string
	Limit      int
	// Unpaged returns every matching content row in one pass, with no cursor.
	// Exports use it so a large workspace is not recomputed once per page.
	Unpaged bool
}

var ErrInvalidOverviewCursor = errors.New("invalid analytics overview cursor")

func accountsForAggregation(selectedAccounts []AccountOverview) []AccountOverview {
	comparableAccounts := make([]AccountOverview, 0, len(selectedAccounts))
	for _, account := range selectedAccounts {
		if account.Platform != "youtube" {
			comparableAccounts = append(comparableAccounts, account)
		}
	}
	return comparableAccounts
}

func contentForAggregation(allContent []ContentOverview) []ContentOverview {
	comparableContent := make([]ContentOverview, 0, len(allContent))
	for _, item := range allContent {
		if item.Platform != "youtube" {
			comparableContent = append(comparableContent, item)
		}
	}
	return comparableContent
}

// overviewMoment is now, or the moment the first page was read at.
func (s *Service) overviewMoment(workspaceID string, options OverviewOptions, days int) (time.Time, error) {
	if options.Cursor == "" {
		return s.now(), nil
	}
	cursor, err := s.decodeSignedOverviewCursor(workspaceID, options, days)
	if err != nil {
		return time.Time{}, err
	}
	return cursor.RangeEnd.UTC(), nil
}

func (s *Service) OverviewWithOptions(ctx context.Context, workspaceID string, days int, options OverviewOptions) (Overview, error) {
	options = normalizeOverviewOptions(options)
	if err := s.admitOverviewRead(ctx, workspaceID, days, options); err != nil {
		return Overview{}, err
	}
	now, err := s.overviewMoment(workspaceID, options, days)
	if err != nil {
		return Overview{}, err
	}
	location, err := s.workspaceLocation(ctx, workspaceID)
	if err != nil {
		return Overview{}, err
	}
	start, end, err := s.overviewRange(ctx, workspaceID, days, options.From, options.To, now, location)
	if err != nil {
		return Overview{}, err
	}
	result := Overview{
		GeneratedAt: now,
		RangeDays:   days,
		RangeStart:  start, RangeEnd: end,
		AccountGrowthScope: "account_wide",
		Summary:            Summary{FollowerScope: "account_wide"},
		Accounts:           []AccountOverview{},
		FollowerSeries:     []SeriesPoint{},
		Publications:       []PublicationOverview{},
		Content:            []ContentOverview{},
		Insights:           []Insight{},
	}

	activeAccounts, accountByID, err := s.loadOverviewAccounts(ctx, workspaceID)
	if err != nil {
		return Overview{}, err
	}
	// The cursor remains bound to the exact filters the caller supplied.
	pageOptions := options
	options.AccountIDs, err = s.overviewFilterOwners(ctx, workspaceID, options.AccountIDs)
	if err != nil {
		return Overview{}, err
	}
	// These reads do not depend on each other, so the page waits for the
	// slowest one instead of all of them in turn.
	var (
		stateByID                                                      map[string]models.AnalyticsSyncState
		followers                                                      followerPeriods
		previousVisibility, previousEngagement                         *int64
		allContent, comparableContent, insightContent, usualPopulation []ContentOverview
		engagement, views, visibility                                  []dayGains
	)
	reads, readCtx := errgroup.WithContext(ctx)
	reads.Go(func() (err error) {
		stateByID, result.LastSyncedAt, err = s.loadOverviewStates(readCtx, workspaceID)
		return err
	})
	reads.Go(func() (err error) {
		followers, err = s.loadFollowerPeriods(readCtx, workspaceID, start, end, location)
		return err
	})
	reads.Go(func() (err error) {
		engagement, views, visibility, err = s.loadDailyContentTrends(readCtx, workspaceID, start, end, options.AccountIDs, location)
		return err
	})
	reads.Go(func() (err error) {
		previousVisibility, previousEngagement, err = s.loadPreviousTotals(readCtx, workspaceID, start, end, options.AccountIDs, location)
		return err
	})
	reads.Go(func() (err error) {
		if allContent, err = s.loadContent(readCtx, workspaceID, start, end, options.AccountIDs, accountByID, now); err != nil {
			return err
		}
		projectContentVisibility(allContent)
		orderContentOverviews(allContent, options.Sort)
		comparableContent = contentForAggregation(allContent)
		publicationIDs, externalIDs := uniquePublicationIDs(allContent), externalPostIDs(allContent)
		reads.Go(func() (err error) {
			result.Posts, err = s.loadTimelinePosts(readCtx, workspaceID, publicationIDs, externalIDs)
			return err
		})
		reads.Go(func() (err error) {
			insightContent, err = s.loadStoredInsightContent(readCtx, workspaceID, comparableContent)
			return err
		})
		usualPopulation, err = s.loadUsualPopulation(readCtx, workspaceID, comparableContent, end, accountByID, now)
		return err
	})
	if err := reads.Wait(); err != nil {
		return Overview{}, err
	}

	result.Accounts = s.buildAccountOverviews(ctx, activeAccounts, stateByID, followers.current, followerBaselines(followers.earlier, start, location))
	selectedAccounts := filterOverviewAccounts(result.Accounts, options.AccountIDs)
	// YouTube API Services policies III.E.2 and III.E.4(h) restrict aggregation
	// and derived metrics. Preserve provider values on their source rows only.
	comparableAccounts := accountsForAggregation(selectedAccounts)
	result.FollowerSeries = combinedFollowerSeries(comparableAccounts)
	result.Trends = TrendSeries{
		Visibility: accountTrend(visibility), Engagement: accountTrend(engagement), Views: accountTrend(views),
		Followers: dailyFollowerTrend(comparableAccounts),
	}
	result.PeriodTotals = PeriodTotals{
		Visibility: PeriodTotal{Value: trendTotal(visibility), Previous: previousVisibility},
		Engagement: PeriodTotal{Value: trendTotal(engagement), Previous: previousEngagement},
		Followers:  followerPeriodTotal(comparableAccounts, followers.earlier, followers.previousStart, location),
	}
	result.Insights = buildOverviewInsights(insightContent, comparableAccounts, start, end)
	result.VisibilityBreakdown = buildVisibilityBreakdown(comparableContent)
	result.Performance = buildAccountPerformance(allContent, selectedAccounts)
	result.AccountDailyReport, err = s.loadAccountDailyReport(
		ctx, workspaceID, selectedAccounts, result.Performance, result.Trends, days, options, start, end, location,
	)
	if err != nil {
		return Overview{}, err
	}
	result.RangeStart = clampAllTimeRangeStart(result.RangeStart, days, options, result.AccountDailyReport, location)
	// Account recovery notices use sync status, including YouTube connection failures.
	result.Takeaways = buildTakeaways(insightContent, selectedAccounts)
	result.Highlights = buildHighlights(comparableContent, options.Sort)
	addUsualResults(result.Highlights, usualPopulation, options.Sort)
	result.PostingTimes = buildPostingTimes(comparableContent, usualPopulation, options.Sort, location)
	result.ContentMetricKeys = measuredContentMetrics(allContent)
	result.ContentTotal = len(allContent)
	result.PublicationTotal = len(uniquePublicationIDs(allContent))
	result.Summary = summarizeWholeAccountContent(comparableContent)
	result.Summary.Published = result.ContentTotal
	result.Summary.Followers = selectedFollowerSummary(comparableAccounts)
	result.Summary.FollowerScope = "account_wide"

	page := overviewPage{workspaceID: workspaceID, days: days, options: pageOptions, now: now, all: allContent, comparable: comparableContent}
	if err := s.addContentPage(ctx, page, &result); err != nil {
		return Overview{}, err
	}
	return result, nil
}

func clampAllTimeRangeStart(rangeStart time.Time, days int, options OverviewOptions, report *AccountDailyReport, location *time.Location) time.Time {
	if days != 0 || options.From != "" || report == nil || len(report.Days) == 0 {
		return rangeStart
	}
	firstDay, err := time.ParseInLocation(time.DateOnly, report.Days[0].Date, location)
	if err == nil && firstDay.Before(rangeStart) {
		return firstDay.UTC()
	}
	return rangeStart
}

// overviewPage is what one page of an overview's posts is cut from.
type overviewPage struct {
	workspaceID     string
	days            int
	options         OverviewOptions
	now             time.Time
	all, comparable []ContentOverview
}

func (s *Service) addContentPage(ctx context.Context, page overviewPage, result *Overview) error {
	if page.options.Unpaged {
		result.Content = page.all
		result.Publications = buildPublicationOverviews(page.all)
		return nil
	}
	populationRevision := overviewPopulationRevision(page.all)
	offset, err := s.decodeOverviewOffset(page.workspaceID, page.options, page.days, len(page.all), populationRevision)
	if err != nil {
		return err
	}
	endIndex := min(offset+page.options.Limit, len(page.all))
	result.Content = page.all[offset:endIndex]
	if err := s.addFreshness(ctx, page.workspaceID, result, page.now); err != nil {
		return err
	}
	result.Publications = buildPublicationOverviews(result.Content)
	applyPublicationVisibility(result.Publications, page.comparable)
	nextCursor := s.encodeOverviewNextCursor(page.workspaceID, offset, len(result.Content), len(page.all), page.options, page.days, populationRevision, page.now)
	result.ContentNextCursor = nextCursor
	result.PublicationNextCursor = nextCursor
	return nil
}

func (s *Service) addFreshness(ctx context.Context, workspaceID string, result *Overview, now time.Time) error {
	ids := make([]string, 0, len(result.Highlights)+len(result.Content))
	for _, items := range [][]ContentOverview{result.Highlights, result.Content} {
		for _, item := range items {
			if item.RenditionID != "" {
				ids = append(ids, item.RenditionID)
			}
		}
	}
	stored, err := contentfreshness.Stored(ctx, s.db, workspaceID, ids, now)
	if err != nil {
		return err
	}
	for _, items := range [][]ContentOverview{result.Highlights, result.Content} {
		for i := range items {
			items[i].Freshness = stored[items[i].RenditionID]
		}
	}
	return nil
}

func normalizeOverviewOptions(options OverviewOptions) OverviewOptions {
	options.AccountIDs = normalizedOverviewAccountIDs(options.AccountID, options.AccountIDs)
	options.AccountID = ""
	if len(options.AccountIDs) == 1 {
		options.AccountID = options.AccountIDs[0]
	}
	options.Sort = strings.ToLower(strings.TrimSpace(options.Sort))
	switch options.Sort {
	case "views", "visibility", "newest":
	default:
		options.Sort = "engagement"
	}
	if options.Limit <= 0 {
		options.Limit = 50
	} else if options.Limit > 100 {
		options.Limit = 100
	}
	options.Cursor = strings.TrimSpace(options.Cursor)
	return options
}

func (s *Service) loadOverviewAccounts(
	ctx context.Context,
	workspaceID string,
) ([]models.SocialAccount, map[string]models.SocialAccount, error) {
	var accounts []models.SocialAccount
	if err := s.db.NewSelect().
		Model(&accounts).
		Where("workspace_id = ?", workspaceID).
		Order("platform ASC", "account_username ASC").
		Scan(ctx); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, nil, fmt.Errorf("list analytics overview accounts: %w", err)
	}
	accountByID := make(map[string]models.SocialAccount, len(accounts))
	activeAccounts := make([]models.SocialAccount, 0, len(accounts))
	for _, account := range accounts {
		accountByID[account.ID] = account
		if account.IsActive {
			activeAccounts = append(activeAccounts, account)
		}
	}
	return activeAccounts, accountByID, nil
}

func (s *Service) loadOverviewStates(
	ctx context.Context,
	workspaceID string,
) (map[string]models.AnalyticsSyncState, time.Time, error) {
	var states []models.AnalyticsSyncState
	if err := s.db.NewSelect().
		Model(&states).
		Where("workspace_id = ?", workspaceID).
		Where("subject_type = ?", subjectAccount).
		Scan(ctx); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, time.Time{}, fmt.Errorf("list analytics overview states: %w", err)
	}
	stateByID := make(map[string]models.AnalyticsSyncState, len(states))
	var lastSyncedAt time.Time
	for _, state := range states {
		stateByID[state.ID] = state
		if state.LastSuccessAt.After(lastSyncedAt) {
			lastSyncedAt = state.LastSuccessAt
		}
	}
	var latest models.AnalyticsSyncState
	if err := s.db.NewSelect().
		Model(&latest).
		Where("workspace_id = ?", workspaceID).
		Where("last_success_at IS NOT NULL").
		OrderExpr("last_success_at DESC").
		Limit(1).
		Scan(ctx); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, time.Time{}, fmt.Errorf("load analytics overview last sync: %w", err)
	}
	if latest.LastSuccessAt.After(lastSyncedAt) {
		lastSyncedAt = latest.LastSuccessAt
	}
	external, err := s.externalTime(ctx, workspaceID, "analytics_external_posts", "max(last_success_at)")
	if err != nil {
		return nil, time.Time{}, err
	}
	if external.After(lastSyncedAt) {
		lastSyncedAt = external
	}
	return stateByID, lastSyncedAt, nil
}

// followerHistoryQuery keeps the last compatible follower count per account
// and Workspace-local day. A follower count is compatible when the stored
// value is an integer and its metadata says count/current_snapshot; rows
// without metadata ({}) use the legacy meaning of "followers", which is the
// same (see platform.LegacyAnalyticsMetricMetadata).
const followerHistoryQuery = `
SELECT DISTINCT ON (o.owner_id, d.local_day)
	o.owner_id AS social_account_id, to_char(d.local_day, 'YYYY-MM-DD') AS day, (s.metrics_json->>'followers')::bigint AS followers
FROM analytics_account_snapshots AS s
JOIN (` + overviewOwners + `) o ON o.id = s.social_account_id
CROSS JOIN LATERAL (SELECT (s.captured_at AT TIME ZONE ?tz)::date AS local_day) AS d
WHERE s.workspace_id = ?workspace AND s.captured_at >= ?start AND s.captured_at < ?end
	AND jsonb_typeof(s.metrics_json->'followers') = 'number'
	AND s.metrics_json->>'followers' ~ '^-{0,1}[0-9]{1,18}$'
	AND (s.metric_metadata_json = '{}'::jsonb OR (
		s.metric_metadata_json->'followers'->>'unit' = 'count'
		AND s.metric_metadata_json->'followers'->>'aggregation' = 'current_snapshot'))
ORDER BY o.owner_id, d.local_day, s.captured_at DESC, s.id DESC`

// loadFollowerHistory returns each account's daily follower series in
// ascending local-day order.
func (s *Service) loadFollowerHistory(
	ctx context.Context,
	workspaceID string,
	start, end time.Time,
	location *time.Location,
) (map[string][]SeriesPoint, error) {
	var rows []struct {
		SocialAccountID string `bun:"social_account_id"`
		Day             string `bun:"day"`
		Followers       int64  `bun:"followers"`
	}
	if err := s.db.NewRaw(followerHistoryQuery, newTrendQueryArgs(workspaceID, start, end, nil, location)).Scan(ctx, &rows); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("list account analytics history: %w", err)
	}
	history := make(map[string][]SeriesPoint)
	for _, row := range rows {
		history[row.SocialAccountID] = append(history[row.SocialAccountID], SeriesPoint{Date: row.Day, Value: row.Followers})
	}
	return history, nil
}

func (s *Service) buildAccountOverviews(ctx context.Context,
	accounts []models.SocialAccount,
	stateByID map[string]models.AnalyticsSyncState,
	history map[string][]SeriesPoint,
	baselines map[string]*SeriesPoint,
) []AccountOverview {
	listing := *s
	listing.Adapters = s.Adapters.ForListing(ctx, s.db, slices.Values(accounts))
	overviews := make([]AccountOverview, 0, len(accounts))
	for _, account := range accounts {
		overview := listing.buildAccountOverview(ctx, account, stateByID[stateID(subjectAccount, account.ID)])
		if account.Platform == "youtube" {
			overview.FollowerSeries = append(overview.FollowerSeries, history[account.ID]...)
		} else {
			overview.FollowerSeries = append(overview.FollowerSeries, history[account.ID]...)
			overview.followerBaseline = baselines[account.ID]
			overview.FollowerDelta = followerDelta(overview)
		}
		overviews = append(overviews, overview)
	}
	return overviews
}

func (s *Service) buildAccountOverview(ctx context.Context, account models.SocialAccount, state models.AnalyticsSyncState) AccountOverview {
	overview := AccountOverview{
		ID:                   account.ID,
		Platform:             account.Platform,
		Username:             account.AccountUsername,
		AvatarURL:            account.AccountAvatarURL,
		Status:               string(platform.AnalyticsStatusPending),
		Metrics:              platform.AnalyticsValues{},
		MetricMetadata:       map[string]platform.AnalyticsMetricMetadata{},
		FollowerSeries:       []SeriesPoint{},
		MissingAccountScopes: []string{},
		MissingContentScopes: []string{},
	}
	var support platform.AnalyticsSupport
	adapter := s.analyticsAdapter(ctx, account)
	if adapter == nil {
		overview.Status = string(platform.AnalyticsStatusUnsupported)
		overview.ErrorMessage = "Analytics are not available for this provider."
	} else {
		support = analyticsSupportForAccount(adapter, account)
		applyAnalyticsSupport(&overview, account, support)
	}
	if state.ID != "" {
		overview.Status = state.Status
		overview.ErrorCode = state.ErrorCode
		overview.ErrorMessage = state.ErrorMessage
		overview.LastSyncedAt = state.LastSuccessAt
		overview.NextSyncAt = state.NextSyncAt
		overview.Stale = analyticsStateStale(state, s.now())
		overview.Metrics, overview.MetricMetadata = decodeAnalyticsMetrics(
			state.MetricsJSON,
			state.MetricMetadataJSON,
			platform.AnalyticsMetricSubjectAccount,
			state.Platform,
		)
	}
	// A successful account sync does not establish access to every content metric.
	if len(overview.MissingContentScopes) == 0 && len(support.ContentOptionalScopes) > 0 {
		overview.MissingContentScopes = platform.MissingAnalyticsScopes(account.GrantedScopes, support.ContentOptionalScopes)
		if len(overview.MissingContentScopes) > 0 && overview.ErrorMessage == "" {
			overview.ErrorMessage = support.ContentScopeNotice
		}
	}
	return overview
}

func applyAnalyticsSupport(overview *AccountOverview, account models.SocialAccount, support platform.AnalyticsSupport) {
	overview.AccountSupported = support.Account
	overview.ContentSupported = support.Content
	overview.MissingAccountScopes = platform.MissingAnalyticsScopes(account.GrantedScopes, support.AccountRequiredScopes)
	overview.MissingContentScopes = platform.MissingAnalyticsScopes(account.GrantedScopes, support.ContentRequiredScopes)
	if !support.Account {
		overview.Status = string(platform.AnalyticsStatusUnsupported)
		overview.ErrorMessage = support.AccountUnavailable
		return
	}
	if len(overview.MissingAccountScopes) > 0 {
		overview.Status = string(platform.AnalyticsStatusPermissionRequired)
		overview.ErrorMessage = missingScopeMessage(overview.MissingAccountScopes)
	}
}

func addFollowerSummary(summary *MetricSummary, overview AccountOverview) {
	if followers, ok := compatibleCountMetricValue(
		overview.Metrics,
		overview.MetricMetadata,
		platform.MetricFollowers,
		platform.AnalyticsMetricAggregationCurrentSnapshot,
	); ok {
		summary.Value += followers
		summary.Measured++
	}
	if overview.FollowerDelta == nil {
		return
	}
	if summary.Delta == nil {
		summary.Delta = new(int64)
	}
	*summary.Delta += *overview.FollowerDelta
}

func buildContentOverviews(
	renditions []models.Rendition,
	publicationByID map[string]models.Publication,
	accountByID map[string]models.SocialAccount,
	stateByID map[string]models.AnalyticsSyncState,
	now time.Time,
) []ContentOverview {
	content := make([]ContentOverview, 0, len(renditions))
	for _, rendition := range renditions {
		publication, publicationExists := publicationByID[rendition.PublicationID]
		account, accountExists := accountByID[rendition.SocialAccountID]
		if !publicationExists || !accountExists {
			continue
		}
		state := stateByID[stateID(subjectRendition, rendition.ID)]
		item := buildContentOverview(
			rendition,
			publication,
			account,
			state,
			now,
		)
		if item.Platform != "youtube" {
			item.Engagement = projectedContentEngagement(item.Metrics, item.MetricMetadata)
		}
		content = append(content, item)
	}
	return content
}

func buildContentOverview(
	rendition models.Rendition,
	publication models.Publication,
	account models.SocialAccount,
	state models.AnalyticsSyncState,
	now time.Time,
) ContentOverview {
	publishedAt := publication.ActualRunAt
	if publishedAt.IsZero() {
		publishedAt = publication.UpdatedAt
	}
	externalURL := rendition.ExternalURL
	if !rendition.RemoteUnavailableAt.IsZero() || !platform.IsSafeContentURL(externalURL) {
		externalURL = ""
	}
	item := ContentOverview{
		Reference: ContentReference{
			Type: string(platform.AccountContentOriginOpenPost), PublicationID: publication.ID, RenditionID: rendition.ID,
		},
		PublicationID:      publication.ID,
		RenditionID:        rendition.ID,
		Title:              publication.Title,
		Excerpt:            textutil.FirstNonEmpty(publication.SourceText, publication.SourceContent),
		ContentProfile:     rendition.Profile,
		Platform:           rendition.Platform,
		AccountID:          account.ID,
		Username:           account.AccountUsername,
		ExternalURL:        externalURL,
		PublishedAt:        publishedAt,
		Status:             string(platform.AnalyticsStatusPending),
		MetricAvailability: "pending",
		Metrics:            platform.AnalyticsValues{},
		MetricMetadata:     map[string]platform.AnalyticsMetricMetadata{},
		Measurements:       map[string]ContentMeasurement{},

		RemoteUnavailableAt: rendition.RemoteUnavailableAt,
	}
	if state.ID != "" {
		item.Status = state.Status
		item.ErrorCode = state.ErrorCode
		item.ErrorMessage = state.ErrorMessage
		item.LastSyncedAt = state.LastSuccessAt
		item.CollectedAt = state.LastSuccessAt
		item.NextSyncAt = state.NextSyncAt
		item.Stale = analyticsStateStale(state, now)
		item.Metrics, item.MetricMetadata = decodeAnalyticsMetrics(
			state.MetricsJSON,
			state.MetricMetadataJSON,
			platform.AnalyticsMetricSubjectContent,
			state.Platform,
		)
		item.Measurements = contentMeasurements(item.Metrics, item.MetricMetadata, item.CollectedAt)
		item.MetricAvailability = metricAvailability(item.Status, len(item.Measurements))
	}
	return item
}

func analyticsStateStale(state models.AnalyticsSyncState, now time.Time) bool {
	return !state.LastSuccessAt.IsZero() && !state.NextSyncAt.IsZero() && now.After(state.NextSyncAt)
}

// buildPublicationOverviews groups outputs by post. External posts have no
// publication, so they appear in Content only.
func buildPublicationOverviews(content []ContentOverview) []PublicationOverview {
	byID := make(map[string]*PublicationOverview)
	order := make([]string, 0)
	for _, item := range content {
		if item.PublicationID == "" {
			continue
		}
		publication := byID[item.PublicationID]
		if publication == nil {
			publication = &PublicationOverview{
				PublicationID: item.PublicationID,
				Title:         item.Title,
				Excerpt:       item.Excerpt,
				PublishedAt:   item.PublishedAt,
				Metrics:       platform.AnalyticsValues{},
				Measured:      map[string]int{},
				Renditions:    []ContentOverview{},
			}
			byID[item.PublicationID] = publication
			order = append(order, item.PublicationID)
		}
		publication.Renditions = append(publication.Renditions, item)
		if item.LastSyncedAt.After(publication.LastSyncedAt) {
			publication.LastSyncedAt = item.LastSyncedAt
		}
		if item.Platform == "youtube" {
			continue
		}
		addVisibility(&publication.Visibility, projectedVisibility(item))
		compatible := compatibleContentValues(item.Metrics, item.MetricMetadata)
		publication.Engagement += platform.EngagementTotal(compatible)
		if platform.HasEngagementMetric(compatible) {
			publication.EngagementMeasured++
		}
		for metric, value := range compatible {
			publication.Metrics[metric] += value
			publication.Measured[metric]++
		}
	}
	publications := make([]PublicationOverview, 0, len(order))
	for _, id := range order {
		publication := byID[id]
		sort.SliceStable(publication.Renditions, func(i, j int) bool {
			if publication.Renditions[i].Platform != publication.Renditions[j].Platform {
				return publication.Renditions[i].Platform < publication.Renditions[j].Platform
			}
			return publication.Renditions[i].Username < publication.Renditions[j].Username
		})
		publications = append(publications, *publication)
	}
	sort.SliceStable(publications, func(i, j int) bool {
		if publications[i].Engagement != publications[j].Engagement {
			return publications[i].Engagement > publications[j].Engagement
		}
		if publications[i].Metrics[platform.MetricViews] != publications[j].Metrics[platform.MetricViews] {
			return publications[i].Metrics[platform.MetricViews] > publications[j].Metrics[platform.MetricViews]
		}
		if !publications[i].PublishedAt.Equal(publications[j].PublishedAt) {
			return publications[i].PublishedAt.After(publications[j].PublishedAt)
		}
		return publications[i].PublicationID < publications[j].PublicationID
	})
	return publications
}

type overviewCursor struct {
	WorkspaceID string    `json:"workspace_id"`
	Offset      int       `json:"offset"`
	AccountID   string    `json:"account_id"`
	AccountIDs  []string  `json:"account_ids,omitempty"`
	Sort        string    `json:"sort"`
	Days        int       `json:"days"`
	From        string    `json:"from,omitempty"`
	To          string    `json:"to,omitempty"`
	Revision    string    `json:"revision"`
	RangeEnd    time.Time `json:"range_end,omitempty"`
}

func overviewPopulationRevision(content []ContentOverview) string {
	h := sha256.New()
	if content == nil {
		_, _ = h.Write([]byte("null"))
		return hex.EncodeToString(h.Sum(nil))
	}
	_, _ = h.Write([]byte{'['})
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	for i := range content {
		if i > 0 {
			_, _ = h.Write([]byte{','})
		}
		buf.Reset()
		if err := enc.Encode(&content[i]); err == nil {
			b := buf.Bytes()
			if len(b) > 0 && b[len(b)-1] == '\n' {
				b = b[:len(b)-1]
			}
			_, _ = h.Write(b)
		}
	}
	_, _ = h.Write([]byte{']'})
	return hex.EncodeToString(h.Sum(nil))
}

func combinedFollowerSeries(accounts []AccountOverview) []SeriesPoint {
	dateSet := map[string]struct{}{}
	for _, account := range accounts {
		for _, point := range account.FollowerSeries {
			dateSet[point.Date] = struct{}{}
		}
	}
	dates := make([]string, 0, len(dateSet))
	for date := range dateSet {
		dates = append(dates, date)
	}
	sort.Strings(dates)

	latest := make([]int64, len(accounts))
	known := make([]bool, len(accounts))
	indexes := make([]int, len(accounts))
	series := make([]SeriesPoint, 0, len(dates))
	for _, date := range dates {
		var total int64
		measured := 0
		for accountIndex, account := range accounts {
			for indexes[accountIndex] < len(account.FollowerSeries) &&
				account.FollowerSeries[indexes[accountIndex]].Date <= date {
				latest[accountIndex] = account.FollowerSeries[indexes[accountIndex]].Value
				known[accountIndex] = true
				indexes[accountIndex]++
			}
			if known[accountIndex] {
				total += latest[accountIndex]
				measured++
			}
		}
		if measured > 0 {
			series = append(series, SeriesPoint{Date: date, Value: total})
		}
	}
	return series
}

func decodeAnalyticsValues(raw string) platform.AnalyticsValues {
	values := platform.AnalyticsValues{}
	if json.Unmarshal([]byte(raw), &values) != nil {
		return platform.AnalyticsValues{}
	}
	return values
}

func addMeasuredSummary(summary *MetricSummary, values platform.AnalyticsValues, metric string) {
	value, ok := values[metric]
	if !ok {
		return
	}
	summary.Value += value
	summary.Measured++
}

// loadManagedContent returns one entry per published destination output in
// range: it joins renditions to publications and requires both the
// publication and the rendition to be published. A publication with three
// successfully published destinations yields three entries; a failed
// rendition yields none. Callers needing the post-level count use
// the number of unique publications in the result (exposed as PublicationTotal).
func (s *Service) loadManagedContent(
	ctx context.Context,
	workspaceID string,
	start, end time.Time,
	accountIDs []string,
	accountByID map[string]models.SocialAccount,
	now time.Time,
) ([]ContentOverview, error) {
	var renditions []models.Rendition
	query := s.db.NewSelect().Model(&renditions).
		Column("rendition.id", "rendition.publication_id", "rendition.platform", "rendition.profile", "rendition.external_url", "rendition.remote_unavailable_at").
		ColumnExpr("o.owner_id AS social_account_id").
		Join("JOIN ("+overviewOwners+") o ON o.id = rendition.social_account_id", &trendQueryArgs{Workspace: workspaceID}).
		Join("JOIN publications AS publication ON publication.id = rendition.publication_id").
		Where("publication.workspace_id = ?", workspaceID).
		Where("publication.status = ?", models.PublicationStatusPublished).
		Where("rendition.status = ?", models.RenditionStatusPublished).
		Where("COALESCE(publication.actual_run_at, publication.updated_at) >= ?", start).
		Where("COALESCE(publication.actual_run_at, publication.updated_at) < ?", end)
	if len(accountIDs) > 0 {
		query = query.Where("o.owner_id IN (?)", bun.List(accountIDs))
	}
	if err := query.Scan(ctx); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("load managed whole-account content: %w", err)
	}
	publicationIDs := make([]string, 0, len(renditions))
	for _, rendition := range renditions {
		publicationIDs = append(publicationIDs, rendition.PublicationID)
	}
	slices.Sort(publicationIDs)
	publicationIDs = slices.Compact(publicationIDs)
	publicationByID, err := s.loadOverviewPublicationsByID(ctx, publicationIDs)
	if err != nil {
		return nil, err
	}
	states, err := s.loadOverviewRenditionStates(ctx, workspaceID, renditions)
	if err != nil {
		return nil, err
	}
	return buildContentOverviews(renditions, publicationByID, accountByID, states, now), nil
}

// Published inventory includes every output, even when its metrics cannot be combined.
func summarizeWholeAccountContent(content []ContentOverview) Summary {
	var summary Summary
	for _, item := range content {
		addVisibility(&summary.Visibility, projectedVisibility(item))
		compatible := compatibleContentValues(item.Metrics, item.MetricMetadata)
		summary.Engagement.Value += platform.EngagementTotal(compatible)
		if platform.HasEngagementMetric(compatible) {
			summary.Engagement.Measured++
		}
		addMeasuredSummary(&summary.Views, compatible, platform.MetricViews)
		addMeasuredSummary(&summary.Impressions, compatible, platform.MetricImpressions)
		addMeasuredSummary(&summary.Reach, compatible, platform.MetricReach)
	}
	return summary
}

func uniquePublicationIDs(content []ContentOverview) []string {
	ids := make(map[string]struct{})
	for _, item := range content {
		if item.PublicationID != "" {
			ids[item.PublicationID] = struct{}{}
		}
	}
	return slices.Collect(maps.Keys(ids))
}

func externalPostIDs(content []ContentOverview) []string {
	ids := []string{}
	for _, item := range content {
		if item.Reference.ExternalPostID != "" {
			ids = append(ids, item.Reference.ExternalPostID)
		}
	}
	return ids
}

func orderContentOverviews(content []ContentOverview, order string) {
	sort.SliceStable(content, func(i, j int) bool {
		left, right := content[i], content[j]
		leftKnown, rightKnown := contentMetricKnown(left, order), contentMetricKnown(right, order)
		if leftKnown != rightKnown {
			return leftKnown
		}
		// Unranked rows, including YouTube videos, stay in publication order.
		switch {
		case !leftKnown || order == "newest":
		case order == "visibility":
			if left.Visibility != nil && right.Visibility != nil && left.Visibility.Value != right.Visibility.Value {
				return left.Visibility.Value > right.Visibility.Value
			}
		case order == "views":
			leftViews, _ := compatibleCountMetricValue(left.Metrics, left.MetricMetadata, platform.MetricViews, platform.AnalyticsMetricAggregationLifetimeTotal)
			rightViews, _ := compatibleCountMetricValue(right.Metrics, right.MetricMetadata, platform.MetricViews, platform.AnalyticsMetricAggregationLifetimeTotal)
			if leftViews != rightViews {
				return leftViews > rightViews
			}
		default:
			if left.Engagement != right.Engagement {
				return left.Engagement > right.Engagement
			}
		}
		if !left.PublishedAt.Equal(right.PublishedAt) {
			return left.PublishedAt.After(right.PublishedAt)
		}
		return contentIdentity(left) < contentIdentity(right)
	})
}

func contentIdentity(item ContentOverview) string {
	if item.Reference.ExternalPostID != "" {
		return contentTypeExternal + ":" + item.Reference.ExternalPostID
	}
	return "openpost:" + cmp.Or(item.Reference.RenditionID, item.RenditionID)
}

func contentMeasurements(
	values platform.AnalyticsValues,
	metadata map[string]platform.AnalyticsMetricMetadata,
	collectedAt time.Time,
) map[string]ContentMeasurement {
	measurements := make(map[string]ContentMeasurement, len(values))
	for metric, value := range values {
		meta, ok := metadata[metric]
		if !ok {
			continue
		}
		measurements[metric] = ContentMeasurement{
			Value: value, Availability: "available", CollectedAt: collectedAt, Metadata: meta,
		}
	}
	return measurements
}

func metricAvailability(status string, measured int) string {
	if measured > 0 {
		return "available"
	}
	if status == "" || status == string(platform.AnalyticsStatusPending) {
		return "pending"
	}
	return "unavailable"
}

func normalizedOverviewAccountIDs(accountID string, accountIDs []string) []string {
	seen := map[string]bool{}
	ids := make([]string, 0, len(accountIDs)+1)
	for _, id := range append([]string{accountID}, accountIDs...) {
		if id = strings.TrimSpace(id); id != "" && !seen[id] {
			seen[id] = true
			ids = append(ids, id)
		}
	}
	sort.Strings(ids)
	return ids
}

func filterOverviewAccounts(accounts []AccountOverview, ids []string) []AccountOverview {
	if len(ids) == 0 {
		return accounts
	}
	selected := map[string]bool{}
	for _, id := range ids {
		selected[id] = true
	}
	result := make([]AccountOverview, 0, len(ids))
	for _, account := range accounts {
		if selected[account.ID] {
			result = append(result, account)
		}
	}
	return result
}

func selectedFollowerSummary(accounts []AccountOverview) MetricSummary {
	result := MetricSummary{}
	for _, account := range accounts {
		addFollowerSummary(&result, account)
	}
	return result
}

// admitOverviewRead validates the requested read and removes expired provider
// copies before they can enter a report or export projection.
func (s *Service) admitOverviewRead(ctx context.Context, workspaceID string, days int, options OverviewOptions) error {
	if err := ValidateRange(days, options.From, options.To); err != nil {
		return err
	}
	if options.Unpaged && options.Cursor != "" {
		return ErrInvalidOverviewCursor
	}
	return dataretention.PurgeYouTube(ctx, s.db, s.now(), workspaceID, "")
}
