package analytics

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/weblink"
)

const (
	// usualWindow is how far back an account's other posts count toward its usual result.
	usualWindow = 90 * 24 * time.Hour
	// usualMinimumPosts keeps a usual result from resting on a handful of posts.
	usualMinimumPosts = 5
	// timelineTitleRunes bounds the words each post adds to the overview.
	timelineTitleRunes = 160
)

// PeriodTotal is what every measured post gained inside the range, the same
// amount the daily trend adds up to. Previous is the same total for the
// equally long period before it, and is absent when stored measurements do
// not reach back that far.
type PeriodTotal struct {
	Value    int64  `json:"value"`
	Previous *int64 `json:"previous,omitempty"`
}

type PeriodTotals struct {
	Visibility PeriodTotal `json:"visibility"`
	Engagement PeriodTotal `json:"engagement"`
	// Followers is the net change of every account with two readings to compare.
	Followers *PeriodTotal `json:"followers,omitempty" doc:"Net follower change. Omitted when no account has two readings to compare."`
}

// TimelinePost is what a chart shows of a post. The overview lists every post
// published in the range once, independent of Content's pagination.
type TimelinePost struct {
	PublicationID  string       `json:"publication_id,omitempty" doc:"Omitted for a post published outside OpenPost"`
	ExternalPostID string       `json:"external_post_id,omitempty" doc:"Set only for a post published outside OpenPost"`
	ExternalURL    weblink.Link `json:"external_url,omitempty" doc:"Where to open a post published outside OpenPost"`
	Title          string       `json:"title"`
	PublishedAt    time.Time    `json:"published_at"`
	Platforms      []string     `json:"platforms"`
	MediaID        string       `json:"media_id,omitempty"`
	MediaType      string       `json:"media_type,omitempty" enum:"image,video"`
}

// UsualResult compares a post with the median of the same account's other
// measured posts. It is absent when there are too few posts to compare.
type UsualResult struct {
	Value int64 `json:"value"`
	Posts int   `json:"posts"`
}

// loadPreviousTotals adds up the trends of the period just before the range.
// A total stays nil when that period has no comparable measurements, because
// it is then unknown, not zero.
func (s *Service) loadPreviousTotals(
	ctx context.Context,
	workspaceID string,
	start, end time.Time,
	accountIDs []string,
	location *time.Location,
) (visibility, engagement *int64, err error) {
	previousStart := start.Add(-end.Sub(start))
	covered, err := s.measuredBefore(ctx, workspaceID, previousStart, accountIDs)
	if err != nil || !covered {
		return nil, nil, err
	}
	engagementTrend, _, visibilityTrend, err := s.loadDailyContentTrends(ctx, workspaceID, previousStart, start, accountIDs, location)
	if err != nil {
		return nil, nil, err
	}
	if len(visibilityTrend) > 0 {
		visibility = new(trendTotal(visibilityTrend))
	}
	if len(engagementTrend) > 0 {
		engagement = new(trendTotal(engagementTrend))
	}
	return visibility, engagement, nil
}

// measuredBefore says whether stored measurements reach back to a moment, so a
// period starting there can be compared at all.
func (s *Service) measuredBefore(ctx context.Context, workspaceID string, at time.Time, accountIDs []string) (bool, error) {
	for _, table := range []string{"analytics_rendition_snapshots", "analytics_external_snapshots"} {
		query := s.db.NewSelect().Table(table).ColumnExpr("1").
			Where("workspace_id = ?", workspaceID).
			Where("platform <> 'youtube'").
			Where("captured_at <= ?", at)
		if len(accountIDs) > 0 {
			query = query.Where("social_account_id IN (SELECT id FROM ("+overviewOwners+") o WHERE owner_id = ANY(?accounts::text[]))", &trendQueryArgs{Workspace: workspaceID, Accounts: accountIDs})
		}
		// Newest first makes PostgreSQL walk the time index instead of the table.
		covered, err := s.db.NewSelect().TableExpr("(?) AS measured", query.Order("captured_at DESC").Limit(1)).Exists(ctx)
		if err != nil {
			return false, fmt.Errorf("check previous analytics period: %w", err)
		}
		if covered {
			return true, nil
		}
	}
	return false, nil
}

