package analytics

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/weblink"
	"github.com/uptrace/bun"
)

// contentTypeExternal marks a post published outside OpenPost. It has no
// publication or rendition, so nothing that needs one may be offered for it.
const contentTypeExternal = "external"

// A reconnect can change account IDs. Only match across connections where
// provider post IDs are network-wide. Keep channel and instance IDs local.
const deliveryScope = `sender.workspace_id = e.workspace_id AND sender.platform = e.platform
		AND (sender.id = e.social_account_id
      OR e.platform IN ('facebook','threads','instagram','linkedin','x','pinterest','youtube','tiktok','bluesky')
      OR (e.platform IN ('mastodon','pixelfed','peertube','lemmy','piefed') AND sender.instance_url <> ''
          AND EXISTS (SELECT 1 FROM social_accounts reader WHERE reader.id=e.social_account_id
              AND reader.workspace_id=sender.workspace_id AND reader.platform=sender.platform
              AND reader.instance_url=sender.instance_url AND reader.account_id=sender.account_id)))
		AND own.status = 'published'`

// Match both the root and individual thread posts. Use the same rule for
// incoming pages and stored rows, including deliveries recorded after discovery.
const notDeliveredByOpenPost = `NOT EXISTS (
		SELECT 1 FROM renditions own JOIN social_accounts sender ON sender.id = own.social_account_id
		WHERE ` + deliveryScope + ` AND own.external_id = e.provider_post_id
	) AND NOT EXISTS (
		SELECT 1 FROM renditions own JOIN social_accounts sender ON sender.id = own.social_account_id
		JOIN rendition_segments part ON part.rendition_id = own.id
		WHERE ` + deliveryScope + ` AND part.external_id = e.provider_post_id
	) AND (e.platform <> 'telegram' OR NOT EXISTS (
		SELECT 1 FROM telegram_publish_receipts tr JOIN renditions own ON own.id = tr.rendition_id
		WHERE tr.message_id = e.provider_post_id AND tr.status = 'accepted' AND own.social_account_id = e.social_account_id
	))`

// postRef names one post: a publication, or a post made outside OpenPost.
type postRef struct{ publicationID, externalPostID string }

func (r postRef) key() string {
	if r.externalPostID != "" {
		return contentTypeExternal + ":" + r.externalPostID
	}
	return r.publicationID
}

func contentPost(item ContentOverview) postRef {
	return postRef{publicationID: item.PublicationID, externalPostID: item.Reference.ExternalPostID}
}

type externalPostRow struct {
	IsStory            bool         `bun:"is_story"`
	ID                 string       `bun:"id"`
	SocialAccountID    string       `bun:"social_account_id"`
	Platform           string       `bun:"platform"`
	Title              string       `bun:"title"`
	Excerpt            string       `bun:"excerpt"`
	ExternalURL        weblink.Link `bun:"external_url"`
	Status             string       `bun:"status"`
	ErrorCode          string       `bun:"error_code"`
	PublishedAt        time.Time    `bun:"published_at"`
	LastSuccessAt      time.Time    `bun:"last_success_at"`
	NextSyncAt         time.Time    `bun:"next_sync_at"`
	MetricsJSON        string       `bun:"metrics_json"`
	MetricMetadataJSON string       `bun:"metric_metadata_json"`
}

// loadContent returns everything published in range: what OpenPost delivered
// and the tracked posts made elsewhere.
func (s *Service) loadContent(
	ctx context.Context,
	workspaceID string,
	start, end time.Time,
	accountIDs []string,
	accountByID map[string]models.SocialAccount,
	now time.Time,
) ([]ContentOverview, error) {
	managed, err := s.loadManagedContent(ctx, workspaceID, start, end, accountIDs, accountByID, now)
	if err != nil {
		return nil, err
	}
	external, err := s.loadExternalContent(ctx, workspaceID, start, end, accountIDs, accountByID, now)
	if err != nil {
		return nil, err
	}
	return append(managed, external...), nil
}

func (s *Service) loadExternalContent(
	ctx context.Context,
	workspaceID string,
	start, end time.Time,
	accountIDs []string,
	accountByID map[string]models.SocialAccount,
	now time.Time,
) ([]ContentOverview, error) {
	var rows []externalPostRow
	query := s.db.NewSelect().TableExpr("analytics_external_posts AS e").
		Column("e.id", "e.is_story", "e.platform", "e.title", "e.excerpt", "e.external_url", "e.status", "e.error_code", "e.published_at", "e.last_success_at", "e.next_sync_at").
		ColumnExpr("e.metrics_json::text AS metrics_json, e.metric_metadata_json::text AS metric_metadata_json, COALESCE(o.owner_id, e.social_account_id) AS social_account_id").
		Join("LEFT JOIN ("+reconnectedPosts+") o ON o.id = e.id", &trendQueryArgs{Workspace: workspaceID}).
		Where("(o.post_id IS NULL OR o.post_id = e.id)").
		Where("e.workspace_id = ?", workspaceID).
		Where("e.published_at >= ? AND e.published_at < ?", start, end).
		Where(notDeliveredByOpenPost)
	if len(accountIDs) > 0 {
		query = query.Where("COALESCE(o.owner_id, e.social_account_id) IN (?)", bun.List(accountIDs))
	}
	if err := query.Scan(ctx, &rows); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("load external analytics posts: %w", err)
	}
	content := make([]ContentOverview, 0, len(rows))
	for _, row := range rows {
		if account, exists := accountByID[row.SocialAccountID]; exists {
			content = append(content, buildExternalContent(row, account, now))
		}
	}
	return content, nil
}

