package platform

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/stretchr/testify/require"
)

// The engagement inbox nests a comment under the collected comment whose ID
// equals its ParentID, so nested replies must point at their parent's ID.

func TestBlueskyListCommentsLinksNestedRepliesToParentComment(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()

	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		require.Equal(t, "/xrpc/app.bsky.feed.getPostThread", req.URL.Path)
		return jsonResponse(req, `{
			"thread": {
				"post": {"uri": "at://did:plc:founder/app.bsky.feed.post/3root", "cid": "root-cid", "author": {"did": "did:plc:founder"}, "record": {"text": "Launch"}},
				"replies": [{
					"post": {"uri": "at://did:plc:fan/app.bsky.feed.post/3fan", "cid": "fan-cid", "author": {"did": "did:plc:fan"}, "record": {"text": "Congrats", "reply": {"parent": {"uri": "at://did:plc:founder/app.bsky.feed.post/3root"}}}},
					"replies": [{
						"post": {"uri": "at://did:plc:friend/app.bsky.feed.post/3friend", "cid": "friend-cid", "author": {"did": "did:plc:friend"}, "record": {"text": "Agreed", "reply": {"parent": {"uri": "at://did:plc:fan/app.bsky.feed.post/3fan"}}}}
					}]
				}]
			}
		}`), nil
	})}

	adapter := NewBlueskyAdapter("https://pds.example")
	comments, err := adapter.ListComments(context.Background(), "token", "did:plc:founder", `{"uri":"at://did:plc:founder/app.bsky.feed.post/3root","cid":"root-cid"}`)

	require.NoError(t, err)
	require.Len(t, comments, 2)
	require.Equal(t, "Congrats", comments[0].Text)
	require.Equal(t, "Agreed", comments[1].Text)
	require.Equal(t, comments[0].ID, comments[1].ParentID)
	require.NotEqual(t, comments[0].ID, comments[0].ParentID)
}

func TestBlueskyReplyReactionsUseOnlyTheAuthenticatedViewersLike(t *testing.T) {
	original := httpClient
	defer func() { httpClient = original }()
	adapter := NewBlueskyAdapter("https://pds.example")
	reactions, ok := any(adapter).(CommentReactionAdapter)
	require.True(t, ok)
	const id = `{"uri":"at://did:plc:fan/app.bsky.feed.post/3fan","cid":"fan-cid"}`
	like := ""
	var writes []string
	httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		require.Equal(t, "Bearer token", r.Header.Get("Authorization"))
		if r.Method == http.MethodGet {
			require.Equal(t, "/xrpc/app.bsky.feed.getPosts", r.URL.Path)
			require.Equal(t, "at://did:plc:fan/app.bsky.feed.post/3fan", r.URL.Query().Get("uris"))
			return jsonResponse(r, `{"posts":[{"uri":"at://did:plc:fan/app.bsky.feed.post/3fan","cid":"fan-cid","viewer":{"like":"`+like+`"}}]}`), nil
		}
		var payload struct {
			Repo, Collection, Rkey string
			Record                 struct{ Subject struct{ URI, CID string } }
		}
		require.NoError(t, json.NewDecoder(r.Body).Decode(&payload))
		require.Equal(t, "did:plc:owner", payload.Repo)
		require.Equal(t, "app.bsky.feed.like", payload.Collection)
		writes = append(writes, r.URL.Path)
		if r.URL.Path == "/xrpc/com.atproto.repo.createRecord" {
			require.Equal(t, "fan-cid", payload.Record.Subject.CID)
			require.Equal(t, "at://did:plc:fan/app.bsky.feed.post/3fan", payload.Record.Subject.URI)
			like = "at://did:plc:owner/app.bsky.feed.like/3mine"
			return jsonResponse(r, `{"uri":"`+like+`","cid":"like-cid"}`), nil
		}
		require.Equal(t, "3mine", payload.Rkey)
		return jsonResponse(r, "{}"), nil
	})}
	require.NoError(t, reactions.LikeComment(t.Context(), "token", "did:plc:owner", id))
	require.NoError(t, reactions.LikeComment(t.Context(), "token", "did:plc:owner", id))
	require.NoError(t, reactions.UnlikeComment(t.Context(), "token", "did:plc:owner", id))
	like = "at://did:plc:other/app.bsky.feed.like/3notmine"
	require.Error(t, reactions.UnlikeComment(t.Context(), "token", "did:plc:owner", id))
	require.Equal(t, []string{"/xrpc/com.atproto.repo.createRecord", "/xrpc/com.atproto.repo.deleteRecord"}, writes)
}
