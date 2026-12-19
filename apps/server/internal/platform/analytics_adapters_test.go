package platform

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestAnalyticsAdaptersNormalizeProviderMetrics(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		body := `{}`
		switch {
		case req.URL.Host == "mastodon.example" && strings.Contains(req.URL.Path, "/accounts/"):
			body = `{"followers_count":12,"following_count":3,"statuses_count":8}`
		case req.URL.Host == "mastodon.example" && strings.Contains(req.URL.Path, "/statuses/"):
			body = `{"favourites_count":5,"reblogs_count":4,"replies_count":3}`
		case req.URL.Host == "public.api.bsky.app" && strings.Contains(req.URL.Path, "getProfile"):
			body = `{"followersCount":20,"followsCount":7,"postsCount":9}`
		case req.URL.Host == "public.api.bsky.app" && strings.Contains(req.URL.Path, "getPosts"):
			body = `{"posts":[{"likeCount":8,"repostCount":3,"quoteCount":2,"replyCount":4}]}`
		case req.URL.Host == "graph.facebook.com" && strings.Contains(req.URL.RawQuery, "followers_count"):
			body = `{"followers_count":100,"fan_count":90,"media_count":12}`
		case req.URL.Host == "graph.facebook.com" && strings.HasSuffix(req.URL.Path, "/insights"):
			require.Contains(t, strings.Split(req.URL.Query().Get("metric"), ","), "reposts")
			body = `{"data":[{"name":"reposts","values":[{"value":1}]},{"name":"views","values":[{"value":70}]},{"name":"reach","values":[{"value":50}]},{"name":"saved","values":[{"value":4}]},{"name":"shares","values":[{"value":2}]}]}`
		case req.URL.Host == "graph.facebook.com" && strings.Contains(req.URL.RawQuery, "like_count"):
			body = `{"like_count":11,"comments_count":3}`
		case req.URL.Host == "graph.facebook.com":
			body = `{"reactions":{"summary":{"total_count":9}},"comments":{"summary":{"total_count":4}},"shares":{"count":2}}`
		case req.URL.Host == "graph.threads.net" && strings.Contains(req.URL.Path, "threads_insights"):
			body = `{"data":[{"name":"followers_count","total_value":{"value":44}}]}`
		case req.URL.Host == "graph.threads.net":
			body = `{"data":[{"name":"views","values":[{"value":80}]},{"name":"likes","values":[{"value":7}]},{"name":"replies","values":[{"value":3}]}]}`
		case req.URL.Host == "open.tiktokapis.com" && strings.Contains(req.URL.Path, "/user/info/"):
			body = `{"data":{"user":{"follower_count":55,"following_count":6,"likes_count":70,"video_count":8}},"error":{"code":"ok"}}`
		case req.URL.Host == "open.tiktokapis.com":
			body = `{"data":{"videos":[{"like_count":6,"comment_count":2,"share_count":1,"view_count":90}]},"error":{"code":"ok"}}`
		case req.URL.Host == "www.googleapis.com" && strings.Contains(req.URL.Path, "/channels"):
			body = `{"items":[{"statistics":{"subscriberCount":"66","videoCount":"7","viewCount":"900"}}]}`
		case req.URL.Host == "www.googleapis.com" && strings.Contains(req.URL.Path, "/videos"):
			body = `{"items":[{"statistics":{"viewCount":"120","likeCount":"10","commentCount":"3"}}]}`
		}
		return &http.Response{
			StatusCode: http.StatusOK,
			Header:     make(http.Header),
			Body:       io.NopCloser(strings.NewReader(body)),
			Request:    req,
		}, nil
	})}

	ctx := context.Background()
	mastodon := NewMastodonAdapter("", "", "", "https://mastodon.example")
	account, err := mastodon.FetchAccountAnalytics(ctx, "token", AccountAnalyticsRequest{AccountID: "a"})
	require.NoError(t, err)
	require.Equal(t, int64(12), account[MetricFollowers])
	content, err := mastodon.FetchContentAnalytics(ctx, "token", ContentAnalyticsRequest{ExternalIDs: []string{"1", "2"}, OwnReplyCount: 1})
	require.NoError(t, err)
	require.Equal(t, int64(5), content[MetricComments])

	bluesky := NewBlueskyAdapter("")
	account, err = bluesky.FetchAccountAnalytics(ctx, "", AccountAnalyticsRequest{AccountID: "did:plc:test"})
	require.NoError(t, err)
	require.Equal(t, int64(20), account[MetricFollowers])
	content, err = bluesky.FetchContentAnalytics(ctx, "", ContentAnalyticsRequest{
		ExternalIDs:   []string{`{"uri":"at://did:plc:test/app.bsky.feed.post/1","cid":"x"}`},
		OwnReplyCount: 1,
	})
	require.NoError(t, err)
	require.Equal(t, int64(3), content[MetricComments])
	require.Equal(t, int64(2), content[MetricQuotes])

	facebook := NewFacebookAdapter("", "", "")
	account, err = facebook.FetchAccountAnalytics(ctx, "token", AccountAnalyticsRequest{AccountID: "page"})
	require.NoError(t, err)
	require.Equal(t, int64(100), account[MetricFollowers])
	content, err = facebook.FetchContentAnalytics(ctx, "token", ContentAnalyticsRequest{ExternalIDs: []string{"page_post"}})
	require.NoError(t, err)
	require.Equal(t, int64(9), content[MetricReactions])

	instagram := NewInstagramAdapter("", "", "")
	account, err = instagram.FetchAccountAnalytics(ctx, "token", AccountAnalyticsRequest{AccountID: "person"})
	require.NoError(t, err)
	require.Equal(t, int64(12), account[MetricPosts])
	content, err = instagram.FetchContentAnalytics(ctx, "token", ContentAnalyticsRequest{ExternalIDs: []string{"post"}})
	require.NoError(t, err)
	require.Equal(t, int64(11), content[MetricLikes])
	require.Equal(t, int64(70), content[MetricViews])
	require.Equal(t, int64(4), content[MetricSaves])
	require.Equal(t, int64(1), content[MetricReposts])
	require.Equal(t, int64(2), content[MetricShares])

	threads := NewThreadsAdapter("", "", "")
	account, err = threads.FetchAccountAnalytics(ctx, "token", AccountAnalyticsRequest{AccountID: "person"})
	require.NoError(t, err)
	require.Equal(t, int64(44), account[MetricFollowers])
	content, err = threads.FetchContentAnalytics(ctx, "token", ContentAnalyticsRequest{ExternalIDs: []string{"post"}, OwnReplyCount: 1})
	require.NoError(t, err)
	require.Equal(t, int64(2), content[MetricComments])
	require.Equal(t, int64(80), content[MetricViews])

	tiktok := NewTikTokAdapter("", "", "")
	account, err = tiktok.FetchAccountAnalytics(ctx, "token", AccountAnalyticsRequest{})
	require.NoError(t, err)
	require.Equal(t, int64(55), account[MetricFollowers])
	content, err = tiktok.FetchContentAnalytics(ctx, "token", ContentAnalyticsRequest{ExternalIDs: []string{"video"}})
	require.NoError(t, err)
	require.Equal(t, int64(90), content[MetricViews])

	youtube := NewYouTubeAdapter("", "", "")
	account, err = youtube.FetchAccountAnalytics(ctx, "token", AccountAnalyticsRequest{AccountID: "channel"})
	require.NoError(t, err)
	require.Equal(t, int64(66), account[MetricFollowers])
	content, err = youtube.FetchContentAnalytics(ctx, "token", ContentAnalyticsRequest{ExternalIDs: []string{"video"}})
	require.NoError(t, err)
	require.Equal(t, int64(120), content[MetricViews])

	linkedin := NewLinkedInAdapter("", "", "", false)
	require.False(t, linkedin.AnalyticsSupport().Content)
}

