package zernio

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/openpost/backend/internal/platform"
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
}

// ExternalAnalyticsSupport reports whether this Zernio-managed connection
// supports opt-in automatic external post discovery via GET /v2/external-posts
// paired with per-post metrics on GET /v2/metrics/posts.
//
// Features intentionally does not implement platform.NativePostReader so the
// read-only imported-posts library remains separate from analytics discovery.
func (f *Features) ExternalAnalyticsSupport() platform.NativePostSupport {
	if !identifier.MatchString(f.account) || !identifier.MatchString(f.state.ProfileID) || !socialIdentifier.MatchString(f.user) {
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
		if !isLinkedInOrganization(f.user) {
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

func isLinkedInOrganization(userID string) bool {
	rest, ok := strings.CutPrefix(strings.TrimSpace(userID), "urn:li:organization:")
	return ok && rest != "" && socialIdentifier.MatchString(rest)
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

	q := url.Values{
		"accountId":          {f.account},
		"includeZernioPosts": {"true"},
		"profileId":          {f.state.ProfileID},
		"platform":           {f.network},
		"limit":              {strconv.Itoa(externalAnalyticsPageSize(input.PageSize, support))},
	}
	if input.Cursor != "" {
		q.Set("cursor", input.Cursor)
	}
	if !input.PublishedAfter.IsZero() {
		q.Set("fromDate", input.PublishedAfter.UTC().Format(time.DateOnly))
	}

	var page struct {
		Data       []externalPost `json:"data"`
		Pagination *pagination    `json:"pagination"`
	}
	if err := f.get(ctx, "/external-posts?"+q.Encode(), &page); err != nil {
		return platform.NativePostPage{}, externalAnalyticsReadError(err)
	}
	if page.Data == nil || page.Pagination == nil {
		return platform.NativePostPage{}, errors.Join(errResponse, platform.NewNativePostError(platform.NativePostFailed, "invalid_provider_response", 0))
	}
	if !page.Pagination.valid(input.Cursor) {
		return platform.NativePostPage{}, errors.Join(errResponse, platform.NewNativePostError(platform.NativePostFailed, "invalid_provider_cursor", 0))
	}

	items, err := f.projectExternalAnalyticsPosts(page.Data, input.PublishedAfter)
	if err != nil {
		return platform.NativePostPage{}, err
	}
	result := platform.NativePostPage{
		Items:    items,
		Coverage: platform.NativePostComplete,
	}
	if page.Pagination.HasMore {
		result.NextCursor = page.Pagination.NextCursor
		result.Coverage = platform.NativePostPartial
	}
	return result, nil
}

func (f *Features) projectExternalAnalyticsPosts(rows []externalPost, after time.Time) ([]platform.NativePostItem, error) {
	localNet := localNetwork(f.network)
	items := make([]platform.NativePostItem, 0, len(rows))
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
	}
	return items, nil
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
		ExternalURL:    safePermalink(localNet, row.PlatformPostURL),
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
