package platform

import (
	"errors"
	"fmt"
	"net/http"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestAuthoredXEditsAndCharges(t *testing.T) {
	adapter := NewXAdapter("", "", "")
	input := AuthoredPostRequest{AccountID: "42", Position: "99", MaxPosts: 11}
	const post = `{"author_id":"42","id":"102","edit_history_tweet_ids":["100","102"],"created_at":"2026-03-01T10:01:00Z","conversation_id":"100","text":"short","note_tweet":{"text":"🌊 &amp; https://t.co/a @jo\nmore https://t.co/b","entities":{"urls":[{"start":8,"end":22,"url":"https://t.co/a","expanded_url":"https://example.org/long"},{"start":32,"end":46,"url":"https://t.co/b","expanded_url":"https://x.com/owner/status/102/photo/1","media_key":"3_5"}],"mentions":[{"start":23,"end":26,"username":"jo","id":"8"}]}},"attachments":{"media_keys":["3_5","3_6"]}}`
	calls := 0
	authoredFixture(t, func(r *http.Request) *http.Response {
		calls++
		q := r.URL.Query()
		require.Equal(t, "api.x.com", r.URL.Host)
		switch r.URL.Path {
		case "/2/users/42/tweets":
			require.False(t, q.Has("expansions"))
			require.Contains(t, q.Get("tweet.fields"), "note_tweet")
			return jsonResponse(r, `{"data":[`+post+`],"meta":{"result_count":1}}`)
		case "/2/tweets/100":
			require.Contains(t, q.Get("user.fields"), "protected")
			require.Contains(t, q.Get("media.fields"), "variants")
			return jsonResponse(r, `{"data":`+post+`,"includes":{"users":[{"id":"42","username":"owner","protected":false}],"media":[{"media_key":"3_6","type":"photo","url":"https://img.example/2","alt_text":"forest"},{"media_key":"3_5","type":"photo","url":"https://img.example/1","alt_text":"trees"}]}}`)
		default:
			require.Equal(t, "/2/tweets/search/recent", r.URL.Path)
			require.Contains(t, q.Get("query"), "conversation_id:100")
			require.Contains(t, q.Get("query"), "from:owner")
			require.Equal(t, "10", q.Get("max_results"))
			require.Equal(t, "attachments.media_keys", q.Get("expansions"))
			return jsonResponse(r, `{"data":[
 {"id":"105","author_id":"42","conversation_id":"100","created_at":"2026-03-01T10:05:00Z","text":"part 2","referenced_tweets":[{"type":"replied_to","id":"102"}]},
 {"id":"104","author_id":"42","conversation_id":"100","text":"no","referenced_tweets":[{"type":"replied_to","id":"103"}]},
 {"id":"103","author_id":"7","conversation_id":"100","text":"foreign","referenced_tweets":[{"type":"replied_to","id":"100"}]}],"meta":{"result_count":3}}`)
		}
	})
	list, err := adapter.ListAuthoredPosts(t.Context(), "grant", input)
	require.NoError(t, err)
	require.Len(t, list.Posts, 1)
	require.Equal(t, "102", list.Next)
	require.Equal(t, 1, list.BilledPosts)
	require.Zero(t, list.BilledUsers+list.BilledMedia)
	require.Equal(t, NativePostPublishedIdentity("x", "100"), list.Posts[0].ID)
	require.Equal(t, []string{"102"}, list.Posts[0].Aliases)
	input.Position = "100"
	edit, err := adapter.ListAuthoredPosts(t.Context(), "grant", input)
	require.NoError(t, err)
	require.Empty(t, edit.Posts)
	require.Equal(t, 1, edit.BilledPosts)
	require.Equal(t, "102", edit.Next)
	page, err := adapter.ReadAuthoredThread(t.Context(), "grant", input, "100")
	require.NoError(t, err)
	require.Equal(t, 4, calls)
	require.Equal(t, 4, page.BilledPosts)
	require.Equal(t, 2, page.BilledMedia)
	require.Equal(t, 1, page.BilledUsers)
	require.Len(t, page.Posts, 2)
	p := page.Posts[0]
	require.Equal(t, "100", p.ID)
	require.Equal(t, AuthoredPublic, p.Audience)
	require.Equal(t, "🌊 & https://example.org/long @jo\nmore", p.Text)
	require.Len(t, p.Mentions, 1)
	m := p.Mentions[0]
	require.Equal(t, "@jo", p.Text[m.Start:m.End])
	require.Equal(t, "8", m.ProviderID)
	require.Len(t, p.Media, 2)
	require.Equal(t, "trees", p.Media[0].AltText)
	require.Equal(t, "forest", p.Media[1].AltText)
	require.Equal(t, "105", page.Posts[1].ID)
	require.Equal(t, "100", page.Posts[1].ParentID)
}

func TestAuthoredXAudienceAndVideo(t *testing.T) {
	for _, tc := range []struct {
		user, extra string
		audience    AuthoredAudience
	}{
		{`"protected":true`, "", AuthoredLimited},
		{`"protected":false`, `"community_id":"75",`, AuthoredLimited},
		{`"username":"no_privacy"`, "", AuthoredAudienceUnknown},
	} {
		adapter := NewXAdapter("", "", "")
		authoredFixture(t, func(r *http.Request) *http.Response {
			if r.URL.Path == "/2/tweets/search/recent" {
				return jsonResponse(r, `{"meta":{"result_count":0}}`)
			}
			return jsonResponse(r, `{"data":{`+tc.extra+`"author_id":"42","id":"100","created_at":"2026-03-01T10:01:00Z","text":"A quote https://t.co/b","entities":{"urls":[{"start":8,"end":22,"url":"https://t.co/b","expanded_url":"https://twitter.com/foo/status/45"}]},"referenced_tweets":[{"type":"quoted","id":"45"}],"attachments":{"media_keys":["7_1"]}},"includes":{"users":[{"id":"42",`+tc.user+`}],"media":[{"type":"video","media_key":"7_1","variants":[{"content_type":"video/mp4","bit_rate":900,"url":"hi"},{"content_type":"video/mp4","bit_rate":200,"url":"lo"},{"content_type":"application/x-mpegURL","url":"playlist"}]}]}}`)
		})
		page, err := adapter.ReadAuthoredThread(t.Context(), "grant", AuthoredPostRequest{AccountID: "42", AccountHandle: "owner"}, "100")
		require.NoError(t, err)
		require.Len(t, page.Posts, 1)
		p := page.Posts[0]
		require.Equal(t, tc.audience, p.Audience)
		require.Equal(t, AuthoredQuote, p.Kind)
		require.Equal(t, "A quote", p.Text)
		require.Len(t, p.Media, 1)
		require.Equal(t, "hi", p.Media[0].URL)
		require.Equal(t, "7_1", p.Media[0].ID)
	}
}

func TestAuthoredXActivationAndContinuation(t *testing.T) {
	adapter := NewXAdapter("", "", "")
	input := AuthoredPostRequest{AccountID: "42", Since: ProviderTime("2026-03-01T10:00:30Z")}
	calls := 0
	authoredFixture(t, func(r *http.Request) *http.Response {
		calls++
		q := r.URL.Query()
		switch calls {
		case 1:
			require.Equal(t, "2026-03-01T10:00:30Z", q.Get("start_time"))
			return jsonResponse(r, `{"data":[{"author_id":"42","id":"2028047844111286272","edit_history_tweet_ids":["2028047592453046272","2028047844111286272"],"created_at":"2026-03-01T10:01:00Z","text":"old post edited after activation"}],"meta":{"result_count":1,"next_token":"page2"}}`)
		case 2:
			require.Equal(t, "page2", q.Get("pagination_token"))
			require.Equal(t, "2026-03-01T10:00:30Z", q.Get("start_time"))
			return jsonResponse(r, `{"data":[{"author_id":"42","id":"2028047844111286260","created_at":"2026-03-01T10:00:59Z","text":"new"}],"meta":{"result_count":1}}`)
		default:
			require.Equal(t, "2028047844111286272", q.Get("since_id"))
			require.False(t, q.Has("pagination_token"))
			return jsonResponse(r, `{"meta":{"result_count":0}}`)
		}
	})
	first, err := adapter.ListAuthoredPosts(t.Context(), "grant", input)
	require.NoError(t, err)
	require.True(t, first.More)
	require.Empty(t, first.Posts)
	require.Equal(t, 1, first.BilledPosts)
	input.Position = first.Next
	second, err := adapter.ListAuthoredPosts(t.Context(), "grant", input)
	require.NoError(t, err)
	require.False(t, second.More)
	require.Len(t, second.Posts, 1)
	require.Equal(t, "new", second.Posts[0].Text)
	input.Position = second.Next
	_, err = adapter.ListAuthoredPosts(t.Context(), "grant", input)
	require.NoError(t, err)
	require.Equal(t, 3, calls)
}

func TestAuthoredXFailedSearchRetainsLookupCharges(t *testing.T) {
	adapter := NewXAdapter("", "", "")
	authoredFixture(t, func(r *http.Request) *http.Response {
		if r.URL.Path == "/2/tweets/100" {
			return jsonResponse(r, `{"data":{"id":"100","author_id":"42","text":"first","created_at":"2026-03-01T10:00:00Z"},"includes":{"users":[{"id":"42","protected":false}]}}`)
		}
		require.Equal(t, "/2/tweets/search/recent", r.URL.Path)
		return jsonResponseWithStatus(r, 429, "{}")
	})
	page, err := adapter.ReadAuthoredThread(t.Context(), "grant", AuthoredPostRequest{AccountID: "42"}, "100")
	var unavailable *NativePostError
	require.ErrorAs(t, err, &unavailable)
	require.Equal(t, NativePostRateLimited, unavailable.Status)
	require.Empty(t, page.Posts)
	require.Equal(t, 1, page.BilledPosts)
	require.Equal(t, 1, page.BilledUsers)
}

// X charges for answers with data only. One that was lost on its way may have
// been such an answer, so it counts as one post.
func TestAuthoredXFailuresCostNoMoreThanXCharges(t *testing.T) {
	const post = `{"author_id":"42","id":"%s","text":"hello","created_at":"2026-03-01T10:00:00Z"}`
	for name, tc := range map[string]struct {
		answer func(*http.Request) (*http.Response, error)
		posts  int
	}{
		"an outage":                 {func(r *http.Request) (*http.Response, error) { return jsonResponseWithStatus(r, 503, "{}"), nil }, 0},
		"a refusal":                 {func(r *http.Request) (*http.Response, error) { return jsonResponseWithStatus(r, 403, "{}"), nil }, 0},
		"a lost answer":             {func(*http.Request) (*http.Response, error) { return nil, errors.New("connection reset") }, 1},
		"an answer nobody can read": {func(r *http.Request) (*http.Response, error) { return jsonResponse(r, "<html>"), nil }, 1},
		"an answer with a gap": {func(r *http.Request) (*http.Response, error) {
			return jsonResponse(r, `{"data":[`+fmt.Sprintf(post, "101")+`,`+fmt.Sprintf(post, "100")+`],"errors":[{"title":"Not Found"}],"meta":{"result_count":2}}`), nil
		}, 2},
	} {
		t.Run(name, func(t *testing.T) {
			ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(tc.answer)})
			page, err := NewXAdapter("", "", "").ListAuthoredPosts(t.Context(), "grant", AuthoredPostRequest{AccountID: "42", Position: "99"})
			require.Error(t, err)
			require.Equal(t, tc.posts, page.BilledPosts)
			require.Equal(t, "99", page.Next, "the same posts are read again")
		})
	}
}