func TestFacebookAnalyticsPermissions(t *testing.T) {
	app := AppConfig{Provider: "facebook", ClientID: "page-app"}
	for _, enabled := range []bool{false, true} {
		adapters, _, err := BuildAdapterRegistry([]AppConfig{app}, RegistryOptions{DisableFacebookInsights: !enabled})
		require.NoError(t, err)
		authURL, _ := adapters["facebook"].GenerateAuthURL("state")
		scopes := strings.Split(mustParseQuery(t, authURL).Get("scope"), ",")
		require.Contains(t, scopes, "pages_read_engagement")
		if enabled {
			require.Contains(t, scopes, "read_insights")
		} else {
			require.NotContains(t, scopes, "read_insights")
		}
	}
}

func TestFacebookContentInsights(t *testing.T) {
	t.Setenv("META_GRAPH_API_VERSION", "v25.0")
	originalClient := httpClient
	defer func() { httpClient = originalClient }()
	facebook := NewFacebookAdapter("", "", "")
	for _, tc := range []struct {
		name, profile, id string
		insights          bool
		want              AnalyticsValues
	}{
		{"existing Page", "facebook.post", "123_456", false, AnalyticsValues{MetricReactions: 9, MetricComments: 4, MetricShares: 2}},
		{"feed post", "facebook.post", "123_456", true, AnalyticsValues{MetricReactions: 9, MetricComments: 4, MetricShares: 2, MetricReach: 65, MetricImpressions: 98}},
		{"photo", "facebook.photo", "123_789", true, AnalyticsValues{MetricReactions: 9, MetricComments: 4, MetricShares: 2, MetricReach: 65, MetricImpressions: 98}},
		{"Reel without insights", "facebook.reel", "789", false, nil},
		{"Reel", "facebook.reel", "789", true, AnalyticsValues{MetricViews: 80, MetricReach: 47}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var paths []string
			httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
				paths = append(paths, req.URL.Path)
				switch req.URL.Path {
				case "/v25.0/123_456", "/v25.0/123_789":
					return jsonResponse(req, `{"reactions":{"summary":{"total_count":9}},"comments":{"summary":{"total_count":4}},"shares":{"count":2}}`), nil
				case "/v25.0/123_456/insights", "/v25.0/123_789/insights", "/v25.0/789/video_insights":
					require.Equal(t, "lifetime", req.URL.Query().Get("period"))
					var values []string
					for _, metric := range strings.Split(req.URL.Query().Get("metric"), ",") {
						value, ok := map[string]int{"post_total_media_view_unique": 65, "post_media_view": 98, "post_reactions_like_total": 6, "fb_reels_total_plays": 80, "post_impressions_unique": 47}[metric]
						if ok {
							values = append(values, fmt.Sprintf(`{"name":%q,"values":[{"value":%d}]}`, metric, value))
						}
					}
					return jsonResponse(req, `{"data":[`+strings.Join(values, ",")+`]}`), nil
				default:
					return nil, fmt.Errorf("unexpected path %s", req.URL.Path)
				}
			})}
			scopes := []string{"pages_read_engagement"}
			if tc.insights {
				scopes = append(scopes, "read_insights")
			}
			got, err := facebook.FetchContentAnalytics(t.Context(), "page-token", ContentAnalyticsRequest{ExternalIDs: []string{tc.id}, OutputProfile: tc.profile, GrantedScopes: scopes})
			if tc.want == nil {
				var failure *AnalyticsError
				require.ErrorAs(t, err, &failure)
				require.Equal(t, AnalyticsStatusPermissionRequired, failure.Status)
				require.Equal(t, "read_insights", failure.Code)
				require.Empty(t, paths)
				return
			}
			require.NoError(t, err)
			if !tc.insights {
				require.Equal(t, []string{"/v25.0/123_456"}, paths)
			}
			require.Equal(t, tc.want, got)
		})
	}
}

