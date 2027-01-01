package platform

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/openpost/backend/internal/weblink"
)

// XAnalyticsTimelineSize is the minimum permitted X timeline page size and
// the number of post reads reserved before each page.
const XAnalyticsTimelineSize = 5

type xAnalyticsPost struct {
	ID            string           `json:"id"`
	AuthorID      string           `json:"author_id"`
	Text          string           `json:"text"`
	CreatedAt     string           `json:"created_at"`
	PublicMetrics map[string]int64 `json:"public_metrics"`
	References    []struct {
		Type string `json:"type"`
		ID   string `json:"id"`
	} `json:"referenced_tweets"`
}

func validXAnalyticsID(id string) bool {
	n, err := strconv.ParseUint(id, 10, 64)
	return err == nil && n > 0 && strconv.FormatUint(n, 10) == id
}

func (post xAnalyticsPost) ownedBy(accountID string) bool {
	if post.AuthorID != accountID || !validXAnalyticsID(post.ID) {
		return false
	}
	// A quote has its own engagement. A plain repost can expose the original
	// author's counters, so keep it out even if X ignored the exclude filter.
	for _, ref := range post.References {
		if ref.Type != "quoted" || ref.ID == post.ID || !validXAnalyticsID(ref.ID) {
			return false
		}
	}
	return true
}

// ListXAnalyticsPosts is only called behind the metered external analytics
// service. Request counters with the timeline to avoid a second billed read.
func (x *XAdapter) ListXAnalyticsPosts(ctx context.Context, token string, req NativePostRequest) (NativePostPage, map[string]AnalyticsValues, error) {
	if !validXAnalyticsID(req.AccountID) || len(req.Cursor) > 4096 {
		return NativePostPage{}, nil, NewAnalyticsError(AnalyticsStatusFailed, "invalid_x_timeline")
	}
	query := url.Values{
		"max_results":  {strconv.Itoa(XAnalyticsTimelineSize)},
		"tweet.fields": {"author_id,created_at,referenced_tweets,public_metrics"},
		"exclude":      {"replies,retweets"},
	}
	if req.Cursor != "" {
		query.Set("pagination_token", req.Cursor)
	}
	if !req.PublishedAfter.IsZero() {
		query.Set("start_time", req.PublishedAfter.UTC().Format(time.RFC3339))
	}
	body, err := x.readXAnalytics(ctx, token, "/2/users/"+req.AccountID+"/tweets", query)
	if err != nil {
		return NativePostPage{}, nil, err
	}
	var response struct {
		Data   []xAnalyticsPost          `json:"data"`
		Errors []xAnalyticsProviderError `json:"errors"`
		Meta   struct {
			Next  string `json:"next_token"`
			Count *int   `json:"result_count"`
		} `json:"meta"`
	}
	if err := json.Unmarshal(body, &response); err != nil {
		return NativePostPage{}, nil, fmt.Errorf("decoding X timeline: %w", err)
	}
	if len(response.Errors) > 0 || response.Meta.Count == nil || *response.Meta.Count != len(response.Data) || len(response.Data) > XAnalyticsTimelineSize {
		return NativePostPage{}, nil, NewAnalyticsError(AnalyticsStatusFailed, "partial_response")
	}
	page, err := nativePostContinuation(response.Meta.Next, req.Cursor)
	if err != nil {
		return NativePostPage{}, nil, err
	}
	values := make(map[string]AnalyticsValues, len(response.Data))
	for _, post := range response.Data {
		if !post.ownedBy(req.AccountID) {
			continue
		}
		previous := len(page.Items)
		appendNativePost(&page, req, NativePostItem{
			ProviderPostID: post.ID, Text: post.Text, PublishedAt: ProviderTime(post.CreatedAt), ExternalURL: weblink.Clean(xContentURL(post.ID)),
		})
		if len(page.Items) > previous {
			values[post.ID] = mapXMetrics(post.PublicMetrics)
		}
	}
	return page, values, nil
}

// FetchXAnalyticsPost rechecks ownership, the exact identity and post kind
// when refreshing older external measurements.
func (x *XAdapter) FetchXAnalyticsPost(ctx context.Context, token, accountID, id string) (AnalyticsValues, error) {
	if !validXAnalyticsID(accountID) || !validXAnalyticsID(id) {
		return nil, NewAnalyticsError(AnalyticsStatusFailed, "invalid_x_post")
	}
	body, err := x.readXAnalytics(ctx, token, "/2/tweets/"+id, url.Values{"tweet.fields": {"author_id,referenced_tweets,public_metrics"}})
	if err != nil {
		return nil, err
	}
	var response struct {
		Data   xAnalyticsPost            `json:"data"`
		Errors []xAnalyticsProviderError `json:"errors"`
	}
	if err := json.Unmarshal(body, &response); err != nil {
		return nil, fmt.Errorf("decoding X post: %w", err)
	}
	if len(response.Errors) > 0 || response.Data.ID != id || !response.Data.ownedBy(accountID) {
		return nil, NewAnalyticsError(AnalyticsStatusNotFound, "content_not_found")
	}
	return mapXMetrics(response.Data.PublicMetrics), nil
}

func (x *XAdapter) readXAnalytics(ctx context.Context, token, path string, query url.Values) ([]byte, error) {
	if !isXBearerToken(token) {
		return nil, NewAnalyticsError(AnalyticsStatusPermissionRequired, "oauth2_required")
	}
	body, err := x.doBearerRequest(ctx, token, http.MethodGet, x.oauth2URL(path)+"?"+query.Encode(), nil, nil, nil)
	if err != nil {
		return nil, xAnalyticsRequestError("x external analytics", err)
	}
	return body, nil
}
