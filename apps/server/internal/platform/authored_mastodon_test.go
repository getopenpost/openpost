package platform

import (
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestAuthoredFediverseThread(t *testing.T) {
	const root = `{"id":"100","account":{"id":"42"},"visibility":"public","created_at":"2026-03-01T10:00:00Z","edited_at":"2026-03-01T10:05:00Z","content":"<p>é <a href=\"https://example.org/long\">ex…</a><br/>Hi <a href=\"https://else.example/@jo\">@<span>jo</span></a></p><p>Bye &amp; bye</p>","spoiler_text":"waves","sensitive":true,"mentions":[{"id":"8","username":"jo","acct":"jo@else.example","url":"https://else.example/@jo"}],"media_attachments":[{"id":"71","type":"image","url":"https://files.example/1","description":"shore"},{"type":"gifv","preview_url":"https://files.example/thumb"}]}`
	for name, adapter := range map[string]AuthoredPostReader{
		"mastodon": NewMastodonAdapter("", "", "", "https://social.example"),
		"pixelfed": NewPixelfedAdapter("", "", "", "https://social.example"),
	} {
		t.Run(name, func(t *testing.T) {
			calls := 0
			authoredFixture(t, func(r *http.Request) *http.Response {
				calls++
				require.Equal(t, "social.example", r.URL.Host)
				switch r.URL.Path {
				case "/api/v1/accounts/42/statuses":
					require.Equal(t, "99", r.URL.Query().Get("min_id"))
					return jsonResponse(r, `[{"id":"101","account":{"id":"42"},"created_at":"2026-03-01T10:01:00Z","visibility":"private","quote":{"state":"accepted"},"poll":{"id":"3"}},`+root+`]`)
				case "/api/v1/statuses/100":
					return jsonResponse(r, root)
				default:
					require.Equal(t, "/api/v1/statuses/100/context", r.URL.Path)
					return jsonResponse(r, `{"descendants":[
 {"id":"104","account":{"id":"42"},"created_at":"2026-03-01T10:04:00Z","in_reply_to_id":"103","in_reply_to_account_id":"42","content":"last"},
 {"id":"103","account":{"id":"42"},"created_at":"2026-03-01T10:03:00Z","in_reply_to_id":"100","in_reply_to_account_id":"42","visibility":"unlisted","content":"second"},
 {"id":"102","account":{"id":"42"},"in_reply_to_id":"101","in_reply_to_account_id":"7"},
 {"id":"101","account":{"id":"7"},"in_reply_to_id":"100","in_reply_to_account_id":"42"}]}`)
				}
			})
			input := AuthoredPostRequest{AccountID: "42", Position: "99"}
			list, err := adapter.ListAuthoredPosts(t.Context(), "grant", input)
			require.NoError(t, err)
			require.Equal(t, "101", list.Next)
			require.Len(t, list.Posts, 2)
			require.Equal(t, AuthoredLimited, list.Posts[1].Audience)
			require.True(t, list.Posts[1].HasPoll)
			require.Equal(t, AuthoredQuote, list.Posts[1].Kind)
			page, err := adapter.ReadAuthoredThread(t.Context(), "grant", input, "100")
			require.NoError(t, err)
			require.Equal(t, 3, calls)
			require.Len(t, page.Posts, 3)
			p := page.Posts[0]
			require.Equal(t, NativePostPublishedIdentity(name, "100"), p.ID)
			require.Equal(t, AuthoredPublic, p.Audience)
			require.True(t, p.EditedAt.After(p.CreatedAt))
			require.Equal(t, "é https://example.org/long\nHi @jo\n\nBye & bye", p.Text)
			require.Equal(t, "waves", p.ContentWarning)
			require.True(t, p.Sensitive)
			require.Len(t, p.Mentions, 1)
			m := p.Mentions[0]
			require.Equal(t, "@jo", p.Text[m.Start:m.End])
			require.Equal(t, "jo@else.example", m.Handle)
			require.Len(t, p.Media, 2)
			require.Equal(t, "shore", p.Media[0].AltText)
			require.Equal(t, "71", p.Media[0].ID)
			require.Equal(t, AuthoredGIF, p.Media[1].Kind)
			require.Empty(t, p.Media[1].URL)
			require.Equal(t, "103", page.Posts[1].ID)
			require.Equal(t, AuthoredUnlisted, page.Posts[1].Audience)
			require.Equal(t, "104", page.Posts[2].ID)
			require.Equal(t, AuthoredAudienceUnknown, page.Posts[2].Audience)
		})
	}
}

func TestAuthoredMastodonMovesPastALongThread(t *testing.T) {
	adapter := NewMastodonAdapter("", "", "", "https://social.example")
	var parts []string
	for id := 120; id > 100; id-- {
		parts = append(parts, fmt.Sprintf(`{"id":"%d","account":{"id":"42"},"created_at":"2026-03-01T10:00:00Z","in_reply_to_id":"%d","in_reply_to_account_id":"42","content":"part"}`, id, id-1))
	}
	authoredFixture(t, func(r *http.Request) *http.Response {
		if r.URL.Query().Get("min_id") == "100" {
			return jsonResponse(r, "["+strings.Join(parts, ",")+"]")
		}
		require.Equal(t, "120", r.URL.Query().Get("min_id"))
		return jsonResponse(r, `[{"id":"121","account":{"id":"42"},"created_at":"2026-03-01T11:00:00Z","content":"next post"}]`)
	})
	input := AuthoredPostRequest{AccountID: "42", Position: "100"}
	page, err := adapter.ListAuthoredPosts(t.Context(), "grant", input)
	require.NoError(t, err)
	require.Empty(t, page.Posts)
	require.True(t, page.More)
	input.Position = page.Next
	page, err = adapter.ListAuthoredPosts(t.Context(), "grant", input)
	require.NoError(t, err)
	require.Len(t, page.Posts, 1)
	require.Equal(t, "next post", page.Posts[0].Text)
	require.Equal(t, "121", page.Next)
	require.False(t, page.More)
}

func TestAuthoredStatusWithUnreadableTextDoesNotHideTheOthers(t *testing.T) {
	adapter := NewMastodonAdapter("", "", "", "https://social.example")
	tangled := strings.Repeat("<div>", 200_000)
	authoredFixture(t, func(r *http.Request) *http.Response {
		return jsonResponse(r, `[
 {"id":"102","account":{"id":"42"},"created_at":"2026-03-01T10:01:00Z","content":"readable"},
 {"id":"101","account":{"id":"42"},"created_at":"2026-03-01T10:00:00Z","content":"`+tangled+`"}]`)
	})
	page, err := adapter.ListAuthoredPosts(t.Context(), "grant", AuthoredPostRequest{AccountID: "42", Position: "100"})
	require.NoError(t, err)
	require.Len(t, page.Posts, 2)
	require.NotEmpty(t, page.Posts[0].OtherParts)
	require.Equal(t, "readable", page.Posts[1].Text)
}