func TestXAnalyticsUsesPublicMetricsAndKeepsMetricKindsDistinct(t *testing.T) {
	server := newProviderTestServer(t, http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if strings.Contains(req.URL.Path, "/users/") {
			_, _ = w.Write([]byte(`{"data":{"public_metrics":{"followers_count":30,"following_count":4,"tweet_count":10}}}`))
			return
		}
		_, _ = w.Write([]byte(`{"data":[{"public_metrics":{"like_count":8,"reply_count":3,"retweet_count":2,"quote_count":1,"impression_count":100,"bookmark_count":4}}]}`))
	}))
	defer server.Close()

	adapter := NewXAdapter("consumer", "secret", "")
	defer close(adapter.cleanupDone)
	adapter.apiBaseURL = server.URL

	account, err := adapter.FetchAccountAnalytics(context.Background(), "access|secret", AccountAnalyticsRequest{AccountID: "user"})
	require.NoError(t, err)
	require.Equal(t, int64(30), account[MetricFollowers])

	content, err := adapter.FetchContentAnalytics(context.Background(), "access|secret", ContentAnalyticsRequest{ExternalIDs: []string{"tweet"}, OwnReplyCount: 1})
	require.NoError(t, err)
	require.Equal(t, int64(2), content[MetricComments])
	require.Equal(t, int64(2), content[MetricReposts])
	require.Equal(t, int64(1), content[MetricQuotes])
	require.Equal(t, int64(100), content[MetricImpressions])
	require.Equal(t, int64(4), content[MetricSaves])
}

func TestMetaInsightFallbackKeepsSupportedMetricsAndRejectsEntirelyInvalidRequests(t *testing.T) {
	for _, supported := range []bool{false, true} {
		t.Run(fmt.Sprint(supported), func(t *testing.T) {
			originalClient := httpClient
			t.Cleanup(func() { httpClient = originalClient })
			calls := 0
			httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
				calls++
				if supported && req.URL.Query().Get("metric") == "reach" {
					return jsonResponse(req, `{"data":[{"name":"reach","values":[{"value":7}]}]}`), nil
				}
				return jsonResponseWithStatus(req, http.StatusBadRequest, `{"error":{"code":100}}`), nil
			})}
			response, err := fetchMetaInsightsWithPeriod(t.Context(), "https://graph.facebook.com/post/insights", "token", []string{"views", "reach"}, "lifetime")
			require.Equal(t, 3, calls)
			if supported {
				require.NoError(t, err)
				require.Len(t, response.Data, 1)
				require.Equal(t, "reach", response.Data[0].Name)
			} else {
				var providerErr *HTTPError
				require.ErrorAs(t, err, &providerErr)
				require.Equal(t, "100", providerErr.Code)
			}
		})
	}
}

func TestFacebookDefaultAuthorizationIncludesInsights(t *testing.T) {
	adapters, _, err := BuildAdapterRegistry([]AppConfig{{Provider: "facebook", ClientID: "app"}}, RegistryOptions{})
	require.NoError(t, err)
	authURL, _ := adapters["facebook"].GenerateAuthURL("state")
	require.Contains(t, strings.Split(mustParseQuery(t, authURL).Get("scope"), ","), "read_insights")
}