func buildExternalContent(row externalPostRow, account models.SocialAccount, now time.Time) ContentOverview {
	item := ContentOverview{
		Reference: ContentReference{Type: contentTypeExternal, ExternalPostID: row.ID},
		Title:     row.Title, Excerpt: row.Excerpt, Platform: row.Platform,
		AccountID: account.ID, Username: account.AccountUsername,
		PublishedAt: row.PublishedAt, Status: row.Status, ErrorCode: row.ErrorCode,
		CollectedAt: row.LastSuccessAt, LastSyncedAt: row.LastSuccessAt, NextSyncAt: row.NextSyncAt,
		Stale: analyticsStateStale(models.AnalyticsSyncState{LastSuccessAt: row.LastSuccessAt, NextSyncAt: row.NextSyncAt}, now),
	}
	if row.IsStory {
		item.ContentProfile = models.ContentProfileStory
		// Expired Stories keep their final observation. No future attempt
		// can fill a missing result or refresh an earlier measurement.
		if !row.PublishedAt.Add(24 * time.Hour).After(now) {
			item.NextSyncAt, item.Stale = time.Time{}, false
			if row.LastSuccessAt.IsZero() && item.Status == string(platform.AnalyticsStatusPending) {
				item.Status = string(platform.AnalyticsStatusNotFound)
			}
		}
	}
	if row.Platform == "telegram" {
		item.NextSyncAt, item.Stale = time.Time{}, false
	}
	if platform.IsSafeContentURL(row.ExternalURL) {
		item.ExternalURL = row.ExternalURL
	}
	item.Metrics, item.MetricMetadata = decodeAnalyticsMetrics(
		row.MetricsJSON, row.MetricMetadataJSON, platform.AnalyticsMetricSubjectContent, row.Platform,
	)
	item.Measurements = contentMeasurements(item.Metrics, item.MetricMetadata, item.CollectedAt)
	item.MetricAvailability = metricAvailability(item.Status, len(item.Measurements))
	if item.Platform != "youtube" {
		item.Engagement = projectedContentEngagement(item.Metrics, item.MetricMetadata)
	}
	return item
}

// loadExternalTimelinePosts describes posts made outside OpenPost, oldest first.
func (s *Service) loadExternalTimelinePosts(ctx context.Context, workspaceID string, ids []string) ([]TimelinePost, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	var rows []externalPostRow
	err := s.db.NewSelect().TableExpr("analytics_external_posts AS e").
		Column("e.id", "e.platform", "e.title", "e.excerpt", "e.external_url", "e.published_at").
		Where("e.workspace_id = ? AND e.id IN (?)", workspaceID, bun.List(ids)).
		Order("e.published_at", "e.id").Scan(ctx, &rows)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("list external analytics timeline posts: %w", err)
	}
	posts := make([]TimelinePost, 0, len(rows))
	for _, row := range rows {
		title := row.Title
		if title == "" {
			title = row.Excerpt
		}
		post := TimelinePost{ExternalPostID: row.ID, Title: shortTitle(title), PublishedAt: row.PublishedAt, Platforms: []string{row.Platform}}
		if platform.IsSafeContentURL(row.ExternalURL) {
			post.ExternalURL = row.ExternalURL
		}
		posts = append(posts, post)
	}
	return posts, nil
}

