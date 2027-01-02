package zernio

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/weblink"
)

type externalPost struct {
	ID                 string          `json:"id"`
	AccountID          string          `json:"accountId"`
	ProfileID          string          `json:"profileId"`
	Platform           string          `json:"platform"`
	PlatformPostID     string          `json:"platformPostId"`
	PlatformPostURL    string          `json:"platformPostUrl"`
	Content            string          `json:"content"`
	ContentNotRetained bool            `json:"contentNotRetained"`
	PublishedAt        json.RawMessage `json:"publishedAt"`
	UpcomingStartAt    string          `json:"upcomingStartAt"`
	MediaType          string          `json:"mediaType"`
	MediaProductType   string          `json:"mediaProductType"`
	MediaItems         []externalMedia `json:"mediaItems"`
}

type externalMedia struct {
	Type        string `json:"type"`
	URL         string `json:"url"`
	AltText     string `json:"altText"`
	MediaStatus string `json:"mediaStatus"`
}

// externalPosts reads one page of what the background sync stored for this
// account, newest first.
func (f *Features) externalPosts(ctx context.Context, limit int, cursor string, from time.Time, filters url.Values) ([]externalPost, pagination, error) {
	q := url.Values{
		"accountId": {f.account},
		"profileId": {f.state.ProfileID},
		"platform":  {f.network},
		"limit":     {strconv.Itoa(limit)},
	}
	maps.Copy(q, filters)
	if cursor != "" {
		q.Set("cursor", cursor)
	}
	if from.Unix() > 0 {
		q.Set("fromDate", from.UTC().Format(time.DateOnly))
	}
	var page struct {
		Data       []externalPost `json:"data"`
		Pagination struct {
			HasMore    *bool
			NextCursor string
		} `json:"pagination"`
	}
	if err := f.get(ctx, "/external-posts?"+q.Encode(), &page); err != nil {
		return nil, pagination{}, externalAnalyticsReadError(err)
	}
	if page.Data == nil || len(page.Data) > limit || page.Pagination.HasMore == nil {
		return nil, pagination{}, errors.Join(errResponse, platform.NewNativePostError(platform.NativePostFailed, "invalid_provider_response", 0))
	}
	paging := pagination{HasMore: *page.Pagination.HasMore, NextCursor: page.Pagination.NextCursor}
	if !paging.valid(cursor) {
		return nil, pagination{}, errors.Join(errResponse, platform.NewNativePostError(platform.NativePostFailed, "invalid_provider_cursor", 0))
	}
	return page.Data, paging, nil
}

// ExternalAnalyticsSupport reports whether this Zernio-managed connection
// supports opt-in automatic external post discovery via GET /v2/external-posts
// paired with per-post metrics on GET /v2/metrics/posts.
//
// Features intentionally does not implement platform.NativePostReader so the
// read-only imported-posts library remains separate from analytics discovery.
func (f *Features) ExternalAnalyticsSupport() platform.NativePostSupport {
	if !f.hasAnalyticsIdentity() {
		return platform.NativePostSupport{
			UnavailableReason: "External post analytics require a verified Zernio account identity.",
		}
	}
	switch f.network {
	case "twitter":
		return platform.NativePostSupport{
			UnavailableReason: "X external post discovery is disabled by the provider read-cost policy.",
		}
	case "linkedin":
		if !f.isLinkedInOrganization() {
			return platform.NativePostSupport{
				UnavailableReason: "LinkedIn member profiles do not support automatic external post discovery in Zernio.",
			}
		}
	case "facebook", "threads", "instagram", "bluesky", "tiktok", "youtube", "pinterest":
	case "googlebusiness":
		return platform.NativePostSupport{
			UnavailableReason: "Google Business Profile does not provide per-post analytics in Zernio.",
		}
	default:
		return platform.NativePostSupport{
			UnavailableReason: "External post analytics discovery is not supported for this Zernio platform.",
		}
	}
	if f.state.Analytics != read {
		return platform.NativePostSupport{
			UnavailableReason: "Analytics access is not enabled for this Zernio connection.",
		}
	}
	return platform.NativePostSupport{
		Supported:   true,
		MinPageSize: 1,
		MaxPageSize: platform.NativePostMaxPageSize,
	}
}

func (f *Features) isLinkedInOrganization() bool {
	id, urn := strings.CutPrefix(f.user, "urn:li:organization:")
	return linkedInOrganizationID.MatchString(id) && (urn || id == f.state.LinkedInOrganizationID)
}

func (f *Features) needsPostOwnership() bool {
	return f.network == "pinterest" || f.network == "facebook"
}

// NativePostReadCost reserves one additional batched ownership lookup where
// another account's posts can appear in the connected account's listing.
func (f *Features) NativePostReadCost(platform.NativePostRequest) int {
	if f.needsPostOwnership() {
		return 2
	}
	return 1
}