// loadTimelinePosts describes posts, oldest first.
func (s *Service) loadTimelinePosts(
	ctx context.Context,
	workspaceID string,
	ids, externalIDs []string,
) ([]TimelinePost, error) {
	posts := []TimelinePost{}
	external, err := s.loadExternalTimelinePosts(ctx, workspaceID, externalIDs)
	if err != nil {
		return nil, err
	}
	if len(ids) == 0 {
		return append(posts, external...), nil
	}
	var rows []struct {
		ID          string    `bun:"id"`
		Title       string    `bun:"title"`
		PublishedAt time.Time `bun:"published_at"`
		Platforms   []string  `bun:"platforms,array"`
		MediaID     string    `bun:"media_id"`
		MimeType    string    `bun:"mime_type"`
	}
	err = s.db.NewRaw(`
SELECT p.id, CASE WHEN starts_with(p.source_text, p.title) AND p.source_text <> '' THEN p.source_text
		ELSE COALESCE(NULLIF(p.title, ''), p.source_content, '') END AS title,
	COALESCE(p.actual_run_at, p.updated_at) AS published_at,
	ARRAY(SELECT r.platform FROM renditions AS r
		WHERE r.publication_id = p.id AND r.status = ?published
		GROUP BY r.platform ORDER BY min(r.position), r.platform) AS platforms,
	COALESCE(media.id, '') AS media_id, COALESCE(media.mime_type, '') AS mime_type
FROM unnest(?ids::text[]) AS wanted (id)
JOIN publications AS p ON p.id = wanted.id
LEFT JOIN LATERAL (
	SELECT m.id, m.mime_type
	FROM publication_segments AS segment
	JOIN publication_segment_media AS attached ON attached.segment_id = segment.id
	JOIN media_attachments AS m ON m.id = attached.media_id
	WHERE segment.publication_id = p.id AND (m.mime_type LIKE 'image/%' OR m.mime_type LIKE 'video/%')
	ORDER BY segment.position, attached.display_order, m.id
	LIMIT 1
) AS media ON true
WHERE p.workspace_id = ?workspace
ORDER BY published_at, p.id`, &struct {
		Workspace string   `bun:"workspace"`
		Published string   `bun:"published"`
		IDs       []string `bun:"ids,array"`
	}{workspaceID, string(models.RenditionStatusPublished), ids}).Scan(ctx, &rows)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("list analytics timeline posts: %w", err)
	}
	for _, row := range rows {
		kind, _, _ := strings.Cut(row.MimeType, "/")
		posts = append(posts, TimelinePost{
			PublicationID: row.ID, Title: shortTitle(row.Title), PublishedAt: row.PublishedAt,
			Platforms: row.Platforms, MediaID: row.MediaID, MediaType: kind,
		})
	}
	if len(external) > 0 {
		posts = append(posts, external...)
		slices.SortStableFunc(posts, func(left, right TimelinePost) int { return left.PublishedAt.Compare(right.PublishedAt) })
	}
	return posts, nil
}

func shortTitle(title string) string {
	runes := []rune(strings.TrimSpace(title))
	if len(runes) <= timelineTitleRunes {
		return string(runes)
	}
	return strings.TrimSpace(string(runes[:timelineTitleRunes-1])) + "…"
}

// loadUsualPopulation lists the recent posts that the content's accounts are
// compared with.
func (s *Service) loadUsualPopulation(
	ctx context.Context,
	workspaceID string,
	content []ContentOverview,
	end time.Time,
	accountByID map[string]models.SocialAccount,
	now time.Time,
) ([]ContentOverview, error) {
	accountIDs := []string{}
	for _, item := range content {
		if !slices.Contains(accountIDs, item.AccountID) {
			accountIDs = append(accountIDs, item.AccountID)
		}
	}
	if len(accountIDs) == 0 {
		return nil, nil
	}
	population, err := s.loadContent(ctx, workspaceID, end.Add(-usualWindow), end, accountIDs, accountByID, now)
	if err != nil {
		return nil, err
	}
	projectContentVisibility(population)
	return population, nil
}

// addUsualResults sets what each highlighted post's account usually gets, in
// the metric the highlights are ranked by.
func addUsualResults(highlights, population []ContentOverview, order string) {
	if order != "visibility" && order != "engagement" {
		return
	}
	for i := range highlights {
		highlights[i].Usual = usualResult(highlights[i], population, order)
	}
}

func usualResult(post ContentOverview, population []ContentOverview, order string) *UsualResult {
	values := []int64{}
	for _, other := range population {
		if other.AccountID != post.AccountID || contentIdentity(other) == contentIdentity(post) {
			continue
		}
		if order == "engagement" {
			compatible := compatibleContentValues(other.Metrics, other.MetricMetadata)
			if platform.HasEngagementMetric(compatible) {
				values = append(values, other.Engagement)
			}
			continue
		}
		// Impressions and views are different counts, so only the same one compares.
		if post.Visibility != nil && other.Visibility != nil &&
			other.Visibility.Metric == post.Visibility.Metric && other.Visibility.Basis == post.Visibility.Basis {
			values = append(values, other.Visibility.Value)
		}
	}
	if len(values) < usualMinimumPosts {
		return nil
	}
	slices.Sort(values)
	middle := len(values) / 2
	median := values[middle]
	if len(values)%2 == 0 {
		median = (values[middle-1] + values[middle]) / 2
	}
	return &UsualResult{Value: median, Posts: len(values)}
}
