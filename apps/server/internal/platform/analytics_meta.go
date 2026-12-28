package platform

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

var metaInsightMetricByName = map[string]string{
	"followers_count":                    MetricFollowers,
	"views":                              MetricViews,
	"plays":                              MetricViews,
	"fb_reels_total_plays":               MetricViews,
	"total_video_views":                  MetricViews,
	"impressions":                        MetricImpressions,
	"post_media_view":                    MetricImpressions,
	"page_story_impressions_by_story_id": MetricImpressions,
	"reach":                              MetricReach,
	"post_total_media_view_unique":       MetricReach,
	"page_story_impressions_by_story_id_unique": MetricReach,
	"likes":                   MetricLikes,
	"post_impressions_unique": MetricReach,
	"comments":                MetricComments,
	"replies":                 MetricComments,
	"pages_fb_story_replies":  MetricComments,
	"reposts":                 MetricReposts,
	"quotes":                  MetricQuotes,
	"shares":                  MetricShares,
	"pages_fb_story_shares":   MetricShares,
	"saved":                   MetricSaves,
	"post_clicks":             MetricClicks,
	"pages_fb_story_thread_lightweight_reactions": MetricReactions,
	"post_video_likes_by_reaction_type":           MetricReactions,
	"story_interaction":                           MetricEngagements,
	"post_video_social_actions":                   MetricEngagements,
}

func (f *FacebookAdapter) AnalyticsSupport() AnalyticsSupport {
	notice := "Ask your administrator to enable Facebook Page insights for visibility and reach, then reconnect the Page."
	if !f.disableInsights {
		notice = "Reconnect the Page and grant read_insights to see visibility and reach."
	}
	return AnalyticsSupport{
		Account:               true,
		Content:               true,
		ContentOptionalScopes: []string{facebookInsightsScope},
		ContentScopeNotice:    notice,
	}
}

func (f *FacebookAdapter) AnalyticsFailureMessage(status AnalyticsStatus, code string) string {
	if status == AnalyticsStatusPermissionRequired && code == facebookInsightsScope {
		return f.AnalyticsSupport().ContentScopeNotice
	}
	return ""
}

func (f *FacebookAdapter) FetchAccountAnalytics(ctx context.Context, accessToken string, input AccountAnalyticsRequest) (AnalyticsValues, error) {
	query := url.Values{"fields": {"followers_count,fan_count"}}
	body, err := doMetaRequest(ctx, http.MethodGet, f.graphURL(input.AccountID)+"?"+query.Encode(), nil, bearerHeaders(accessToken))
	if err != nil {
		return nil, fmt.Errorf("facebook account analytics: %w", normalizeMetaPublishError(err))
	}
	var response struct {
		FollowersCount *int64 `json:"followers_count"`
		FanCount       *int64 `json:"fan_count"`
	}
	if err := json.Unmarshal(body, &response); err != nil {
		return nil, fmt.Errorf("decoding facebook account analytics: %w", err)
	}
	values := AnalyticsValues{}
	if response.FollowersCount != nil {
		values[MetricFollowers] = *response.FollowersCount
	} else if response.FanCount != nil {
		values[MetricFollowers] = *response.FanCount
	}
	return values, nil
}

func (f *FacebookAdapter) FetchContentAnalytics(ctx context.Context, accessToken string, input ContentAnalyticsRequest) (AnalyticsValues, error) {
	canReadInsights := len(MissingAnalyticsScopes(strings.Join(input.GrantedScopes, " "), f.AnalyticsSupport().ContentOptionalScopes)) == 0
	total := AnalyticsValues{}
	for _, externalID := range uniqueNonEmpty(input.ExternalIDs) {
		edge, metrics, feedPost := facebookContentInsightRequest(input, externalID)
		if feedPost {
			if err := f.fetchFacebookFeedEngagement(ctx, accessToken, externalID, total); err != nil {
				return nil, err
			}
			if !canReadInsights {
				continue
			}
		} else if !canReadInsights {
			return nil, NewAnalyticsError(AnalyticsStatusPermissionRequired, facebookInsightsScope)
		}
		response, err := fetchMetaInsightsWithPeriod(ctx, f.graphURL(externalID+"/"+edge), accessToken, metrics, "lifetime")
		if err != nil {
			return nil, fmt.Errorf("facebook content insights: %w", err)
		}
		addMetaInsights(total, response)
	}
	return total, nil
}

