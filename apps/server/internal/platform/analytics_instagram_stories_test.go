package platform

import (
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestInstagramStoryAnalyticsDoesNotImportContent(t *testing.T) {
	adapter := NewInstagramAdapter("", "", "")
	const fullGrant = "instagram_basic pages_read_engagement instagram_manage_insights"
	require.True(t, adapter.CanReadActiveStories(fullGrant))
	require.False(t, NewInstagramLoginAdapter("", "", "").CanReadActiveStories(fullGrant))
	require.False(t, adapter.CanReadActiveStories("instagram_basic instagram_manage_insights"))
	require.False(t, adapter.CanReadActiveStories("instagram_basic pages_read_engagement"))

	calls := 0
	original := httpClient
	t.Cleanup(func() { httpClient = original })
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		calls++
		require.Equal(t, "graph.facebook.com", req.URL.Host)
		require.Equal(t, "Bearer secret", req.Header.Get("Authorization"))
		require.NotContains(t, req.URL.String(), "secret")
		q := req.URL.Query()
		switch calls {
		case 1:
			require.True(t, strings.HasSuffix(req.URL.Path, "/101/stories"))
			require.ElementsMatch(t, []string{"id", "timestamp", "owner"}, strings.Split(q.Get("fields"), ","))
			require.Equal(t, "first", q.Get("after"))
			require.False(t, q.Has("since"))
			require.Equal(t, "10", q.Get("limit"))
			body := `{"data":[
  {"id":"123","timestamp":"2026-03-19T15:00:00+0000","owner":{"id":"101"},"caption":"secret text","permalink":"https://www.instagram.com/stories/me/123/"},
  {"id":"124","timestamp":"2026-03-19T16:00:00+0000","owner":{"id":"102"}},
  {"id":"125","timestamp":"2026-03-19T16:00:00+0000"},
  {"id":"126","timestamp":"2026-03-19T13:00:00+0000","owner":{"id":"101"}}],
  "paging":{"next":"https://graph.facebook.com/v27.0/101/stories?after=second&access_token=secret","cursors":{"after":"second"}}}`
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body)), Request: req}, nil
		default:
			require.True(t, strings.HasSuffix(req.URL.Path, "/101/media"))
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"data":[]}`)), Request: req}, nil
		}
	})}
	page, err := adapter.ListActiveStories(t.Context(), "secret", NativePostRequest{AccountID: "101", Cursor: "first", PageSize: 10, PublishedAfter: time.Date(2026, 3, 19, 14, 0, 0, 0, time.UTC)})
	require.NoError(t, err)
	require.Equal(t, "second", page.NextCursor)
	require.Len(t, page.Items, 1)
	item := page.Items[0]
	require.True(t, item.IsStory)
	require.Equal(t, "123", item.ProviderPostID)
	require.Empty(t, item.ExternalURL)
	require.Empty(t, item.Text)
	require.Empty(t, item.Title)
	require.Equal(t, time.Date(2026, 3, 19, 15, 0, 0, 0, time.UTC), item.PublishedAt)
	ordinary, err := adapter.ListNativePosts(t.Context(), "secret", NativePostRequest{AccountID: "101"})
	require.NoError(t, err)
	require.Empty(t, ordinary.Items)
	require.Equal(t, 2, calls)
}

func TestInstagramStoryInsights(t *testing.T) {
	adapter := NewInstagramAdapter("", "", "")
	original := httpClient
	t.Cleanup(func() { httpClient = original })
	calls := 0
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		calls++
		require.True(t, strings.HasSuffix(req.URL.Path, "/123/insights"), "story should skip feed measurements, got %s", req.URL.Path)
		require.ElementsMatch(t, []string{"views", "reach", "replies", "shares"}, strings.Split(req.URL.Query().Get("metric"), ","))
		require.Equal(t, "Bearer secret", req.Header.Get("Authorization"))
		code := 400
		body := ""
		switch calls {
		case 1:
			code = 200
			body = `{"data":[{"name":"reach","values":[{"value":12}]},{"name":"views","values":[{"value":16}]},{"name":"shares","values":[{"value":0}]},{"name":"replies","values":[{"value":-1}]}]}`
		case 2:
			body = `{"error":{"code":10,"message":"(#10) Not enough viewers for the media to show insights"}}`
		case 3:
			body = `{"error":{"code":10,"message":"Insufficient permissions to access this resource"}}`
		case 4:
			body = `{"error":{"code":100,"error_subcode":33,"message":"Unsupported get request"}}`
		}
		return &http.Response{StatusCode: code, Body: io.NopCloser(strings.NewReader(body)), Request: req}, nil
	})}
	req := ContentAnalyticsRequest{Profile: "story", ExternalIDs: []string{"123"}}
	read := func() (AnalyticsValues, error) { return adapter.FetchContentAnalytics(t.Context(), "secret", req) }
	metrics, err := read()
	require.NoError(t, err)
	require.Equal(t, AnalyticsValues{MetricReach: 12, MetricViews: 16, MetricShares: 0}, metrics)
	metrics, err = read()
	require.NoError(t, err)
	require.Empty(t, metrics)
	_, err = read()
	var denied *HTTPError
	require.ErrorAs(t, err, &denied)
	require.Equal(t, http.StatusForbidden, denied.StatusCode)
	_, err = read()
	var expired *AnalyticsError
	require.ErrorAs(t, err, &expired)
	require.Equal(t, AnalyticsStatusNotFound, expired.Status)
	require.Empty(t, expired.UnavailableExternalID, "an archived Story does not prove a deleted post")
	require.Equal(t, 4, calls)
}
