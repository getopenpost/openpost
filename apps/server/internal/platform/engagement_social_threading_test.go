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
	require.Equal(t, "at://did:plc:founder/app.bsky.feed.post/3root", comments[0].ConversationID)
	require.Equal(t, "at://did:plc:founder/app.bsky.feed.post/3root", comments[1].ConversationID)
}

func TestBlueskyListCommentsAcceptsBareATURIAndDerivesRootCID(t *testing.T) {
	originalClient := httpClient
	t.Cleanup(func() { httpClient = originalClient })

	const rootURI = "at://did:plc:founder/app.bsky.feed.post/3root"
	getCalls := 0
	var createdReply struct {
		Record struct {
			Reply struct {
				Root   struct{ URI, CID string } `json:"root"`
				Parent struct{ URI, CID string } `json:"parent"`
			} `json:"reply"`
		} `json:"record"`
	}

	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		switch req.URL.Path {
		case "/xrpc/app.bsky.feed.getPostThread":
			getCalls++
			require.Equal(t, rootURI, req.URL.Query().Get("uri"))
			return jsonResponse(req, `{
				"thread": {
					"post": {"uri": "`+rootURI+`", "cid": "derived-root-cid", "author": {"did": "did:plc:founder"}, "record": {"text": "External launch"}},
					"replies": [{
						"post": {"uri": "at://did:plc:fan/app.bsky.feed.post/3fan", "cid": "fan-cid", "author": {"did": "did:plc:fan"}, "record": {"text": "Awesome"}},
						"replies": [{
							"post": {"uri": "at://did:plc:friend/app.bsky.feed.post/3friend", "cid": "friend-cid", "author": {"did": "did:plc:friend"}, "record": {"text": "Agreed"}}
						}]
					}]
				}
			}`), nil
		case "/xrpc/com.atproto.repo.createRecord":
			require.NoError(t, json.NewDecoder(req.Body).Decode(&createdReply))
			return jsonResponse(req, `{"uri":"at://did:plc:founder/app.bsky.feed.post/3reply","cid":"reply-cid"}`), nil
		default:
			t.Fatalf("unexpected request: %s", req.URL.String())
			return nil, nil
		}
	})}

	adapter := NewBlueskyAdapter("https://pds.example")
	comments, err := adapter.ListComments(context.Background(), "token", "did:plc:founder", rootURI)
	require.NoError(t, err)
	require.Equal(t, 1, getCalls, "bare AT URI must not trigger an extra getPosts request")
	require.Len(t, comments, 2)

	for _, comment := range comments {
		require.Equal(t, rootURI, comment.ConversationID)
		var ref struct {
			URI  string `json:"uri"`
			CID  string `json:"cid"`
			Root struct {
				URI string `json:"uri"`
				CID string `json:"cid"`
			} `json:"_root"`
		}
		require.NoError(t, json.Unmarshal([]byte(comment.ID), &ref))
		require.Equal(t, rootURI, ref.Root.URI)
		require.Equal(t, "derived-root-cid", ref.Root.CID)
	}
	require.Equal(t, comments[0].ID, comments[1].ParentID)

	_, err = adapter.ReplyToComment(context.Background(), "token", "did:plc:founder", comments[0].ID, "Thanks!")
	require.NoError(t, err)
	require.Equal(t, rootURI, createdReply.Record.Reply.Root.URI)
	require.Equal(t, "derived-root-cid", createdReply.Record.Reply.Root.CID)
	require.Equal(t, "at://did:plc:fan/app.bsky.feed.post/3fan", createdReply.Record.Reply.Parent.URI)
	require.Equal(t, "fan-cid", createdReply.Record.Reply.Parent.CID)
}

