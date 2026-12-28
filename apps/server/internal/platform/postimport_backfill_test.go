package platform

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestBackfillFacebookTimePagingAndOriginals(t *testing.T) {
	adapter := NewFacebookAdapter("", "", "")
	input := NativePostRequest{AccountID: "42", PublishedAfter: time.Unix(1600000000, 0), PageSize: 20}
	calls := 0
	ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		calls++
		q := r.URL.Query()
		require.Equal(t, "graph.facebook.com", r.URL.Host)
		require.True(t, strings.HasSuffix(r.URL.Path, "/42/posts"))
		require.Equal(t, "1600000000", q.Get("since"))
		require.Equal(t, "20", q.Get("limit"))
		require.Empty(t, q.Get("access_token"))
		if calls == 1 {
			return jsonResponse(r, `{"data":[],"paging":{"next":"https://graph.facebook.com/42/posts?until=1791028800&__paging_token=page%2B2&limit=1&access_token=secret"}}`), nil
		}
		require.Equal(t, "1791028800", q.Get("until"))
		require.Equal(t, "page+2", q.Get("__paging_token"))
		require.Empty(t, q.Get("after"))
		require.Contains(t, strings.Split(q.Get("fields"), ","), "parent_id")
		require.Contains(t, strings.Split(q.Get("fields"), ","), "is_published")
		return jsonResponse(r, `{"data":[
			{"id":"42_1","from":{"id":"42"},"parent_id":"123_4","created_time":"2026-09-01T00:00:00Z"},
			{"id":"42_2","from":{"id":"42"},"is_published":false,"created_time":"2026-09-01T00:00:00Z"},
			{"id":"42_3","from":{"id":"42"},"is_published":true,"created_time":"2026-09-01T00:00:00Z"}
		]}`), nil
	})})
	page, err := adapter.ListNativePosts(t.Context(), "token", input)
	require.NoError(t, err)
	require.Equal(t, NativePostPartial, page.Coverage)
	require.NotContains(t, page.NextCursor, "secret")
	input.Cursor = page.NextCursor
	page, err = adapter.ListNativePosts(t.Context(), "token", input)
	require.NoError(t, err)
	require.Equal(t, NativePostComplete, page.Coverage)
	require.Len(t, page.Items, 1)
	require.Equal(t, "42_3", page.Items[0].ProviderPostID)
}

func TestBackfillInstagramGraphOwnerAndCursor(t *testing.T) {
	ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		require.Contains(t, strings.Split(r.URL.Query().Get("fields"), ","), "owner")
		return jsonResponse(r, `{"data":[
			{"id":"foreign","owner":{"id":"99"},"timestamp":"2026-09-01T00:00:00Z"},
			{"id":"own","owner":{"id":"42"},"timestamp":"2026-09-02T00:00:00Z"}
		],"paging":{"next":"https://graph.facebook.com/42/media?after=next%2Bpage&access_token=secret"}}`), nil
	})})
	page, err := NewInstagramAdapter("", "", "").ListNativePosts(t.Context(), "token", NativePostRequest{AccountID: "42"})
	require.NoError(t, err)
	require.Equal(t, "next+page", page.NextCursor)
	require.Len(t, page.Items, 1)
	require.Equal(t, "own", page.Items[0].ProviderPostID)
}

func TestBackfillRejectsMissingCollections(t *testing.T) {
	for _, tc := range []struct {
		provider string
		body     string
	}{
		{"pinterest", `{"bookmark":"next"}`},
		{"youtube", `{"nextPageToken":"next"}`},
		{"tiktok", `{"error":{"code":"ok"},"data":{}}`},
	} {
		t.Run(tc.provider, func(t *testing.T) {
			ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
				if strings.HasSuffix(r.URL.Path, "/channels") {
					return jsonResponse(r, `{"items":[{"id":"42","contentDetails":{"relatedPlaylists":{"uploads":"uploads"}}}]}`), nil
				}
				return jsonResponse(r, tc.body), nil
			})})
			reader, ok := NewNativePostReader(tc.provider, "")
			require.True(t, ok)
			page, err := reader.ListNativePosts(t.Context(), "token", NativePostRequest{AccountID: "42"})
			var failure *NativePostError
			require.ErrorAs(t, err, &failure)
			require.Equal(t, NativePostFailed, failure.Status)
			require.Empty(t, page.NextCursor)
		})
	}
}