func externalAnalyticsPageSize(requested int, support platform.NativePostSupport) int {
	maxSize := support.MaxPageSize
	if maxSize <= 0 {
		maxSize = platform.NativePostMaxPageSize
	}
	minSize := max(1, support.MinPageSize)
	if requested <= 0 {
		return maxSize
	}
	return min(max(minSize, requested), maxSize)
}

func (f *Features) validateExternalAnalyticsRequest(input platform.NativePostRequest) (platform.NativePostSupport, error) {
	support := f.ExternalAnalyticsSupport()
	if !support.Supported {
		if f.state.Analytics != read {
			return platform.NativePostSupport{}, errors.Join(ErrForbidden, platform.NewNativePostError(platform.NativePostPermissionRequired, "zernio_access", 0))
		}
		return platform.NativePostSupport{}, errors.Join(ErrForbidden, platform.NewNativePostError(platform.NativePostUnsupported, "zernio_external_unsupported", 0))
	}
	if strings.TrimSpace(input.AccountID) == "" || input.AccountID != f.user {
		return platform.NativePostSupport{}, errors.Join(ErrForbidden, platform.NewNativePostError(platform.NativePostPermissionRequired, "account_mismatch", 0))
	}
	if len(input.Cursor) > 4096 || (input.Cursor != "" && strings.TrimSpace(input.Cursor) == "") {
		return platform.NativePostSupport{}, errors.Join(errRequest, platform.NewNativePostError(platform.NativePostFailed, "invalid_cursor", 0))
	}
	return support, nil
}

// ListExternalAnalyticsPosts lists one page of posts published outside Zernio
// for this verified connected account using GET /v2/external-posts.
//
// Returned ProviderPostID values are normalized platformPostId identifiers
// accepted directly by FetchContentAnalyticsMeasurements via ExternalIDs[0]
// without any Zernio delivery reference.
func (f *Features) ListExternalAnalyticsPosts(ctx context.Context, input platform.NativePostRequest) (platform.NativePostPage, error) {
	support, err := f.validateExternalAnalyticsRequest(input)
	if err != nil {
		return platform.NativePostPage{}, err
	}

	limit := externalAnalyticsPageSize(input.PageSize, support)
	rows, paging, err := f.externalPosts(ctx, limit, input.Cursor, input.PublishedAfter, url.Values{"includeZernioPosts": {"true"}})
	if err != nil {
		return platform.NativePostPage{}, err
	}

	items, err := f.projectExternalAnalyticsPosts(ctx, rows, input.PublishedAfter)
	if err != nil {
		return platform.NativePostPage{}, err
	}
	result := platform.NativePostPage{
		Items:    items,
		Coverage: platform.NativePostComplete,
	}
	if paging.HasMore {
		result.NextCursor = paging.NextCursor
		result.Coverage = platform.NativePostPartial
	}
	return result, nil
}

func (f *Features) projectExternalAnalyticsPosts(ctx context.Context, rows []externalPost, after time.Time) ([]platform.NativePostItem, error) {
	localNet := localNetwork(f.network)
	items := make([]platform.NativePostItem, 0, len(rows))
	var recordIDs []string
	seen := make(map[string]struct{}, len(rows))
	for _, row := range rows {
		item, keep, err := f.projectExternalAnalyticsPost(localNet, row, after)
		if err != nil {
			return nil, err
		}
		if !keep {
			continue
		}
		if _, dup := seen[item.ProviderPostID]; dup {
			continue
		}
		seen[item.ProviderPostID] = struct{}{}
		items = append(items, item)
		if f.needsPostOwnership() {
			recordIDs = append(recordIDs, row.ID)
		}
	}
	if len(recordIDs) != 0 {
		return f.ownedExternalPosts(ctx, items, recordIDs)
	}
	return items, nil
}

// GET /external-posts does not carry isOwner. Look up the exact synced records
// together (one page is at most 50, below the by-ID limit of 100). A saved Pin
// or another Page's collaboration must not become authored inventory.
func (f *Features) ownedExternalPosts(ctx context.Context, items []platform.NativePostItem, ids []string) ([]platform.NativePostItem, error) {
	pending := make(map[string]string, len(ids))
	for i, id := range ids {
		if pending[id] != "" {
			return nil, externalAnalyticsReadError(errResponse)
		}
		pending[id] = items[i].ProviderPostID
	}
	known, err := f.externalPostMetrics(ctx, pending)
	if err != nil {
		return nil, err
	}
	result := items[:0]
	for _, item := range items {
		if row, found := known[item.ProviderPostID]; found && f.ownsExternalPost(row) {
			result = append(result, item)
		}
	}
	return result, nil
}

