package platform

import (
	"net/http"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestAuthoredThreadsPostWithOwnedReplies(t *testing.T) {
	adapter := NewThreadsAdapter("", "", "")
	input := AuthoredPostRequest{AccountID: "42", Position: "1772359200:99"}
	calls := 0
	authoredFixture(t, func(r *http.Request) *http.Response {
		calls++
		q := r.URL.Query()
		require.Equal(t, "graph.threads.net", r.URL.Host)
		switch r.URL.Path {
		case "/v1.0/42/threads":
			require.Equal(t, "1772359200", q.Get("since"))
			return jsonResponse(r, `{"data":[{"id":"101","owner":{"id":"7"},"text":"somebody else","timestamp":"2026-03-01T10:01:00+0000"},{"id":"102","owner":{"id":"42"},"text":"odd"},{"id":"100","owner":{"id":"42"},"text":"before edit","timestamp":"2026-03-01T10:01:00+0000"},{"id":"99","owner":{"id":"42"},"text":"known","timestamp":"2026-03-01T10:00:00+0000"}]}`)
		case "/v1.0/100":
			require.Contains(t, q.Get("fields"), "text_attachment")
			require.Contains(t, q.Get("fields"), "alt_text")
			return jsonResponse(r, `{"id":"100","owner":{"id":"42"},"username":"owner","text":"edited @jo","text_attachment":{"plaintext":"More\ntext","link_attachment_url":"https://example.org/details"},"media_type":"CAROUSEL_ALBUM","children":{"data":[{"id":"201","media_type":"IMAGE","media_url":"https://media.example/1","alt_text":"snow"},{"media_type":"VIDEO","media_url":"https://media.example/2","is_spoiler_media":true}]},"timestamp":"2026-03-01T10:01:00+0000"}`)
		case "/v1.0/100/conversation":
			require.Contains(t, q.Get("fields"), "is_reply_owned_by_me")
			return jsonResponse(r, `{"data":[
 {"id":"101","root_post":{"id":"100"},"replied_to":{"id":"100"},"username":"owner","is_reply_owned_by_me":false},
 {"id":"102","root_post":{"id":"100"},"replied_to":{"id":"101"},"is_reply_owned_by_me":true},
 {"id":"103","root_post":{"id":"100"},"replied_to":{"id":"100"},"is_reply_owned_by_me":true,"timestamp":"2026-03-01T10:04:00+0000"}]}`)
		default:
			require.Equal(t, "/v1.0/103", r.URL.Path)
			return jsonResponse(r, `{"id":"103","media_type":"TEXT_POST","text":"second","text_entities":[{"entity_type":"SPOILER"}],"poll_attachment":{"option_a":"one"},"timestamp":"2026-03-01T10:04:00+0000"}`)
		}
	})
	list, err := adapter.ListAuthoredPosts(t.Context(), "grant", input)
	require.NoError(t, err)
	require.Len(t, list.Posts, 1)
	require.Equal(t, "1772359260:101", list.Next)
	page, err := adapter.ReadAuthoredThread(t.Context(), "grant", input, "100")
	require.NoError(t, err)
	require.Equal(t, 4, calls)
	require.Len(t, page.Posts, 2)
	p := page.Posts[0]
	require.Equal(t, NativePostPublishedIdentity("threads", "100"), p.ID)
	require.Equal(t, AuthoredAudienceUnknown, p.Audience)
	require.Equal(t, "edited @jo\n\nMore\ntext", p.Text)
	require.Equal(t, "https://example.org/details", p.LinkURL)
	require.Equal(t, []AuthoredMention{{Start: 7, End: 10, Handle: "jo"}}, p.Mentions)
	require.True(t, p.Sensitive)
	require.Len(t, p.Media, 2)
	require.Equal(t, "snow", p.Media[0].AltText)
	require.Equal(t, "201", p.Media[0].ID)
	require.Equal(t, AuthoredVideo, p.Media[1].Kind)
	require.Equal(t, "103", page.Posts[1].ID)
	require.True(t, page.Posts[1].HasPoll)
	require.True(t, page.Posts[1].Sensitive)
}

func TestAuthoredThreadsGhostAndUnknownAudience(t *testing.T) {
	adapter := NewThreadsAdapter("", "", "")
	support := adapter.AuthoredPostSupport()
	require.True(t, support.AudienceUnknown)
	require.False(t, support.NeedsReview)
	require.NotEmpty(t, support.Note)
	authoredFixture(t, func(r *http.Request) *http.Response {
		return jsonResponse(r, `{"data":[
 {"id":"102","owner":{"id":"42"},"ghost_post_status":"ACTIVE","timestamp":"2026-03-01T10:01:00Z"},
 {"id":"101","owner":{"id":"42"},"is_quote_post":true,"timestamp":"2026-03-01T10:00:00Z"}]}`)
	})
	page, err := adapter.ListAuthoredPosts(t.Context(), "grant", AuthoredPostRequest{AccountID: "42"})
	require.NoError(t, err)
	require.Len(t, page.Posts, 2)
	require.Equal(t, AuthoredQuote, page.Posts[0].Kind)
	require.Equal(t, AuthoredAudienceUnknown, page.Posts[0].Audience)
	require.Equal(t, AuthoredLimited, page.Posts[1].Audience)
}