func TestAuthoredXReadsAroundOddAnswers(t *testing.T) {
	adapter := NewXAdapter("", "", "")
	authoredFixture(t, func(r *http.Request) *http.Response {
		return jsonResponse(r, `{"data":[
 {"author_id":"42","id":"103","edit_history_tweet_ids":["100","101"],"created_at":"2026-03-01T10:03:00Z","text":"odd history"},
 {"author_id":"42","id":"102","created_at":"2026-03-01T10:02:00Z","text":"🌊 https://t.co/a @jo","entities":{"urls":[{"start":3,"end":17,"url":"https://t.co/a","expanded_url":"https://example.org"}],"mentions":[{"start":18,"end":21,"username":"jo","id":"8"}]}}],"meta":{"result_count":2}}`)
	})
	page, err := adapter.ListAuthoredPosts(t.Context(), "grant", AuthoredPostRequest{AccountID: "42", Position: "99"})
	require.NoError(t, err)
	require.Equal(t, "103", page.Next)
	require.Len(t, page.Posts, 2)
	p := page.Posts[0]
	// These positions count the wave as two, as UTF-16 does.
	require.Equal(t, "🌊 https://example.org @jo", p.Text)
	require.Empty(t, p.OtherParts)
	require.Len(t, p.Mentions, 1)
	require.Equal(t, "@jo", p.Text[p.Mentions[0].Start:p.Mentions[0].End])
}