// externalPostMetrics looks up synced records, given as record ID to post ID.
// The answer is by post ID and leaves out records that have no metrics yet.
func (f *Features) externalPostMetrics(ctx context.Context, records map[string]string) (map[string]measurement, error) {
	pending := maps.Clone(records)
	for id := range pending {
		if !identifier.MatchString(id) {
			return nil, externalAnalyticsReadError(errResponse)
		}
	}
	q := url.Values{"postId": {strings.Join(slices.Sorted(maps.Keys(records)), ",")}, "metrics": {"engagement"}}
	var page metricsPage
	if err := f.get(ctx, "/metrics/posts?"+q.Encode(), &page); err != nil {
		return nil, externalAnalyticsReadError(err)
	}
	known := make(map[string]measurement, len(records))
	for _, row := range page.Data {
		post, ok := pending[row.ExternalPostID]
		if !ok || post != row.PlatformPostID || !f.matches(row.AccountID, row.Platform) || row.ProfileID != f.state.ProfileID {
			return nil, externalAnalyticsReadError(errResponse)
		}
		delete(pending, row.ExternalPostID)
		known[post] = row
	}
	for _, id := range page.Meta.MissingIDs {
		delete(pending, id)
	}
	if page.Data == nil || len(pending) > 0 {
		return nil, externalAnalyticsReadError(errResponse)
	}
	return known, nil
}

// Managed Facebook connections can store the login and selected Page
// together. Only the Page ID can identify the author of a compound post ID.
var facebookPageIdentity = regexp.MustCompile(`^(?:[0-9]+:page:)?([0-9]+)$`)

func (f *Features) ownsExternalPost(row measurement) bool {
	if row.IsOwner != nil && !*row.IsOwner {
		return false
	}
	// Facebook's compound post ID also identifies the author. A contradictory
	// Page ID overrides an ownership flag, just as on the direct connection.
	if f.network == "facebook" {
		if page, _, scoped := strings.Cut(row.PlatformPostID, "_"); scoped {
			identity := facebookPageIdentity.FindStringSubmatch(f.user)
			return identity != nil && page == identity[1]
		}
	}
	return row.IsOwner != nil
}

func (f *Features) projectExternalAnalyticsPost(localNet string, row externalPost, after time.Time) (platform.NativePostItem, bool, error) {
	if !f.matches(row.AccountID, row.Platform) || row.ProfileID != f.state.ProfileID {
		return platform.NativePostItem{}, false, errors.Join(errResponse, platform.NewNativePostError(platform.NativePostFailed, "account_mismatch", 0))
	}
	postID := strings.TrimSpace(row.PlatformPostID)
	if !socialIdentifier.MatchString(postID) {
		return platform.NativePostItem{}, false, errors.Join(errResponse, platform.NewNativePostError(platform.NativePostFailed, "invalid_post_id", 0))
	}
	publishedAt := parseLenientTimestamp(row.PublishedAt)
	if row.UpcomingStartAt != "" || publishedAt.IsZero() || !publishedAt.After(after) {
		return platform.NativePostItem{}, false, nil
	}
	text := row.Content
	if row.ContentNotRetained {
		text = ""
	}
	item, err := platform.NormalizeNativePostItem(platform.NativePostItem{
		ProviderPostID: postID,
		Text:           text,
		ExternalURL:    weblink.Clean(safePermalink(localNet, row.PlatformPostURL)),
		PublishedAt:    publishedAt,
		Origin:         platform.ImportedPostOriginExternal,
	})
	if err != nil {
		return platform.NativePostItem{}, false, errors.Join(errResponse, platform.NewNativePostError(platform.NativePostFailed, "invalid_provider_response", 0))
	}
	return item, true, nil
}

func externalAnalyticsReadError(err error) error {
	if errors.Is(err, ErrUnauthorized) {
		return errors.Join(err, platform.NewNativePostError(platform.NativePostPermissionRequired, "zernio_access", 0))
	}
	var refused *refusal
	if errors.As(err, &refused) {
		code := refused.code
		if code == "" {
			code = "zernio_access"
		}
		if errors.Is(err, ErrForbidden) {
			return errors.Join(readError(err), platform.NewNativePostError(platform.NativePostPermissionRequired, code, 0))
		}
		return errors.Join(readError(err), platform.NewNativePostError(platform.NativePostFailed, code, 0))
	}
	var httpErr *platform.HTTPError
	if errors.As(err, &httpErr) {
		code := strings.TrimSpace(httpErr.Code)
		switch httpErr.StatusCode {
		case http.StatusTooManyRequests:
			if code == "" {
				code = "rate_limited"
			}
			return errors.Join(err, platform.NewNativePostError(platform.NativePostRateLimited, code, httpErr.RetryAfter))
		case http.StatusUnauthorized, http.StatusForbidden, http.StatusPaymentRequired:
			if code == "" {
				code = "zernio_access"
			}
			return errors.Join(err, platform.NewNativePostError(platform.NativePostPermissionRequired, code, 0))
		default:
			if code == "" {
				code = "zernio_request_failed"
			}
			return errors.Join(err, platform.NewNativePostError(platform.NativePostFailed, code, 0))
		}
	}
	if errors.Is(err, errResponse) {
		return errors.Join(err, platform.NewNativePostError(platform.NativePostFailed, "invalid_provider_response", 0))
	}
	return errors.Join(err, platform.NewNativePostError(platform.NativePostFailed, "zernio_request_failed", 0))
}
