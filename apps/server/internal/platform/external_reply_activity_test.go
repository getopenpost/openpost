package platform

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestBlueskyExternalReplyFeedReadsReplyNotifications(t *testing.T) {
	adapter := NewBlueskyAdapter("https://pds.example")
	require.True(t, adapter.SupportsExternalReplyFeed())
	require.Equal(t, []AccountActivitySupport{{Feed: "mentions"}}, adapter.AccountActivitySupport(), "external_comments must stay out of default AccountActivitySupport")

	stubGoogleBusinessClient(t, func(request *http.Request) (*http.Response, error) {
		require.Equal(t, "Bearer credential", request.Header.Get("Authorization"))
		require.Equal(t, "/xrpc/app.bsky.notification.listNotifications", request.URL.Path)
		require.Equal(t, "reply", request.URL.Query().Get("reasons"))
		require.Equal(t, "50", request.URL.Query().Get("limit"))
		require.Equal(t, "cursor-1", request.URL.Query().Get("cursor"))
		return jsonResponse(request, `{
			"cursor": "cursor-2",
			"notifications": [
				{
					"reason": "reply",
					"uri": " at://did:plc:alice/app.bsky.feed.post/reply1 ",
					"cid": "reply1-cid",
					"indexedAt": "2026-10-24T10:00:00Z",
					"author": {"did": "did:plc:alice", "handle": "alice.example", "displayName": "Alice", "avatar": "https://cdn.example/alice.jpg"},
					"record": {
						"text": "Great launch!",
						"createdAt": "2026-10-24T09:59:00Z",
						"reply": {
							"root": {"uri": "at://did:plc:founder/app.bsky.feed.post/3root", "cid": "root-cid"},
							"parent": {"uri": "at://did:plc:founder/app.bsky.feed.post/3root", "cid": "root-cid"}
						}
					}
				},
				{
					"reason": "reply",
					"uri": "at://did:plc:bob/app.bsky.feed.post/reply2",
					"cid": "reply2-cid",
					"indexedAt": "2026-10-24T10:05:00Z",
					"author": {"did": "did:plc:bob", "handle": "bob.example", "displayName": "Bob"},
					"record": {
						"text": "Following up",
						"createdAt": "2026-10-24T10:04:00Z",
						"reply": {
							"root": {"uri": "at://did:plc:founder/app.bsky.feed.post/3root", "cid": "root-cid"},
							"parent": {"uri": "at://did:plc:alice/app.bsky.feed.post/reply1", "cid": "reply1-cid"}
						}
					}
				},
				{
					"reason": "reply",
					"uri": "at://did:plc:eve/app.bsky.feed.post/reply3",
					"cid": "reply3-cid",
					"indexedAt": "2026-10-24T10:05:30Z",
					"author": {"did": "did:plc:eve", "handle": "eve.example", "displayName": "Eve"},
					"record": {
						"text": "Invalid parent falls back to root",
						"createdAt": "2026-10-24T10:05:00Z",
						"reply": {
							"root": {"uri": "at://did:plc:founder/app.bsky.feed.post/3root", "cid": "root-cid"},
							"parent": {"uri": "at://did:plc:alice/app.bsky.feed.post/..", "cid": "bad-parent-cid"}
						}
					}
				},
				{
					"reason": "reply",
					"uri": "at://did:plc:stranger/app.bsky.feed.post/stranger-reply",
					"cid": "stranger-cid",
					"indexedAt": "2026-10-24T10:05:45Z",
					"author": {"did": "did:plc:stranger", "handle": "stranger.example"},
					"record": {
						"text": "Reply on a stranger thread",
						"createdAt": "2026-10-24T10:05:45Z",
						"reply": {
							"root": {"uri": "at://did:plc:other/app.bsky.feed.post/9other", "cid": "other-root-cid"},
							"parent": {"uri": "at://did:plc:founder/app.bsky.feed.post/3mine", "cid": "mine-cid"}
						}
					}
				},
				{
					"reason": "reply",
					"uri": "at://did:plc:mallory/app.bsky.feed.like/not-a-post",
					"cid": "mallory-cid",
					"indexedAt": "2026-10-24T10:05:50Z",
					"author": {"did": "did:plc:mallory", "handle": "mallory.example"},
					"record": {
						"text": "Malformed notification URI",
						"createdAt": "2026-10-24T10:05:50Z",
						"reply": {
							"root": {"uri": "at://did:plc:founder/app.bsky.feed.post/3root", "cid": "root-cid"},
							"parent": {"uri": "at://did:plc:founder/app.bsky.feed.post/3root", "cid": "root-cid"}
						}
					}
				},
				{
					"reason": "mention",
					"uri": "at://did:plc:carol/app.bsky.feed.post/m1",
					"cid": "m1-cid",
					"indexedAt": "2026-10-24T10:06:00Z",
					"author": {"did": "did:plc:carol", "handle": "carol.example"},
					"record": {"text": "Hi @founder", "createdAt": "2026-10-24T10:06:00Z"}
				},
				{
					"reason": "reply",
					"uri": "at://did:plc:founder/app.bsky.feed.post/self",
					"cid": "self-cid",
					"indexedAt": "2026-10-24T10:07:00Z",
					"author": {"did": "did:plc:founder", "handle": "founder.example"},
					"record": {
						"text": "Self reply",
						"createdAt": "2026-10-24T10:07:00Z",
						"reply": {
							"root": {"uri": "at://did:plc:founder/app.bsky.feed.post/3root", "cid": "root-cid"},
							"parent": {"uri": "at://did:plc:founder/app.bsky.feed.post/3root", "cid": "root-cid"}
						}
					}
				},
				{
					"reason": "reply",
					"uri": "at://did:plc:dave/app.bsky.feed.post/no-reply-ref",
					"cid": "dave-cid",
					"indexedAt": "2026-10-24T10:08:00Z",
					"author": {"did": "did:plc:dave", "handle": "dave.example"},
					"record": {"text": "Malformed", "createdAt": "2026-10-24T10:08:00Z"}
				}
			]
		}`), nil
	})

	page, err := adapter.ListAccountActivity(t.Context(), "credential", " did:plc:founder ", AccountActivityRequest{
		Feed:   AccountActivityFeedExternalComments,
		Cursor: "cursor-1",
	})
	require.NoError(t, err)
	require.Equal(t, "cursor-2", page.NextCursor)
	require.Len(t, page.Items, 3)

	first := page.Items[0]
	require.Equal(t, "comment", first.Kind)
	require.Equal(t, "at://did:plc:founder/app.bsky.feed.post/3root", first.ConversationID)
	require.Equal(t, "comment", first.Subject.Kind)
	require.Equal(t, "at://did:plc:founder/app.bsky.feed.post/3root", first.Subject.RemoteID)
	require.EqualValues(t, "https://bsky.app/profile/did:plc:founder/post/3root", first.Subject.URL)
	require.Equal(t, "Great launch!", first.Text)
	require.Equal(t, "did:plc:alice", first.AuthorID)
	require.Equal(t, "@alice.example", first.AuthorHandle)
	require.Equal(t, "https://cdn.example/alice.jpg", first.AuthorAvatarURL)
	require.True(t, first.CanReply)
	require.True(t, first.CanLike)
	require.True(t, first.CanUnlike)
	require.Equal(t, `{"_root":{"cid":"root-cid","uri":"at://did:plc:founder/app.bsky.feed.post/3root"},"cid":"reply1-cid","uri":"at://did:plc:alice/app.bsky.feed.post/reply1"}`, first.ID)

	var ref map[string]any
	require.NoError(t, json.Unmarshal([]byte(first.ID), &ref))
	require.Equal(t, "at://did:plc:alice/app.bsky.feed.post/reply1", ref["uri"])
	require.Equal(t, "reply1-cid", ref["cid"])
	rootRef, ok := ref["_root"].(map[string]any)
	require.True(t, ok)
	require.Equal(t, "at://did:plc:founder/app.bsky.feed.post/3root", rootRef["uri"])
	require.Equal(t, "root-cid", rootRef["cid"])

	second := page.Items[1]
	require.Equal(t, "comment", second.Kind)
	require.Equal(t, first.ID, second.ParentID, "nested reply parent ID matches parent comment ID")
	require.Equal(t, "at://did:plc:founder/app.bsky.feed.post/3root", second.ConversationID)

	third := page.Items[2]
	require.Equal(t, first.ParentID, third.ParentID, "invalid parent URI must fall back to root reference")
	require.Equal(t, "at://did:plc:founder/app.bsky.feed.post/3root", third.ConversationID)

	emptyAccountPage, err := adapter.ListAccountActivity(t.Context(), "credential", "   ", AccountActivityRequest{
		Feed:   AccountActivityFeedExternalComments,
		Cursor: "cursor-1",
	})
	require.NoError(t, err)
	require.Empty(t, emptyAccountPage.Items, "empty accountID must fail closed")
}