func TestBackfillMetaReadErrorsRetainRecoveryStatus(t *testing.T) {
	ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if strings.HasSuffix(r.URL.Path, "/threads") {
			return jsonResponseWithStatus(r, http.StatusBadRequest, `{"error":{"code":4}}`), nil
		}
		return jsonResponseWithStatus(r, http.StatusBadRequest, `{"error":{"code":190}}`), nil
	})})
	_, err := NewThreadsAdapter("", "", "").ListNativePosts(t.Context(), "token", NativePostRequest{AccountID: "42"})
	var native *NativePostError
	require.ErrorAs(t, err, &native)
	require.Equal(t, NativePostRateLimited, native.Status)
	for _, provider := range []string{"instagram", "facebook"} {
		t.Run(provider, func(t *testing.T) {
			reader, _ := NewNativePostReader(provider, "")
			_, err := reader.(AnalyticsAdapter).FetchContentAnalytics(t.Context(), "token", ContentAnalyticsRequest{ExternalIDs: []string{"42_1"}})
			var failure *HTTPError
			require.ErrorAs(t, err, &failure)
			require.Equal(t, http.StatusUnauthorized, failure.StatusCode)
		})
	}
}

func TestBackfillMetaInsightsUseHeaderAuth(t *testing.T) {
	ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		require.Empty(t, r.URL.Query().Get("access_token"))
		require.Equal(t, "Bearer grant", r.Header.Get("Authorization"))
		return jsonResponse(r, `{"data":[{"name":"views","values":[{"value":24}]}]}`), nil
	})})
	metrics, err := NewThreadsAdapter("", "", "").FetchContentAnalytics(t.Context(), "grant", ContentAnalyticsRequest{ExternalIDs: []string{"42"}})
	require.NoError(t, err)
	require.Equal(t, AnalyticsValues{MetricViews: 24}, metrics)
}

func TestBackfillTikTokMissingPagingFlagCannotFinishScan(t *testing.T) {
	ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		return jsonResponse(r, `{"error":{"code":"ok"},"data":{"cursor":1791028800000,"videos":[]}}`), nil
	})})
	_, err := NewTikTokAdapter("", "", "").ListNativePosts(t.Context(), "token", NativePostRequest{AccountID: "42"})
	var failure *NativePostError
	require.ErrorAs(t, err, &failure)
	require.Equal(t, NativePostFailed, failure.Status)
}

func TestThreadsAnalyticsUsesOnlyOwnedRepostID(t *testing.T) {
	ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if strings.HasSuffix(r.URL.Path, "/threads") {
			return jsonResponse(r, `{"data":[
				{"id":"21","owner":{"id":"42"},"reposted_post":{"id":"11"},"timestamp":"2026-10-03T12:00:00+0000"},
				{"id":"22","owner":{"id":"17"},"reposted_post":{"id":"11"},"timestamp":"2026-10-03T12:00:00+0000"},
				{"id":"23","reposted_post":{"id":"11"},"timestamp":"2026-10-03T12:00:00+0000"},
				{"id":"11","owner":{"id":"42"},"reposted_post":{"id":"11"},"timestamp":"2026-10-03T12:00:00+0000"}
			]}`), nil
		}
		require.Equal(t, "/v1.0/21/insights", r.URL.Path)
		return jsonResponse(r, `{"data":[{"name":"views","values":[{"value":12}]}]}`), nil
	})})
	adapter := NewThreadsAdapter("", "", "")
	req := NativePostRequest{AccountID: "42", IncludeReposts: true}
	page, err := adapter.ListNativePosts(t.Context(), "grant", req)
	require.NoError(t, err)
	require.Len(t, page.Items, 1)
	metrics, err := adapter.FetchContentAnalytics(t.Context(), "grant", ContentAnalyticsRequest{ExternalIDs: []string{page.Items[0].ProviderPostID}})
	require.NoError(t, err)
	require.Equal(t, AnalyticsValues{MetricViews: 12}, metrics)
}
