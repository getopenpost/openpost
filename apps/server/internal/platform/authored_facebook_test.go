package platform

import (
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func facebookPost(id, at, fields string) string {
	return `{"id":"` + id + `","from":{"id":"42"},"is_published":true,"created_time":"2026-03-01T` + at + `+0000","privacy":{"value":"EVERYONE"},"status_type":"mobile_status_update"` + fields + `}`
}

func TestAuthoredFacebookListReadsEveryPage(t *testing.T) {
	adapter := NewFacebookAdapter("", "", "")
	authoredFixture(t, func(r *http.Request) *http.Response {
		require.Equal(t, "/v25.0/42/posts", r.URL.Path)
		if r.URL.Query().Get("until") == "" {
			require.Equal(t, "1772359200", r.URL.Query().Get("since"))
			return jsonResponse(r, `{"data":[`+strings.Join([]string{
				strings.Replace(facebookPost("42_106", "10:06:00", ""), `"is_published":true`, `"is_published":false`, 1),
				facebookPost("7_105", "10:05:00", `,"message":"Another Page"`),
				`{"id":"42_104","from":{"id":"42"},"message":"No time"}`,
				facebookPost("42_103", "10:03:00", `,"message":"Second"`),
			}, ",")+`],"paging":{"next":"https://graph.facebook.com/v25.0/42/posts?until=1772359380&__paging_token=x"}}`)
		}
		return jsonResponse(r, `{"data":[`+facebookPost("42_102", "10:03:00", `,"message":"First"`)+`,`+facebookPost("42_100", "10:00:00", `,"message":"Known"`)+`]}`)
	})
	page, err := adapter.ListAuthoredPosts(t.Context(), "grant", AuthoredPostRequest{AccountID: "42", Position: "1772359200:42_100"})
	require.NoError(t, err)
	require.Equal(t, []string{"42_102", "42_103"}, authoredIDs(page))
	require.Equal(t, "1772359560:42_106", page.Next)
}

func TestAuthoredFacebookPosts(t *testing.T) {
	everyone := `"privacy":{"value":"EVERYONE"}`
	shared := `,"status_type":"shared_story"`
	link := `,"attachments":{"data":[{"type":"share","media_type":"link","unshimmed_url":"https://example.org/post/","media":{"image":{"src":"https://media.example/card"}}}]}`
	for name, tc := range map[string]struct {
		fields, privacy string
		kind            AuthoredPostKind
		audience        AuthoredAudience
		link            string
		lost            bool
	}{
		"public":               {kind: AuthoredOriginal, audience: AuthoredPublic},
		"friends":              {privacy: `"privacy":{"value":"ALL_FRIENDS"}`, kind: AuthoredOriginal, audience: AuthoredLimited},
		"silent about readers": {privacy: `"privacy":{}`, kind: AuthoredOriginal, audience: AuthoredAudienceUnknown},
		"one country":          {fields: `,"targeting":{"geo_locations":{"countries":["PT"]}}`, kind: AuthoredOriginal, audience: AuthoredLimited},
		"link":                 {fields: shared + link, kind: AuthoredOriginal, audience: AuthoredPublic, link: "https://example.org/post/"},
		"link in the text":     {fields: shared + link + `,"message":"See example.org/post today"`, kind: AuthoredOriginal, audience: AuthoredPublic},
		"share":                {fields: shared + `,"attachments":{"data":[{"type":"photo","media_type":"photo","target":{"id":"7_1"}}]}`, kind: AuthoredRepost, audience: AuthoredPublic},
		"share with words":     {fields: shared + `,"message":"Look","attachments":{"data":[{"type":"share","media_type":"link","unshimmed_url":"https://www.facebook.com/7/posts/8"}]}`, kind: AuthoredQuote, audience: AuthoredPublic, lost: true},
		"answer to a mention":  {fields: `,"parent_id":"7_8","message":"Thanks"`, kind: AuthoredQuote, audience: AuthoredPublic},
		"new cover":            {fields: `,"attachments":{"data":[{"type":"cover_photo","media_type":"photo"}]}`, kind: AuthoredRepost, audience: AuthoredPublic},
		"event":                {fields: `,"message":"Come","attachments":{"data":[{"type":"event","media_type":"event"}]}`, kind: AuthoredOriginal, audience: AuthoredPublic, lost: true},
	} {
		t.Run(name, func(t *testing.T) {
			answer := facebookPost("42_100", "10:00:00", tc.fields)
			if tc.privacy != "" {
				answer = strings.Replace(answer, everyone, tc.privacy, 1)
			}
			authoredFixture(t, func(r *http.Request) *http.Response {
				require.Equal(t, "/v25.0/42_100", r.URL.Path, "no photo of ours needs a second look")
				for _, field := range []string{"privacy", "targeting", "parent_id", "is_published", "status_type"} {
					require.Contains(t, r.URL.Query().Get("fields"), field)
				}
				return jsonResponse(r, answer)
			})
			input := AuthoredPostRequest{AccountID: "42"}
			page, err := NewFacebookAdapter("", "", "").ReadAuthoredThread(t.Context(), "grant", input, "42_100")
			require.NoError(t, err)
			p := page.Posts[0]
			require.Equal(t, tc.kind, p.Kind)
			require.Equal(t, tc.audience, p.Audience)
			require.Equal(t, tc.link, p.LinkURL)
			require.Equal(t, tc.lost, len(p.OtherParts) > 0, p.OtherParts)
		})
	}
}

func TestAuthoredFacebookAlbumKeepsEveryFile(t *testing.T) {
	photosStatus := 200
	authoredFixture(t, func(r *http.Request) *http.Response {
		if r.URL.Path == "/v25.0/" {
			require.Equal(t, "201,203", r.URL.Query().Get("ids"))
			require.Equal(t, "images,alt_text_custom", r.URL.Query().Get("fields"))
			return jsonResponseWithStatus(r, photosStatus, `{"201":{"id":"201","alt_text_custom":"An oven","images":[{"source":"https://media.example/1-full","width":2048,"height":1536},{"source":"https://media.example/1-small","width":320,"height":240}]}}`)
		}
		require.Equal(t, "/v25.0/42_100", r.URL.Path)
		return jsonResponse(r, facebookPost("42_100", "10:00:00", `,"message":"Opening day","attachments":{"data":[{"type":"album","media_type":"album","target":{"id":"300"},"subattachments":{"data":[
			{"type":"photo","media_type":"photo","target":{"id":"201"},"media":{"image":{"src":"https://media.example/1","width":720,"height":540}}},
			{"type":"video_inline","media_type":"video","target":{"id":"202"},"media":{"source":"https://media.example/2"}},
			{"type":"photo","media_type":"photo","target":{"id":"203"},"media":{"image":{"src":"https://media.example/3","width":720,"height":540}}},
			{"type":"video_inline","media_type":"video","target":{"id":"204"}}]}}]}`))
	})
	adapter := NewFacebookAdapter("", "", "")
	page, err := adapter.ReadAuthoredThread(t.Context(), "grant", AuthoredPostRequest{AccountID: "42"}, "42_100")
	require.NoError(t, err)
	p := page.Posts[0]
	require.Equal(t, []AuthoredMedia{
		{Kind: AuthoredImage, ID: "201", URL: "https://media.example/1-full", AltText: "An oven", Width: 2048, Height: 1536},
		{Kind: AuthoredVideo, ID: "202", URL: "https://media.example/2"},
		{Kind: AuthoredImage, ID: "203", URL: "https://media.example/3", Width: 720, Height: 540},
		{Kind: AuthoredVideo, ID: "204"},
	}, p.Media)
	require.Contains(t, p.Aliases, "201", "OpenPost may know a post by the ID of its file")

	photosStatus = 400
	page, err = adapter.ReadAuthoredThread(t.Context(), "grant", AuthoredPostRequest{AccountID: "42"}, "42_100")
	require.NoError(t, err)
	require.Equal(t, "https://media.example/1", page.Posts[0].Media[0].URL)
}