// externalTrendQuery mirrors renditionTrendQuery for posts made outside
// OpenPost. Tracking can begin long after a post went out, so its first reading
// holds everything it ever got. Only a reading from the day the post was
// published says what that day brought; any other first reading is a baseline.
const externalTrendQuery = `
WITH tracked AS (` + reconnectedPosts + `), daily AS (
	SELECT DISTINCT ON (COALESCE(t.post_id, s.external_post_id) COLLATE "C", d.local_day) COALESCE(t.post_id, s.external_post_id) AS external_post_id, s.metrics_json, s.metric_metadata_json,
		s.captured_at, d.local_day
	FROM analytics_external_snapshots AS s
	LEFT JOIN tracked t ON t.id = s.external_post_id
	CROSS JOIN LATERAL (SELECT (s.captured_at AT TIME ZONE ?tz)::date AS local_day) AS d
	WHERE s.workspace_id = ?workspace AND s.platform <> 'youtube' AND s.captured_at >= ?start AND s.captured_at < ?end
		AND (cardinality(?accounts::text[]) = 0 OR COALESCE(t.owner_id, s.social_account_id) = ANY(?accounts::text[]))
	ORDER BY COALESCE(t.post_id, s.external_post_id) COLLATE "C", d.local_day, s.captured_at DESC, s.id COLLATE "C" DESC
), measured AS (
	-- Prefer the last reading before the range. If tracking began later,
	-- keep the opening reading when the first day has more than one.
	SELECT r.external_post_id, b.metrics_json, b.metric_metadata_json, b.captured_at, NULL::date AS local_day
	FROM (SELECT external_post_id, min(captured_at) AS first_close FROM daily GROUP BY external_post_id) AS r
	JOIN analytics_external_posts AS e ON e.id = r.external_post_id
	LEFT JOIN tracked t ON t.id = r.external_post_id
	CROSS JOIN LATERAL (
		(SELECT p.metrics_json, p.metric_metadata_json, p.captured_at FROM analytics_external_snapshots AS p
		 WHERE p.external_post_id = ANY(COALESCE(t.member_ids, ARRAY[r.external_post_id])) AND p.workspace_id = ?workspace AND p.captured_at < ?start
		 ORDER BY p.captured_at DESC, p.id COLLATE "C" DESC LIMIT 1)
		UNION ALL
		(SELECT p.metrics_json, p.metric_metadata_json, p.captured_at FROM analytics_external_snapshots AS p
		 WHERE p.external_post_id = ANY(COALESCE(t.member_ids, ARRAY[r.external_post_id])) AND p.workspace_id = ?workspace
			AND p.captured_at >= ?start AND p.captured_at < r.first_close
			AND (e.published_at < ?start OR (e.published_at AT TIME ZONE ?tz)::date <> (r.first_close AT TIME ZONE ?tz)::date)
		 ORDER BY p.captured_at, p.id COLLATE "C" LIMIT 1)
		ORDER BY captured_at LIMIT 1
	) AS b
	UNION ALL
	SELECT external_post_id, metrics_json, metric_metadata_json, captured_at, local_day FROM daily
)
SELECT e.id AS external_post_id, COALESCE(t.owner_id, e.social_account_id) AS social_account_id, e.platform, e.published_at,
	m.metrics_json::text AS metrics_json, m.metric_metadata_json::text AS metric_metadata_json,
	(m.local_day IS NULL OR (
		m.local_day <> (e.published_at AT TIME ZONE ?tz)::date
		AND m.captured_at = min(m.captured_at) OVER (PARTITION BY m.external_post_id)
	)) AS baseline,
	COALESCE(to_char(m.local_day, 'YYYY-MM-DD'), '') AS day,
	COALESCE(a.account_username, '') AS account_username
FROM measured AS m
JOIN analytics_external_posts AS e ON e.id = m.external_post_id AND e.workspace_id = ?workspace
LEFT JOIN tracked t ON t.id = e.id
LEFT JOIN social_accounts AS a ON a.id = COALESCE(t.owner_id, e.social_account_id)
WHERE ` + notDeliveredByOpenPost + `
ORDER BY e.id COLLATE "C", m.captured_at`

// loadLatestExternalSnapshots returns the newest stored reading per post.
func (s *Service) loadLatestExternalSnapshots(ctx context.Context, workspaceID string, ids []string) (map[string]models.AnalyticsRenditionSnapshot, error) {
	latest := make(map[string]models.AnalyticsRenditionSnapshot, len(ids))
	if len(ids) == 0 {
		return latest, nil
	}
	var rows []struct {
		ExternalPostID     string    `bun:"external_post_id"`
		Platform           string    `bun:"platform"`
		MetricsJSON        string    `bun:"metrics_json"`
		MetricMetadataJSON string    `bun:"metric_metadata_json"`
		CapturedAt         time.Time `bun:"captured_at"`
	}
	err := s.db.NewRaw(`
SELECT snapshot.external_post_id, snapshot.platform, snapshot.captured_at,
	snapshot.metrics_json::text AS metrics_json, snapshot.metric_metadata_json::text AS metric_metadata_json
FROM unnest(?ids::text[]) AS wanted (id)
CROSS JOIN LATERAL (
	SELECT * FROM analytics_external_snapshots AS s
	WHERE s.external_post_id = wanted.id AND s.workspace_id = ?workspace
	ORDER BY s.captured_at DESC, s.id DESC
	LIMIT 1
) AS snapshot`, &struct {
		Workspace string   `bun:"workspace"`
		IDs       []string `bun:"ids,array"`
	}{workspaceID, ids}).Scan(ctx, &rows)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("load latest external analytics snapshots: %w", err)
	}
	for _, row := range rows {
		latest[row.ExternalPostID] = models.AnalyticsRenditionSnapshot{
			Platform: row.Platform, MetricsJSON: row.MetricsJSON, MetricMetadataJSON: row.MetricMetadataJSON, CapturedAt: row.CapturedAt,
		}
	}
	return latest, nil
}

// externalTime reads one moment over a workspace's external rows. It is zero
// when there are none.
func (s *Service) externalTime(ctx context.Context, workspaceID, table, expression string) (time.Time, error) {
	var at bun.NullTime
	if err := s.db.NewSelect().Table(table).ColumnExpr(expression).Where("workspace_id = ?", workspaceID).Scan(ctx, &at); err != nil {
		return time.Time{}, fmt.Errorf("read external analytics times: %w", err)
	}
	return at.Time, nil
}