func facebookContentInsightRequest(input ContentAnalyticsRequest, externalID string) (string, []string, bool) {
	if input.Profile == "story" || input.OutputProfile == "facebook.story" {
		return "insights", []string{
			"page_story_impressions_by_story_id",
			"page_story_impressions_by_story_id_unique",
			"story_interaction",
			"pages_fb_story_thread_lightweight_reactions",
			"pages_fb_story_replies",
			"pages_fb_story_shares",
		}, false
	}
	if strings.Contains(externalID, "_") {
		return "insights", []string{
			"post_media_view",
			"post_total_media_view_unique",
			"post_clicks",
		}, true
	}
	metrics := []string{"post_video_likes_by_reaction_type", "post_video_social_actions"}
	if input.Profile == "long_video" || input.OutputProfile == "facebook.video" {
		// Unique three-second video views are not reach.
		metrics = append(metrics, "total_video_views")
	} else {
		metrics = append(metrics, "fb_reels_total_plays", "post_impressions_unique")
	}
	return "video_insights", metrics, false
}

func (f *FacebookAdapter) fetchFacebookFeedEngagement(ctx context.Context, accessToken, externalID string, total AnalyticsValues) error {
	query := url.Values{"fields": {"reactions.limit(0).summary(true),comments.limit(0).summary(true),shares"}}
	body, err := doMetaRequest(ctx, http.MethodGet, f.graphURL(externalID)+"?"+query.Encode(), nil, bearerHeaders(accessToken))
	if err != nil {
		return fmt.Errorf("facebook content analytics: %w", normalizeMetaPublishError(err))
	}
	var response struct {
		Reactions struct {
			Summary struct {
				TotalCount *int64 `json:"total_count"`
			} `json:"summary"`
		} `json:"reactions"`
		Comments struct {
			Summary struct {
				TotalCount *int64 `json:"total_count"`
			} `json:"summary"`
		} `json:"comments"`
		Shares struct {
			Count *int64 `json:"count"`
		} `json:"shares"`
	}
	if err := json.Unmarshal(body, &response); err != nil {
		return fmt.Errorf("decoding facebook content analytics: %w", err)
	}
	// Reactions already include likes. Requesting likes from insights as well inflates engagement.
	addOptionalMetric(total, MetricReactions, response.Reactions.Summary.TotalCount)
	addOptionalMetric(total, MetricComments, response.Comments.Summary.TotalCount)
	addOptionalMetric(total, MetricShares, response.Shares.Count)
	return nil
}

func (i *InstagramAdapter) AnalyticsSupport() AnalyticsSupport {
	return AnalyticsSupport{
		Account:               true,
		Content:               true,
		ContentRequiredScopes: []string{i.instagramScope("instagram_manage_insights")},
	}
}

func (i *InstagramAdapter) FetchAccountAnalytics(ctx context.Context, accessToken string, input AccountAnalyticsRequest) (AnalyticsValues, error) {
	query := url.Values{"fields": {"followers_count,media_count"}}
	body, err := doMetaRequest(ctx, http.MethodGet, i.graphURL(input.AccountID)+"?"+query.Encode(), nil, bearerHeaders(accessToken))
	if err != nil {
		return nil, fmt.Errorf("instagram account analytics: %w", normalizeMetaPublishError(err))
	}
	var response struct {
		FollowersCount *int64 `json:"followers_count"`
		MediaCount     *int64 `json:"media_count"`
	}
	if err := json.Unmarshal(body, &response); err != nil {
		return nil, fmt.Errorf("decoding instagram account analytics: %w", err)
	}
	values := AnalyticsValues{}
	addOptionalMetric(values, MetricFollowers, response.FollowersCount)
	addOptionalMetric(values, MetricPosts, response.MediaCount)
	return values, nil
}

