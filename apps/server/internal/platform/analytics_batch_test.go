package platform

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestBackfillBlueskyMatchesOnlyRequestedURIsOnce(t *testing.T) {
	const one = "at://did:plc:a/app.bsky.feed.post/1"
	const two = "at://did:plc:a/app.bsky.feed.post/2"
	ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		require.Equal(t, []string{one, two}, r.URL.Query()["uris"])
		return jsonResponse(r, `{"posts":[
			{"uri":"at://did:plc:a/app.bsky.feed.post/2","likeCount":4,"replyCount":2},
			{"uri":"at://did:plc:a/app.bsky.feed.post/2","likeCount":40},
			{"uri":"at://did:plc:b/app.bsky.feed.post/1","likeCount":700},
			{"uri":"at://did:plc:a/app.bsky.feed.post/1","likeCount":3,"replyCount":3}
		]}`), nil
	})})
	values, err := NewBlueskyAdapter("").FetchContentAnalytics(t.Context(), "", ContentAnalyticsRequest{ExternalIDs: []string{one, two}, OwnReplyCount: 1})
	require.NoError(t, err)
	require.Equal(t, AnalyticsValues{MetricLikes: 7, MetricComments: 4}, values)
}

func TestBackfillTikTokKeepsMetricsWithTheirOwnVideo(t *testing.T) {
	adapter := NewTikTokAdapter("", "", "")
	calls := 0
	ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		calls++
		require.Equal(t, "https://open.tiktokapis.com/v2/video/query/", r.URL.Scheme+"://"+r.URL.Host+r.URL.Path)
		require.Equal(t, "Bearer grant", r.Header.Get("Authorization"))
		var body struct {
			Filters struct {
				VideoIDs []string `json:"video_ids"`
			} `json:"filters"`
		}
		require.NoError(t, json.NewDecoder(r.Body).Decode(&body))
		require.Equal(t, []string{"11", "12", "13"}, body.Filters.VideoIDs)
		return jsonResponse(r, `{"data":{"videos":[
			{"id":"13","view_count":0,"comment_count":0},
			{"id":"13","view_count":999},
			{"view_count":200},
			{"id":"other","like_count":300},
			{"id":"11","view_count":12,"share_count":7}
		]},"error":{"code":"ok"}}`), nil
	})})
	values, err := adapter.FetchContentAnalyticsBatch(t.Context(), "grant", []string{"11", "12", "13"})
	require.NoError(t, err)
	require.Equal(t, 1, calls)
	require.Equal(t, map[string]AnalyticsValues{"11": {MetricViews: 12, MetricShares: 7}, "13": {MetricViews: 0, MetricComments: 0}}, values)
}
