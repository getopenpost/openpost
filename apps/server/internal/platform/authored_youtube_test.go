package platform

import (
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestAuthoredYouTubeFeed(t *testing.T) {
	status := 200
	feed := `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
 <id>yt:channel:UC42</id><title>Owner</title><published>2020-01-01T00:00:00+00:00</published>
 <entry><id>yt:video:vid_3</id><yt:videoId>vid_3</yt:videoId><title>Third &amp; last</title><published>2026-03-01T10:03:00+00:00</published><updated>2026-03-01T11:00:00+00:00</updated></entry>
 <entry><id>yt:playlist:x</id><title>Odd</title><published>2026-03-01T10:02:30+00:00</published></entry>
 <entry><id>yt:video:vid-2</id><title>Second</title><published>2026-03-01T10:03:00+00:00</published></entry>
 <entry><id>yt:video:vid-1</id><title>Known</title><published>2026-03-01T10:00:00+00:00</published></entry>
</feed>`
	ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		require.Equal(t, "https://www.youtube.com/feeds/videos.xml?channel_id=UC42", r.URL.String())
		require.Empty(t, r.Header.Get("Authorization"), "the public feed gets no credential")
		return &http.Response{StatusCode: status, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(feed)), Request: r}, nil
	})})
	adapter := NewYouTubeAdapter("", "", "")
	input := AuthoredPostRequest{AccountID: "UC42", Position: "1772359200:vid-1"}
	page, err := adapter.ListAuthoredPosts(t.Context(), "grant", input)
	require.NoError(t, err)
	require.Equal(t, []string{"vid-2", "vid_3"}, authoredIDs(page))
	require.Equal(t, "Third & last", page.Posts[1].Text)
	input.Position = page.Next
	page, err = adapter.ListAuthoredPosts(t.Context(), "grant", input)
	require.NoError(t, err)
	require.Empty(t, page.Posts)
	require.Equal(t, input.Position, page.Next)

	status = 403
	_, err = adapter.ListAuthoredPosts(t.Context(), "grant", input)
	var failure *NativePostError
	require.ErrorAs(t, err, &failure)
	require.Equal(t, NativePostFailed, failure.Status, "a feed that refuses is no reason to reconnect")
}

func TestAuthoredYouTubeVideoProvesItsAudience(t *testing.T) {
	for privacy, want := range map[string]AuthoredAudience{"public": AuthoredPublic, "unlisted": AuthoredUnlisted, "private": AuthoredLimited, "new": AuthoredAudienceUnknown} {
		calls := 0
		authoredFixture(t, func(r *http.Request) *http.Response {
			calls++
			require.Equal(t, "/youtube/v3/videos", r.URL.Path)
			require.Equal(t, "snippet,status", r.URL.Query().Get("part"))
			require.Equal(t, "vid-2", r.URL.Query().Get("id"))
			return jsonResponse(r, `{"items":[{"id":"vid-2","snippet":{"channelId":"UC42","title":"New title","publishedAt":"2026-03-01T10:03:00Z"},"status":{"privacyStatus":"`+privacy+`","uploadStatus":"processed"}}]}`)
		})
		page, err := NewYouTubeAdapter("", "", "").ReadAuthoredThread(t.Context(), "grant", AuthoredPostRequest{AccountID: "UC42"}, "vid-2")
		require.NoError(t, err)
		require.Equal(t, 1, calls)
		p := page.Posts[0]
		require.Equal(t, want, p.Audience)
		require.Equal(t, "New title", p.Text)
		require.Equal(t, "https://www.youtube.com/watch?v=vid-2", p.LinkURL)
		require.Empty(t, p.Media)
	}
	authoredFixture(t, func(r *http.Request) *http.Response { return jsonResponse(r, `{"items":[]}`) })
	_, err := NewYouTubeAdapter("", "", "").ReadAuthoredThread(t.Context(), "grant", AuthoredPostRequest{AccountID: "UC42"}, "vid-2")
	require.ErrorIs(t, err, ErrAuthoredPostGone)
}
