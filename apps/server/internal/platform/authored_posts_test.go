package platform

import (
	"net/http"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func authoredFixture(t *testing.T, respond func(*http.Request) *http.Response) {
	t.Helper()
	ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		require.Equal(t, "GET", r.Method)
		require.Equal(t, "Bearer grant", r.Header.Get("Authorization"))
		require.False(t, r.URL.Query().Has("access_token"))
		return respond(r), nil
	})})
}

func TestAuthoredIdleCheckAndRecovery(t *testing.T) {
	for _, tc := range []struct {
		name                                       string
		adapter                                    any
		account, position, path, filter, empty, id string
	}{
		{"Bluesky", NewBlueskyAdapter("https://pds.example"), "did:plc:a", "3mfyi6cjm2227", "/xrpc/com.atproto.repo.listRecords", "repo", `{"records":[{"uri":"at://did:plc:a/app.bsky.feed.post/3mfyi6cjm2227","value":{"text":"old","createdAt":"2026-03-01T10:00:00Z"}}]}`, "at://did:plc:a/app.bsky.feed.post/3mfyi6cjm2227"},
		{"Mastodon", NewMastodonAdapter("", "", "", "https://social.example"), "42", "100", "/api/v1/accounts/42/statuses", "min_id", "[]", "100"},
		{"Pixelfed", NewPixelfedAdapter("", "", "", "https://social.example"), "42", "100", "/api/v1/accounts/42/statuses", "min_id", "[]", "100"},
		{"X", NewXAdapter("", "", ""), "42", "100", "/2/users/42/tweets", "since_id", `{"meta":{"result_count":0}}`, "100"},
		{"Instagram", NewInstagramAdapter("", "", ""), "42", "1772359200:100", "/v25.0/42/media", "since", `{"data":[]}`, "100"},
		{"Instagram Login", NewInstagramLoginAdapter("", "", ""), "42", "1772359200:100", "/v25.0/42/media", "since", `{"data":[]}`, "100"},
		{"Facebook", NewFacebookAdapter("", "", ""), "42", "1772359200:42_100", "/v25.0/42/posts", "since", `{"data":[]}`, "42_100"},
		{"Threads", NewThreadsAdapter("", "", ""), "42", "1772359200:100", "/v1.0/42/threads", "since", `{"data":[]}`, "100"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			reader, ok := tc.adapter.(AuthoredPostReader)
			require.True(t, ok, "adapter has no authored reader")
			require.True(t, reader.AuthoredPostSupport().Supported)
			input := AuthoredPostRequest{AccountID: tc.account, Position: tc.position}
			calls, status := 0, 200
			authoredFixture(t, func(r *http.Request) *http.Response {
				calls++
				if status == 404 {
					return jsonResponseWithStatus(r, status, `{"error":"NotFound"}`)
				}
				require.Equal(t, tc.path, r.URL.Path)
				q := r.URL.Query()
				switch tc.name {
				case "Bluesky":
					require.Equal(t, "pds.example", r.URL.Host)
					require.Equal(t, tc.account, q.Get(tc.filter))
					require.Equal(t, "app.bsky.feed.post", q.Get("collection"))
				case "Threads", "Instagram", "Instagram Login", "Facebook":
					require.Equal(t, "1772359200", q.Get(tc.filter))
				default:
					require.Equal(t, tc.position, q.Get(tc.filter))
				}
				if tc.name == "X" {
					require.Equal(t, "5", q.Get("max_results"))
					require.Equal(t, "replies,retweets", q.Get("exclude"))
					require.False(t, q.Has("expansions"))
				}
				resp := jsonResponseWithStatus(r, status, tc.empty)
				resp.Header.Set("Retry-After", "37")
				return resp
			})
			page, err := reader.ListAuthoredPosts(t.Context(), "grant", input)
			require.NoError(t, err)
			require.Equal(t, 1, calls)
			require.Empty(t, page.Posts)
			require.False(t, page.More)
			require.Equal(t, tc.position, page.Next)
			require.Zero(t, page.BilledPosts+page.BilledUsers+page.BilledMedia)
			status = 429
			_, err = reader.ListAuthoredPosts(t.Context(), "grant", input)
			var unavailable *NativePostError
			require.ErrorAs(t, err, &unavailable)
			require.Equal(t, NativePostRateLimited, unavailable.Status)
			require.Equal(t, 37*time.Second, unavailable.RetryAfter)
			status = 403
			_, err = reader.ListAuthoredPosts(t.Context(), "grant", input)
			require.ErrorAs(t, err, &unavailable)
			require.Equal(t, NativePostPermissionRequired, unavailable.Status)
			status = 404
			_, err = reader.ReadAuthoredThread(t.Context(), "grant", input, tc.id)
			require.ErrorIs(t, err, ErrAuthoredPostGone)
			require.Equal(t, 4, calls)
		})
	}
}