func (i *InstagramAdapter) FetchContentAnalytics(ctx context.Context, accessToken string, input ContentAnalyticsRequest) (AnalyticsValues, error) {
	total := AnalyticsValues{}
	for _, externalID := range uniqueNonEmpty(input.ExternalIDs) {
		if input.Profile == "story" || input.OutputProfile == "instagram.story" {
			if err := i.fetchStoryInsights(ctx, accessToken, externalID, total); err != nil {
				return nil, err
			}
			continue
		}
		baseQuery := url.Values{"fields": {"like_count,comments_count"}}
		body, err := doMetaRequest(ctx, http.MethodGet, i.graphURL(externalID)+"?"+baseQuery.Encode(), nil, bearerHeaders(accessToken))
		if err != nil {
			return nil, fmt.Errorf("instagram content analytics: %w", normalizeMetaPublishError(err))
		}
		var base struct {
			LikeCount     *int64 `json:"like_count"`
			CommentsCount *int64 `json:"comments_count"`
		}
		if err := json.Unmarshal(body, &base); err != nil {
			return nil, fmt.Errorf("decoding instagram content analytics: %w", err)
		}
		addOptionalMetric(total, MetricLikes, base.LikeCount)
		addOptionalMetric(total, MetricComments, base.CommentsCount)

		response, err := fetchMetaInsights(
			ctx,
			i.graphURL(externalID+"/insights"),
			accessToken,
			[]string{"views", "reach", "saved", "shares", "reposts"},
		)
		if err != nil {
			return nil, fmt.Errorf("instagram content insights: %w", err)
		}
		addMetaInsights(total, response)
	}
	return total, nil
}

func (t *ThreadsAdapter) AnalyticsSupport() AnalyticsSupport {
	return AnalyticsSupport{
		Account:               true,
		Content:               true,
		AccountRequiredScopes: []string{"threads_manage_insights"},
		ContentRequiredScopes: []string{"threads_manage_insights"},
	}
}

func (t *ThreadsAdapter) FetchAccountAnalytics(ctx context.Context, accessToken string, input AccountAnalyticsRequest) (AnalyticsValues, error) {
	response, err := fetchMetaInsights(
		ctx,
		"https://graph.threads.net/v1.0/"+url.PathEscape(input.AccountID)+"/threads_insights",
		accessToken,
		[]string{"followers_count"},
	)
	if err != nil {
		return nil, fmt.Errorf("threads account analytics: %w", err)
	}
	values := AnalyticsValues{}
	addMetaInsights(values, response)
	return values, nil
}

func (t *ThreadsAdapter) FetchContentAnalytics(ctx context.Context, accessToken string, input ContentAnalyticsRequest) (AnalyticsValues, error) {
	total := AnalyticsValues{}
	for _, externalID := range uniqueNonEmpty(input.ExternalIDs) {
		response, err := fetchMetaInsights(
			ctx,
			"https://graph.threads.net/v1.0/"+url.PathEscape(externalID)+"/insights",
			accessToken,
			[]string{"views", "likes", "replies", "reposts", "quotes", "shares"},
		)
		if err != nil {
			return nil, fmt.Errorf("threads content analytics: %w", err)
		}
		addMetaInsights(total, response)
	}
	subtractOwnReplies(total, input.OwnReplyCount)
	return total, nil
}

type metaInsightsResponse struct {
	Data []struct {
		Name   string `json:"name"`
		Values []struct {
			Value json.RawMessage `json:"value"`
		} `json:"values"`
		TotalValue struct {
			Value json.RawMessage `json:"value"`
		} `json:"total_value"`
	} `json:"data"`
}

func fetchMetaInsights(
	ctx context.Context,
	endpoint string,
	accessToken string,
	metrics []string,
) (metaInsightsResponse, error) {
	return fetchMetaInsightsWithPeriod(ctx, endpoint, accessToken, metrics, "")
}

func fetchMetaInsightsWithPeriod(
	ctx context.Context,
	endpoint string,
	accessToken string,
	metrics []string,
	period string,
) (metaInsightsResponse, error) {
	response, err := requestMetaInsights(ctx, endpoint, accessToken, metrics, period)
	if err == nil || len(metrics) < 2 || !isMetaInsightParameterError(err) {
		return response, err
	}

	// Meta insight availability varies by content type. Retry the batch one
	// metric at a time so one unsupported counter does not hide valid ones.
	combined := metaInsightsResponse{}
	succeeded := false
	for _, metric := range metrics {
		item, itemErr := requestMetaInsights(ctx, endpoint, accessToken, []string{metric}, period)
		if itemErr != nil {
			if isMetaInsightParameterError(itemErr) {
				continue
			}
			return metaInsightsResponse{}, itemErr
		}
		succeeded = true
		combined.Data = append(combined.Data, item.Data...)
	}
	// Code 100 also covers invalid parameters unrelated to metrics. If no
	// request succeeded, preserve the original failure instead of empty success.
	if !succeeded {
		return metaInsightsResponse{}, err
	}
	return combined, nil
}