func TestBlueskyListCommentsRejectsInvalidReferenceOrRootPost(t *testing.T) {
	originalClient := httpClient
	t.Cleanup(func() { httpClient = originalClient })

	calls := 0
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		calls++
		t.Fatalf("unexpected network call: %s", req.URL.String())
		return nil, nil
	})}

	adapter := NewBlueskyAdapter("https://pds.example")
	for _, invalid := range []string{
		"",
		"not-json",
		"https://bsky.app/profile/founder/post/3root",
		"at://did:plc:founder/app.bsky.feed.like/3root",
		"at://did:plc:founder/app.bsky.feed.post/",
		"at://./app.bsky.feed.post/3root",
		"at://../app.bsky.feed.post/3root",
		"at://did:plc:founder/app.bsky.feed.post/.",
		"at://did:plc:founder/app.bsky.feed.post/..",
		"at://user@evil.example/app.bsky.feed.post/3root",
		"at://did:plc:founder/app.bsky.feed.post/bad@rkey",
		`{"uri":"https://example.com/post","cid":"cid"}`,
	} {
		_, err := adapter.ListComments(context.Background(), "token", "did:plc:founder", invalid)
		require.Error(t, err, "input %q must be rejected", invalid)
	}
	require.Zero(t, calls)

	for _, tc := range []struct {
		name string
		body string
	}{
		{
			name: "mismatched root URI",
			body: `{"thread":{"post":{"uri":"at://did:plc:other/app.bsky.feed.post/9other","cid":"cid"},"replies":[]}}`,
		},
		{
			name: "missing root CID",
			body: `{"thread":{"post":{"uri":"at://did:plc:founder/app.bsky.feed.post/3root","cid":""},"replies":[]}}`,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
				return jsonResponse(req, tc.body), nil
			})}
			_, err := adapter.ListComments(context.Background(), "token", "did:plc:founder", "at://did:plc:founder/app.bsky.feed.post/3root")
			require.Error(t, err)
		})
	}
}

func TestXListCommentsPopulatesConversationIDFallback(t *testing.T) {
	originalClient := httpClient
	t.Cleanup(func() { httpClient = originalClient })

	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		return jsonResponse(req, `{
			"data": [
				{"id": "reply-1", "text": "With conv", "author_id": "u1", "created_at": "2026-10-24T10:00:00Z", "conversation_id": "tweet-1"},
				{"id": "reply-2", "text": "Without conv", "author_id": "u2", "created_at": "2026-10-24T10:01:00Z"},
				{"id": "reply-other", "text": "Wrong thread", "author_id": "u3", "created_at": "2026-10-24T10:02:00Z", "conversation_id": "tweet-999"}
			],
			"includes": {"users": [{"id": "u1", "username": "alice", "name": "Alice"}, {"id": "u2", "username": "bob", "name": "Bob"}, {"id": "u3", "username": "eve", "name": "Eve"}]}
		}`), nil
	})}

	comments, err := NewXAdapter("", "", "").ListComments(context.Background(), "token", "owner", "tweet-1")
	require.NoError(t, err)
	require.Len(t, comments, 2)
	require.Equal(t, "reply-1", comments[0].ID)
	require.Equal(t, "tweet-1", comments[0].ConversationID)
	require.True(t, comments[0].CanHide)
	require.Equal(t, "reply-2", comments[1].ID)
	require.Equal(t, "tweet-1", comments[1].ConversationID)
	require.False(t, comments[1].CanHide)
}

func TestFediverseListCommentsPopulatesConversationID(t *testing.T) {
	originalClient := httpClient
	t.Cleanup(func() { httpClient = originalClient })

	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		return jsonResponse(req, `{"descendants":[{"id":"reply-1","in_reply_to_id":"status-1","content":"<p>Nice!</p>","created_at":"2026-10-24T10:00:00Z","account":{"id":"fan","acct":"fan","display_name":"Fan"}}]}`), nil
	})}

	mastodonComments, err := NewMastodonAdapter("", "", "", "https://social.example").ListComments(context.Background(), "token", "owner", "status-1")
	require.NoError(t, err)
	require.Len(t, mastodonComments, 1)
	require.Equal(t, "status-1", mastodonComments[0].ConversationID)

	pixelfedComments, err := NewPixelfedAdapter("", "", "", "https://pixelfed.example").ListComments(context.Background(), "token", "owner", "status-2")
	require.NoError(t, err)
	require.Len(t, pixelfedComments, 1)
	require.Equal(t, "status-2", pixelfedComments[0].ConversationID)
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