func TestMastodonExternalReplyFeedResolvesThreadRootAndEnforcesVisibility(t *testing.T) {
	adapter := NewMastodonAdapter("", "", "", "https://social.example")
	require.True(t, adapter.SupportsExternalReplyFeed())
	require.Equal(t, []AccountActivitySupport{{Feed: "mentions", RequiredScopes: []string{"read:notifications"}, hierarchicalScopes: true}}, adapter.AccountActivitySupport(), "external_comments must stay out of default AccountActivitySupport")

	for _, hostile := range []bool{false, true} {
		t.Run(map[bool]string{false: "same instance", true: "hostile continuation"}[hostile], func(t *testing.T) {
			rootContextCalls := 0
			rootStatusCalls := 0
			nestedContextCalls := 0
			strangerContextCalls := 0

			stubGoogleBusinessClient(t, func(request *http.Request) (*http.Response, error) {
				require.Equal(t, "Bearer credential", request.Header.Get("Authorization"))
				switch request.URL.Path {
				case "/api/v1/notifications":
					require.Equal(t, "mention", request.URL.Query().Get("types[]"))
					require.Equal(t, "40", request.URL.Query().Get("limit"))
					require.Equal(t, "91", request.URL.Query().Get("max_id"))
					response := jsonResponse(request, `[
						{
							"type": "mention",
							"created_at": "2026-10-24T10:00:00Z",
							"status": {
								"id": "80",
								"visibility": "public",
								"in_reply_to_id": "100",
								"in_reply_to_account_id": "founder",
								"url": "https://social.example/@alice/80",
								"content": "<p>Depth-1 public reply</p>",
								"account": {"id": "alice", "acct": "alice@remote.example", "display_name": "Alice"}
							}
						},
						{
							"type": "mention",
							"created_at": "2026-10-24T09:59:30Z",
							"status": {
								"id": "81",
								"visibility": "unlisted",
								"in_reply_to_id": "100",
								"in_reply_to_account_id": "founder",
								"url": "https://social.example/@erin/81",
								"content": "<p>Depth-1 unlisted reply</p>",
								"account": {"id": "erin", "acct": "erin"}
							}
						},
						{
							"type": "mention",
							"created_at": "2026-10-24T09:59:00Z",
							"status": {
								"id": "90",
								"visibility": "private",
								"in_reply_to_id": "85",
								"in_reply_to_account_id": "founder",
								"url": "https://social.example/@frank/90",
								"content": "<p>Depth-2 followers-only reply</p>",
								"account": {"id": "frank", "acct": "frank"}
							}
						},
						{
							"type": "mention",
							"created_at": "2026-10-24T09:58:30Z",
							"status": {
								"id": "502",
								"visibility": "public",
								"in_reply_to_id": "501",
								"in_reply_to_account_id": "founder",
								"url": "https://social.example/@grace/502",
								"content": "<p>Reply to founder inside stranger thread</p>",
								"account": {"id": "grace", "acct": "grace"}
							}
						},
						{
							"type": "mention",
							"created_at": "2026-10-24T09:58:00Z",
							"status": {
								"id": "79",
								"visibility": "public",
								"in_reply_to_id": "101",
								"url": "https://social.example/@bob/79",
								"content": "<p>Omitted reply account must be rejected</p>",
								"account": {"id": "bob", "acct": "bob"}
							}
						},
						{
							"type": "mention",
							"created_at": "2026-10-24T09:57:00Z",
							"status": {
								"id": "78",
								"visibility": "direct",
								"in_reply_to_id": "100",
								"in_reply_to_account_id": "founder",
								"content": "<p>Private DM</p>",
								"account": {"id": "alice"}
							}
						},
						{
							"type": "mention",
							"created_at": "2026-10-24T09:56:00Z",
							"status": {
								"id": "77",
								"visibility": "public",
								"content": "<p>Standalone mention</p>",
								"account": {"id": "carol"}
							}
						},
						{
							"type": "mention",
							"created_at": "2026-10-24T09:55:00Z",
							"status": {
								"id": "76",
								"visibility": "public",
								"in_reply_to_id": "999",
								"in_reply_to_account_id": "someone-else",
								"content": "<p>Reply to another person</p>",
								"account": {"id": "dave"}
							}
						},
						{
							"type": "mention",
							"created_at": "2026-10-24T09:54:00Z",
							"status": {
								"id": "75",
								"visibility": "public",
								"in_reply_to_id": "100",
								"in_reply_to_account_id": "founder",
								"content": "<p>Own status</p>",
								"account": {"id": "founder"}
							}
						}
					]`)
					host := "social.example"
					if hostile {
						host = "attacker.example"
					}
					response.Header.Set("Link", `<https://`+host+`/api/v1/notifications?max_id=74>; rel="next"`)
					return response, nil
				case "/api/v1/statuses/100/context":
					rootContextCalls++
					return jsonResponse(request, `{"ancestors":[],"descendants":[]}`), nil
				case "/api/v1/statuses/100":
					rootStatusCalls++
					return jsonResponse(request, `{"id":"100","url":"https://social.example/@founder/100","account":{"id":"founder"}}`), nil
				case "/api/v1/statuses/85/context":
					nestedContextCalls++
					return jsonResponse(request, `{
						"ancestors":[
							{"id":"100","url":"https://social.example/@founder/100#frag","account":{"id":"founder"}},
							{"id":"80","url":"https://social.example/@alice/80","account":{"id":"alice"}}
						],
						"descendants":[]
					}`), nil
				case "/api/v1/statuses/501/context":
					strangerContextCalls++
					return jsonResponse(request, `{
						"ancestors":[
							{"id":"500","url":"https://other.example/@stranger/500","account":{"id":"stranger"}}
						],
						"descendants":[]
					}`), nil
				default:
					t.Fatalf("unexpected request: %s", request.URL.String())
					return nil, nil
				}
			})

			page, err := adapter.ListAccountActivity(t.Context(), "credential", "founder", AccountActivityRequest{
				Feed:   AccountActivityFeedExternalComments,
				Cursor: "91",
			})
			if hostile {
				require.Error(t, err)
				return
			}
			require.NoError(t, err)
			require.Equal(t, "74", page.NextCursor)
			require.Equal(t, 1, rootContextCalls, "replies sharing in_reply_to_id=100 must reuse page cache")
			require.Equal(t, 1, rootStatusCalls, "root status for in_reply_to_id=100 must only be fetched once")
			require.Equal(t, 1, nestedContextCalls)
			require.Equal(t, 1, strangerContextCalls)
			require.Len(t, page.Items, 3)

			first := page.Items[0]
			require.Equal(t, "comment", first.Kind)
			require.Equal(t, "80", first.ID)
			require.Equal(t, "100", first.ParentID)
			require.Equal(t, "100", first.ConversationID)
			require.Equal(t, "Depth-1 public reply", first.Text)
			require.True(t, first.CanReply, "public external comment allows replies")
			require.Equal(t, "comment", first.Subject.Kind)
			require.Equal(t, "100", first.Subject.RemoteID)
			require.EqualValues(t, "https://social.example/@founder/100", first.Subject.URL)
			require.Equal(t, "public", first.Subject.Visibility)

			second := page.Items[1]
			require.Equal(t, "81", second.ID)
			require.Equal(t, "100", second.ParentID)
			require.Equal(t, "100", second.ConversationID)
			require.False(t, second.CanReply, "unlisted external comment must not allow public replies")
			require.Equal(t, "100", second.Subject.RemoteID)
			require.EqualValues(t, "https://social.example/@founder/100", second.Subject.URL)

			third := page.Items[2]
			require.Equal(t, "90", third.ID)
			require.Equal(t, "85", third.ParentID, "nested reply keeps immediate parent status ID")
			require.Equal(t, "100", third.ConversationID, "nested reply resolves thread root ID")
			require.False(t, third.CanReply, "private external comment must not allow public replies")
			require.Equal(t, "100", third.Subject.RemoteID)
			require.EqualValues(t, "https://social.example/@founder/100", third.Subject.URL)
		})
	}
}

