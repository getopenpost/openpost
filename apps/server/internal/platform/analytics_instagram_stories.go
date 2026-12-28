package platform

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
)

// CanReadActiveStories checks for the Facebook Login grant required by /stories.
// A standalone Instagram login may read insights for known media IDs.
func (i *InstagramAdapter) CanReadActiveStories(grantedScopes string) bool {
	return !i.instagramLogin && len(MissingAnalyticsScopes(grantedScopes, []string{
		"instagram_basic", "pages_read_engagement", "instagram_manage_insights",
	})) == 0
}

// ListActiveStories reads one provider page independently of the feed. Keep
// only the account's own IDs and timestamps. Story audiences can be restricted.
func (i *InstagramAdapter) ListActiveStories(ctx context.Context, token string, input NativePostRequest) (NativePostPage, error) {
	accountID := strings.TrimSpace(input.AccountID)
	endpoint := i.graphURL(url.PathEscape(accountID) + "/stories")
	// The Stories edge only returns active media. Apply the selected start
	// time locally instead of sending a feed-specific since parameter.
	req := NativePostRequest{AccountID: accountID, Cursor: input.Cursor, PageSize: input.PageSize}
	posts, page, err := readNativeGraphPage(ctx, token, req, endpoint, "id,timestamp,owner", providerInstagram)
	if err != nil {
		return page, err
	}
	for _, post := range posts {
		if post.Owner.ID != accountID || !post.eligible(accountID, providerInstagram, false) {
			continue
		}
		appendNativePost(&page, input, NativePostItem{ProviderPostID: post.ID, PublishedAt: ProviderTime(post.Timestamp), IsStory: true})
	}
	return page, nil
}

func (i *InstagramAdapter) fetchStoryInsights(ctx context.Context, token, id string, total AnalyticsValues) error {
	// Meta uses code 10 for both insufficient viewers and permission errors.
	// Inspect the bounded response before discarding it so a quiet Story never
	// pauses the whole account or prompts the user to reconnect.
	client := *httpClient
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	endpoint := i.graphURL(url.PathEscape(id)+"/insights") + "?metric=views,reach,replies,shares"
	body, _, err := sendProviderRequest(ctx, &client, http.MethodGet, endpoint, nil, bearerHeaders(token))
	var response struct {
		metaInsightsResponse
		Error json.RawMessage `json:"error"`
	}
	decodeErr := json.Unmarshal(body, &response)
	if err == nil {
		if decodeErr != nil {
			return fmt.Errorf("decoding Instagram story insights: %w", decodeErr)
		}
		err = metaGraphEmbeddedError(response.Error)
	}
	if err != nil {
		return instagramStoryReadError(err, response.Error)
	}
	values := AnalyticsValues{}
	addMetaInsights(values, response.metaInsightsResponse)
	for metric, value := range values {
		if value >= 0 {
			total[metric] += value
		}
	}
	return nil
}

func instagramStoryReadError(err error, raw json.RawMessage) error {
	var failure *HTTPError
	if errors.As(err, &failure) && (failure.StatusCode == http.StatusBadRequest || failure.StatusCode == http.StatusForbidden) {
		switch {
		case failure.Code == "10":
			var detail struct {
				Message string `json:"message"`
			}
			if json.Unmarshal(raw, &detail) == nil && strings.Contains(detail.Message, "Not enough viewers for the media to show insights") {
				return nil
			}
		case failure.Code == "100" && failure.Subcode == "33":
			// Stories can be archived early. Missing insights do not prove deletion.
			return NewAnalyticsError(AnalyticsStatusNotFound, "story_unavailable")
		}
	}
	return fmt.Errorf("instagram story insights: %w", normalizeMetaPublishError(err))
}
