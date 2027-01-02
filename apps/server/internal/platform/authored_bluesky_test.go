package platform

import (
	"net/http"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestAuthoredBlueskyRecords(t *testing.T) {
	const root = "at://did:plc:a/app.bsky.feed.post/aaa"
	const reply = "at://did:plc:a/app.bsky.feed.post/bbb"
	const stranger = "at://did:plc:other/app.bsky.feed.post/ccc"
	adapter := NewBlueskyAdapter("https://pds.example")
	input := AuthoredPostRequest{AccountID: "did:plc:a", Position: "999"}
	calls := 0
	authoredFixture(t, func(r *http.Request) *http.Response {
		calls++
		require.Equal(t, "/xrpc/com.atproto.repo.listRecords", r.URL.Path)
		require.Equal(t, "did:plc:a", r.URL.Query().Get("repo"))
		switch r.URL.Query().Get("cursor") {
		case "":
			return jsonResponse(r, `{"cursor":"older","records":[
 {"uri":"at://did:plc:a/app.bsky.feed.post/ddd","value":{"text":"off branch","createdAt":"2026-03-01T10:04:00Z","reply":{"root":{"uri":"`+root+`"},"parent":{"uri":"`+stranger+`"}}}},
 {"uri":"`+stranger+`","value":{"text":"foreign","createdAt":"2026-03-01T10:03:00Z","reply":{"root":{"uri":"`+root+`"},"parent":{"uri":"`+root+`"}}}},
 {"uri":"`+reply+`","value":{"text":"second","createdAt":"2026-03-01T10:02:00Z","reply":{"root":{"uri":"`+root+`"},"parent":{"uri":"`+root+`"}},"embed":{"$type":"app.bsky.embed.video","video":{"ref":{"$link":"vid"}},"alt":"clip"}}}
 ]}`)
		default:
			require.Equal(t, "older", r.URL.Query().Get("cursor"))
			return jsonResponse(r, `{"records":[{"uri":"`+root+`","cid":"edited","value":{"text":"🌊 ex…\n@me.test","createdAt":"2026-03-01T10:00:00Z","langs":["pt"],"labels":{"values":[{"val":"nudity"}]},
 "facets":[{"index":{"byteStart":11,"byteEnd":19},"features":[{"$type":"app.bsky.richtext.facet#mention","did":"did:plc:me"}]},
 {"index":{"byteStart":5,"byteEnd":10},"features":[{"$type":"app.bsky.richtext.facet#link","uri":"https://example.org/long"}]}],
 "embed":{"$type":"app.bsky.embed.gallery","items":[{"image":{"ref":{"$link":"pic"}},"alt":"wave","aspectRatio":{"width":640,"height":480}},{"image":{"ref":{"$link":"second"}}}]}}}]}`)
		}
	})
	list, err := adapter.ListAuthoredPosts(t.Context(), "grant", input)
	require.NoError(t, err)
	require.Equal(t, "ddd", list.Next)
	require.Len(t, list.Posts, 3)
	require.Equal(t, AuthoredReply, list.Posts[2].Kind)
	thread, err := adapter.ReadAuthoredThread(t.Context(), "grant", input, root)
	require.NoError(t, err)
	require.Equal(t, 4, calls)
	require.Len(t, thread.Posts, 2)
	p := thread.Posts[0]
	require.Equal(t, NativePostPublishedIdentity("bluesky", `{"uri":"`+root+`","cid":"original"}`), p.ID)
	require.Equal(t, AuthoredPublic, p.Audience)
	require.Equal(t, "🌊 https://example.org/long\n@me.test", p.Text)
	require.Equal(t, "pt", p.Language)
	require.True(t, p.Sensitive)
	require.Len(t, p.Mentions, 1)
	m := p.Mentions[0]
	require.Equal(t, "@me.test", p.Text[m.Start:m.End])
	require.Equal(t, "did:plc:me", m.ProviderID)
	require.Len(t, p.Media, 2)
	require.Equal(t, AuthoredMedia{Kind: AuthoredImage, URL: "https://pds.example/xrpc/com.atproto.sync.getBlob?cid=pic&did=did%3Aplc%3Aa", AltText: "wave", Width: 640, Height: 480}, p.Media[0])
	require.Equal(t, reply, thread.Posts[1].ID)
	require.Equal(t, AuthoredVideo, thread.Posts[1].Media[0].Kind)
}

func TestAuthoredBlueskyCardsAndDeletedRoot(t *testing.T) {
	adapter := NewBlueskyAdapter("https://pds.example")
	input := AuthoredPostRequest{AccountID: "did:plc:a", Position: "a", MaxPosts: 1}
	authoredFixture(t, func(r *http.Request) *http.Response {
		return jsonResponse(r, `{"records":[
 {"uri":"at://did:plc:a/app.bsky.feed.post/c","value":{"text":"https://example.org","createdAt":"2026-03-01T10:02:00Z","embed":{"$type":"app.bsky.embed.recordWithMedia","media":{"$type":"app.bsky.embed.external","external":{"uri":"https://example.org"}}}}},
 {"uri":"at://did:plc:a/app.bsky.feed.post/b","value":{"text":"loop","createdAt":"2026-03-01T10:01:00Z","labels":{"values":[{"val":"!no-unauthenticated"}]},"embed":{"$type":"app.bsky.embed.external","external":{"uri":"https://media.tenor.com/loop.gif","thumb":{"ref":{"$link":"preview"}}}}}}
 ]}`)
	})
	page, err := adapter.ListAuthoredPosts(t.Context(), "grant", input)
	require.NoError(t, err)
	require.Len(t, page.Posts, 1)
	require.True(t, page.More)
	require.Equal(t, "b", page.Next)
	require.Equal(t, AuthoredLimited, page.Posts[0].Audience)
	require.Empty(t, page.Posts[0].Media)
	require.Equal(t, "https://media.tenor.com/loop.gif", page.Posts[0].LinkURL)
	input.Position = page.Next
	page, err = adapter.ListAuthoredPosts(t.Context(), "grant", input)
	require.NoError(t, err)
	require.Len(t, page.Posts, 1)
	require.Equal(t, AuthoredQuote, page.Posts[0].Kind)
	require.Empty(t, page.Posts[0].LinkURL)
	_, err = adapter.ReadAuthoredThread(t.Context(), "grant", input, "at://did:plc:a/app.bsky.feed.post/a")
	require.ErrorIs(t, err, ErrAuthoredPostGone)
}
