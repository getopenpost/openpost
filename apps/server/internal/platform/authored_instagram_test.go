package platform

import (
	"net/http"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func authoredIDs(page AuthoredPostPage) []string {
	ids := make([]string, 0, len(page.Posts))
	for _, post := range page.Posts {
		ids = append(ids, post.ID)
	}
	return ids
}

func TestAuthoredInstagramListForBothLogins(t *testing.T) {
	for host, adapter := range map[string]*InstagramAdapter{
		"graph.facebook.com":  NewInstagramAdapter("", "", ""),
		"graph.instagram.com": NewInstagramLoginAdapter("", "", ""),
	} {
		t.Run(host, func(t *testing.T) {
			owner := "42"
			if host == "graph.instagram.com" {
				owner = "9000"
			}
			authoredFixture(t, func(r *http.Request) *http.Response {
				q := r.URL.Query()
				require.Equal(t, host, r.URL.Host)
				require.Equal(t, "/v25.0/42/media", r.URL.Path)
				require.Contains(t, q.Get("fields"), "owner")
				require.Equal(t, "1772359200", q.Get("since"))
				if q.Get("after") == "" {
					return jsonResponse(r, `{"data":[
						{"id":"107","owner":{"id":"`+owner+`"},"media_product_type":"STORY","timestamp":"2026-03-01T10:05:00+0000"},
						{"id":"106","username":"somebody","caption":"Together","media_product_type":"FEED","timestamp":"2026-03-01T10:04:00+0000"},
						{"id":"105","owner":{"id":"`+owner+`"},"caption":"No time","media_product_type":"FEED"},
						{"id":"104","owner":{"id":"`+owner+`"},"caption":"Second","media_product_type":"REELS","timestamp":"2026-03-01T10:03:00+0000"}],
						"paging":{"next":"https://`+host+`/v25.0/42/media?fields=owner&since=1772359200&after=p2&access_token=secret"}}`)
				}
				return jsonResponse(r, `{"data":[
					{"id":"103","owner":{"id":"`+owner+`"},"caption":"First","media_product_type":"FEED","timestamp":"2026-03-01T10:03:00+0000"},
					{"id":"100","owner":{"id":"`+owner+`"},"caption":"Known","media_product_type":"FEED","timestamp":"2026-03-01T10:00:00+0000"},
					{"id":"99","owner":{"id":"`+owner+`"},"caption":"Older, same second","media_product_type":"FEED","timestamp":"2026-03-01T10:00:00+0000"}]}`)
			})
			input := AuthoredPostRequest{AccountID: "42", AccountHandle: "owner", Position: "1772359200:100"}
			page, err := adapter.ListAuthoredPosts(t.Context(), "grant", input)
			require.NoError(t, err)
			require.Equal(t, []string{"103", "104", "106"}, authoredIDs(page))
			require.Equal(t, AuthoredOriginal, page.Posts[0].Kind)
			require.Equal(t, AuthoredRepost, page.Posts[2].Kind, "a collaboration somebody else started")
			require.Equal(t, "1772359500:107", page.Next)
		})
	}
}

func TestAuthoredInstagramCarouselKeepsEveryFile(t *testing.T) {
	adapter := NewInstagramAdapter("", "", "")
	require.Equal(t, []string{"instagram_basic"}, adapter.AuthoredPostSupport().RequiredScopes)
	require.Equal(t, []string{"instagram_business_basic"}, NewInstagramLoginAdapter("", "", "").AuthoredPostSupport().RequiredScopes)
	answer := `{"id":"100","owner":{"id":"42"},"caption":"Opening day with @jo.","permalink":"https://www.instagram.com/p/AbC/","media_product_type":"FEED","media_type":"CAROUSEL_ALBUM","timestamp":"2026-03-01T10:03:00+0000",
		"children":{"data":[{"id":"201","media_type":"IMAGE","media_url":"https://media.example/1","alt_text":"An oven"},{"id":"202","media_type":"VIDEO"}]}}`
	status := 200
	authoredFixture(t, func(r *http.Request) *http.Response {
		require.Equal(t, "/v25.0/100", r.URL.Path)
		require.Contains(t, r.URL.Query().Get("fields"), "children{id,media_type,media_url,alt_text}")
		return jsonResponseWithStatus(r, status, answer)
	})
	page, err := adapter.ReadAuthoredThread(t.Context(), "grant", AuthoredPostRequest{AccountID: "42"}, "100")
	require.NoError(t, err)
	require.Len(t, page.Posts, 1)
	p := page.Posts[0]
	require.Equal(t, AuthoredOriginal, p.Kind)
	require.Equal(t, AuthoredAudienceUnknown, p.Audience)
	require.Equal(t, time.Date(2026, 3, 1, 10, 3, 0, 0, time.UTC), p.CreatedAt)
	require.Equal(t, []AuthoredMention{{Start: 17, End: 20, Handle: "jo"}}, p.Mentions)
	require.Equal(t, []AuthoredMedia{
		{Kind: AuthoredImage, ID: "201", URL: "https://media.example/1", AltText: "An oven"},
		{Kind: AuthoredVideo, ID: "202"},
	}, p.Media, "Meta keeps videos with licensed audio")

	status, answer = 400, `{"error":{"code":100,"error_subcode":33,"message":"Unsupported get request"}}`
	_, err = adapter.ReadAuthoredThread(t.Context(), "grant", AuthoredPostRequest{AccountID: "42"}, "100")
	require.ErrorIs(t, err, ErrAuthoredPostGone)
}