func requestMetaInsights(
	ctx context.Context,
	endpoint string,
	accessToken string,
	metrics []string,
	period string,
) (metaInsightsResponse, error) {
	query := url.Values{"metric": {strings.Join(metrics, ",")}}
	if period != "" {
		query.Set("period", period)
	}
	body, err := doMetaRequest(ctx, http.MethodGet, endpoint+"?"+query.Encode(), nil, bearerHeaders(accessToken))
	if err != nil {
		if !isMetaInsightParameterError(err) {
			// Graph often uses HTTP 400 for token, permission, and rate-limit
			// failures. Preserve their recovery status for the analytics service.
			err = normalizeMetaPublishError(err)
		}
		return metaInsightsResponse{}, err
	}
	var response metaInsightsResponse
	if err := json.Unmarshal(body, &response); err != nil {
		return metaInsightsResponse{}, fmt.Errorf("decoding insights: %w", err)
	}
	return response, nil
}

func isMetaInsightParameterError(err error) bool {
	var providerErr *HTTPError
	// Invalid parameters use Graph code 100 without a subcode. Keep
	// subcoded errors visible: code 100/subcode 33, for example, means the
	// requested object is unavailable, not that this metric can be skipped.
	return errors.As(err, &providerErr) && providerErr.StatusCode == http.StatusBadRequest && providerErr.Code == "100" && providerErr.Subcode == ""
}

func addMetaInsights(target AnalyticsValues, response metaInsightsResponse) {
	for _, item := range response.Data {
		metric, supported := metaInsightMetricByName[item.Name]
		if !supported {
			continue
		}
		raw := item.TotalValue.Value
		if len(raw) == 0 && len(item.Values) > 0 {
			raw = item.Values[len(item.Values)-1].Value
		}
		value, ok := analyticsInt(raw)
		if !ok {
			continue
		}
		target[metric] += value
	}
}

func analyticsInt(raw json.RawMessage) (int64, bool) {
	if len(raw) == 0 || string(raw) == "null" {
		return 0, false
	}
	var integer int64
	if json.Unmarshal(raw, &integer) == nil {
		return integer, true
	}
	var text string
	if json.Unmarshal(raw, &text) == nil {
		value, err := strconv.ParseInt(text, 10, 64)
		return value, err == nil
	}
	var composite any
	if json.Unmarshal(raw, &composite) == nil {
		return analyticsCompositeTotal(composite)
	}
	return 0, false
}

func analyticsCompositeTotal(value any) (int64, bool) {
	switch item := value.(type) {
	case float64:
		return int64(item), true
	case string:
		parsed, err := strconv.ParseInt(item, 10, 64)
		return parsed, err == nil
	case []any:
		var total int64
		measured := false
		for _, child := range item {
			value, ok := analyticsCompositeTotal(child)
			if ok {
				total += value
				measured = true
			}
		}
		return total, measured
	case map[string]any:
		var total int64
		measured := false
		for _, child := range item {
			value, ok := analyticsCompositeTotal(child)
			if ok {
				total += value
				measured = true
			}
		}
		return total, measured
	default:
		return 0, false
	}
}

func uniqueNonEmpty(values []string) []string {
	seen := make(map[string]struct{}, len(values))
	result := make([]string, 0, len(values))
	for _, value := range values {
		if value == "" {
			continue
		}
		if _, ok := seen[value]; ok {
			continue
		}
		seen[value] = struct{}{}
		result = append(result, value)
	}
	return result
}

func subtractOwnReplies(values AnalyticsValues, count int) {
	if count <= 0 {
		return
	}
	comments, measured := values[MetricComments]
	if !measured {
		return
	}
	values[MetricComments] = max(0, comments-int64(count))
}

func addOptionalMetric(values AnalyticsValues, metric string, value *int64) {
	if value != nil {
		values[metric] += *value
	}
}