func TestMastodonExternalReplyFeedCapsRootLookupsPerPageAndSanitizesRootURL(t *testing.T) {
	adapter := NewMastodonAdapter("", "", "", "https://social.example")
	contextCalls := 0

	var rawNotifications []string
	for i := 1; i <= maxMastodonExternalReplyRootLookups+5; i++ {
		rawNotifications = append(rawNotifications, fmt.Sprintf(`{
			"type": "mention",
			"created_at": "2026-10-24T10:00:00Z",
			"status": {
				"id": "reply-%d",
				"visibility": "public",
				"in_reply_to_id": "parent-%d",
				"in_reply_to_account_id": "founder",
				"content": "<p>Reply %d</p>",
				"account": {"id": "alice", "acct": "alice"}
			}
		}`, i, i, i))
	}

	stubGoogleBusinessClient(t, func(request *http.Request) (*http.Response, error) {
		if request.URL.Path == "/api/v1/notifications" {
			return jsonResponse(request, "["+strings.Join(rawNotifications, ",")+"]"), nil
		}
		if strings.HasSuffix(request.URL.Path, "/context") {
			contextCalls++
			return jsonResponse(request, `{"ancestors":[{"id":"root-1","url":"http://insecure.example/@founder/1","account":{"id":"founder"}}]}`), nil
		}
		t.Fatalf("unexpected request: %s", request.URL.String())
		return nil, nil
	})

	page, err := adapter.ListAccountActivity(t.Context(), "credential", "founder", AccountActivityRequest{
		Feed: AccountActivityFeedExternalComments,
	})
	require.NoError(t, err)
	require.Equal(t, maxMastodonExternalReplyRootLookups, contextCalls)
	require.Len(t, page.Items, maxMastodonExternalReplyRootLookups)
	require.Empty(t, page.Items[0].Subject.URL, "non-HTTPS root URL must be dropped")
}

func TestIsIncomingMastodonReplyFailsClosedWithoutAccountOrReplyTarget(t *testing.T) {
	status := &mastodonMessageStatus{
		ID:                 "80",
		Visibility:         "public",
		InReplyToID:        "100",
		InReplyToAccountID: "founder",
	}
	status.Account.ID = "alice"

	require.True(t, isIncomingMastodonReply("mention", status, " founder "))
	require.False(t, isIncomingMastodonReply("mention", status, ""))
	require.False(t, isIncomingMastodonReply("mention", status, "   "))

	omitted := *status
	omitted.InReplyToAccountID = ""
	require.False(t, isIncomingMastodonReply("mention", &omitted, "founder"))
}

func TestSocialAdaptersStillRejectUnknownAccountActivityFeeds(t *testing.T) {
	_, err := NewBlueskyAdapter("https://pds.example").ListAccountActivity(t.Context(), "token", "did:plc:founder", AccountActivityRequest{Feed: "reviews"})
	require.Error(t, err)
	_, err = NewMastodonAdapter("", "", "", "https://social.example").ListAccountActivity(t.Context(), "token", "founder", AccountActivityRequest{Feed: "reviews"})
	require.Error(t, err)
}
