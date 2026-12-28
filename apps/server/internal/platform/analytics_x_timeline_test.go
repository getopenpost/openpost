package platform

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestXAnalyticsTimelineFiltersOwnershipAndRetainsQuotes(t *testing.T) {
	x := NewXAdapter("", "", "")
	defer close(x.cleanupDone)
	calls := 0
	x.httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		calls++
		require.Equal(t, "Bearer grant", r.Header.Get("Authorization"))
		require.Equal(t, "api.x.com", r.URL.Host)
		require.Equal(t, "/2/users/123/tweets", r.URL.Path)
		require.Equal(t, "5", r.URL.Query().Get("max_results"))
		require.Equal(t, "replies,retweets", r.URL.Query().Get("exclude"))
		require.Equal(t, "2026-01-03T08:22:05Z", r.URL.Query().Get("start_time"))
		require.Equal(t, "ABC", r.URL.Query().Get("pagination_token"))
		require.ElementsMatch(t, []string{"author_id", "created_at", "public_metrics", "referenced_tweets"}, strings.Split(r.URL.Query().Get("tweet.fields"), ","))
		require.False(t, r.URL.Query().Has("expansions"))
		return jsonResponse(r, `{"data":[
 {"id":"100","author_id":"123","created_at":"2026-01-04T10:00:00Z","text":"original","public_metrics":{"like_count":4}},
 {"id":"101","author_id":"999","created_at":"2026-01-04T10:00:00Z","text":"foreign","public_metrics":{"like_count":1200}},
 {"id":"102","author_id":"123","created_at":"2026-01-04T10:00:00Z","referenced_tweets":[{"id":"100","type":"retweeted"}],"public_metrics":{"like_count":1200}},
 {"id":"103","author_id":"123","created_at":"2026-01-04T10:00:00Z","referenced_tweets":[{"id":"101","type":"quoted"}],"public_metrics":{"like_count":0,"reply_count":7}},
 {"id":"104","author_id":"123","created_at":"2026-01-01T10:00:00Z","public_metrics":{"like_count":1200}}
 ],"meta":{"result_count":5,"next_token":"DEF"}}`), nil
	})}
	page, values, err := x.ListXAnalyticsPosts(t.Context(), "grant", NativePostRequest{AccountID: "123", PublishedAfter: time.Date(2026, 1, 3, 8, 22, 5, 0, time.UTC), Cursor: "ABC", PageSize: 100})
	require.NoError(t, err)
	require.Equal(t, 1, calls)
	require.Len(t, page.Items, 2)
	require.Equal(t, "100", page.Items[0].ProviderPostID)
	require.Equal(t, "103", page.Items[1].ProviderPostID)
	require.Equal(t, "https://x.com/i/web/status/103", page.Items[1].ExternalURL)
	require.Equal(t, NativePostPartial, page.Coverage)
	require.Equal(t, "DEF", page.NextCursor)
	require.Equal(t, map[string]AnalyticsValues{"100": {"likes": 4}, "103": {"likes": 0, "comments": 7}}, values)
}

func TestXAnalyticsTimelineDoesNotAdvanceOnUnverifiedPages(t *testing.T) {
	x := NewXAdapter("", "", "")
	defer close(x.cleanupDone)
	for _, raw := range []string{
		`{"meta":{"next_token":"ABC","result_count":0}}`,
		`{"meta":{"result_count":7},"data":[]}`,
		`{"meta":{"result_count":0},"errors":[{"title":"Partial response"}]}`,
		`{}`,
	} {
		x.httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			return jsonResponse(r, raw), nil
		})}
		page, values, err := x.ListXAnalyticsPosts(t.Context(), "grant", NativePostRequest{AccountID: "123", Cursor: "ABC"})
		require.Error(t, err)
		require.Empty(t, page.NextCursor)
		require.Empty(t, values)
	}
}

func TestXAnalyticsRefreshChecksIDAuthorAndRepost(t *testing.T) {
	x := NewXAdapter("", "", "")
	defer close(x.cleanupDone)
	for _, raw := range []string{
		`{"id":"100","author_id":"999","public_metrics":{"like_count":1000}}`,
		`{"id":"999","author_id":"123","public_metrics":{"like_count":1000}}`,
		`{"id":"100","author_id":"123","referenced_tweets":[{"id":"999","type":"retweeted"}],"public_metrics":{"like_count":1000}}`,
	} {
		x.httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			return jsonResponse(r, `{"data":`+raw+`}`), nil
		})}
		values, err := x.FetchXAnalyticsPost(t.Context(), "grant", "123", "100")
		require.Error(t, err)
		require.Empty(t, values)
	}
	x.httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		require.Equal(t, "/2/tweets/100", r.URL.Path)
		return jsonResponse(r, `{"data":{"id":"100","author_id":"123","public_metrics":{"like_count":5,"impression_count":77}}}`), nil
	})}
	values, err := x.FetchXAnalyticsPost(t.Context(), "grant", "123", "100")
	require.NoError(t, err)
	require.Equal(t, AnalyticsValues{"likes": 5, "impressions": 77}, values)
}
