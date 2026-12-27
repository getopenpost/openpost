package platform

import (
	"net/http"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestCommunityAccountAnalytics(t *testing.T) {
	const instance = "https://home.example"
	lemmy, piefed := NewLemmyAdapter(instance), NewPieFedAdapter(instance)
	const noCounts = `{"my_user":{"local_user_view":{"person":{"id":6}}}}`
	for _, tt := range []struct {
		name    string
		adapter AnalyticsAdapter
		api     string
		site    string
		user    string
		want    AnalyticsValues
		fail    AnalyticsStatus
	}{
		{
			name: "PieFed authenticated totals", adapter: piefed, api: "/api/alpha",
			site: `{"my_user":{"local_user_view":{"person":{"id":6},"counts":{"person_id":6,"post_count":23,"comment_count":11,"follower_count":0,"following_count":8}}}}`,
			want: AnalyticsValues{MetricPosts: 23, "authored_comments": 11, MetricFollowers: 0, MetricFollowing: 8},
		},
		{
			name: "Lemmy authenticated totals", adapter: lemmy, api: "/api/v3",
			site: `{"my_user":{"local_user_view":{"person":{"id":6},"counts":{"person_id":6,"post_count":0,"comment_count":9}},"follows":[{"community":{"id":74}}]}}`,
			want: AnalyticsValues{MetricPosts: 0, "authored_comments": 9},
		},
		{
			name: "PieFed person fallback preserves omissions", adapter: piefed, api: "/api/alpha",
			site: noCounts,
			user: `{"person_view":{"person":{"id":6},"counts":{"person_id":6,"post_count":0,"follower_count":18,"following_count":null}},"comments":[],"posts":[]}`,
			want: AnalyticsValues{MetricPosts: 0, MetricFollowers: 18},
		},
		{
			name: "Lemmy missing session", adapter: lemmy, api: "/api/v3",
			site: `{"my_user":null}`, fail: AnalyticsStatusPermissionRequired,
		},
		{
			name: "PieFed different session", adapter: piefed, api: "/api/alpha",
			site: `{"my_user":{"local_user_view":{"person":{"id":8},"counts":{"person_id":8,"post_count":5}}}}`, fail: AnalyticsStatusFailed,
		},
		{
			name: "PieFed foreign counts", adapter: piefed, api: "/api/alpha",
			site: `{"my_user":{"local_user_view":{"person":{"id":6},"counts":{"person_id":8,"post_count":5}}}}`, fail: AnalyticsStatusFailed,
		},
		{
			name: "Lemmy different person in fallback", adapter: lemmy, api: "/api/v3",
			site: noCounts,
			user: `{"person_view":{"person":{"id":8},"counts":{"person_id":8,"post_count":5}}}`, fail: AnalyticsStatusFailed,
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			original := httpClient
			t.Cleanup(func() { httpClient = original })
			var paths []string
			httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
				require.Equal(t, http.MethodGet, r.Method)
				require.Equal(t, "Bearer jwt", r.Header.Get("Authorization"))
				paths = append(paths, r.URL.Path)
				if r.URL.Path == tt.api+"/site" {
					return jsonResponse(r, tt.site), nil
				}
				require.Equal(t, "6", r.URL.Query().Get("person_id"))
				return jsonResponse(r, tt.user), nil
			})}
			values, err := tt.adapter.FetchAccountAnalytics(t.Context(), "jwt", AccountAnalyticsRequest{AccountID: "6"})
			wantPaths := []string{tt.api + "/site"}
			if tt.user != "" {
				wantPaths = append(wantPaths, tt.api+"/user")
			}
			require.Equal(t, wantPaths, paths)
			if tt.fail != "" {
				var failure *AnalyticsError
				require.ErrorAs(t, err, &failure)
				require.Equal(t, tt.fail, failure.Status)
			} else {
				require.NoError(t, err)
			}
			require.Equal(t, tt.want, values)
		})
	}
}

func TestCommunityContentAnalyticsChecksOwnership(t *testing.T) {
	const instance = "https://home.example"
	for _, tt := range []struct {
		name     string
		reader   AnalyticsAdapter
		response string
	}{
		{"Lemmy foreign counters", NewLemmyAdapter(instance), `{"post_view":{"post":{"id":12,"creator_id":6},"creator":{"id":6},"counts":{"post_id":33,"upvotes":9}}}`},
		{"Lemmy foreign author", NewLemmyAdapter(instance), `{"post_view":{"post":{"id":12,"creator_id":7},"creator":{"id":6},"counts":{"post_id":12,"comments":13}}}`},
		{"PieFed foreign author", NewPieFedAdapter(instance), `{"post_view":{"post":{"id":12,"user_id":7},"creator":{"id":6},"counts":{"post_id":12,"comments":13}}}`},
		{"PieFed foreign profile", NewPieFedAdapter(instance), `{"post_view":{"post":{"id":12,"user_id":6},"creator":{"id":7},"counts":{"post_id":12,"comments":13}}}`},
	} {
		t.Run(tt.name, func(t *testing.T) {
			original := httpClient
			t.Cleanup(func() { httpClient = original })
			var calls int
			httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
				calls++
				return jsonResponse(r, tt.response), nil
			})}
			values, err := tt.reader.FetchContentAnalytics(t.Context(), "jwt", ContentAnalyticsRequest{AccountID: "6", ExternalIDs: []string{"12"}})
			require.Equal(t, 1, calls)
			var failure *AnalyticsError
			require.ErrorAs(t, err, &failure)
			require.Equal(t, AnalyticsStatusFailed, failure.Status)
			require.Empty(t, failure.UnavailableExternalID)
			require.Empty(t, values)
		})
	}
}
