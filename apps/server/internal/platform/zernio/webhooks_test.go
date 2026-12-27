package zernio

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func signStandardWebhookRawKey(key []byte, id, ts string, body []byte) string {
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(id))
	mac.Write([]byte{'.'})
	mac.Write([]byte(ts))
	mac.Write([]byte{'.'})
	mac.Write(body)
	return "v1," + base64.StdEncoding.EncodeToString(mac.Sum(nil))
}

func signStandardWebhook(t *testing.T, secret, id string, ts int64, body []byte) string {
	t.Helper()
	key, err := webhookSigningKey(secret)
	require.NoError(t, err)
	return signStandardWebhookRawKey(key, id, strconv.FormatInt(ts, 10), body)
}

func TestVerifyWebhookSignature(t *testing.T) {
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	ts := now.Unix()
	tsStr := strconv.FormatInt(ts, 10)
	body := []byte(`{"id":"evt_1","type":"comment.received","apiVersion":2}`)

	whsecSecret := "whsec_" + base64.StdEncoding.EncodeToString([]byte("super-secret-signing-key-bytes"))
	unpaddedWhsecSecret := "whsec_" + base64.RawStdEncoding.EncodeToString([]byte("unpadded-key-bytes!"))
	plainSecret := "custom-plain-webhook-secret"

	t.Run("valid whsec_ padded base64 secret", func(t *testing.T) {
		sig := signStandardWebhook(t, whsecSecret, "evt_1", ts, body)
		require.NoError(t, VerifyWebhookSignature(whsecSecret, "evt_1", tsStr, sig, body, now))
	})

	t.Run("valid whsec_ unpadded base64 secret", func(t *testing.T) {
		sig := signStandardWebhook(t, unpaddedWhsecSecret, "evt_1", ts, body)
		require.NoError(t, VerifyWebhookSignature(unpaddedWhsecSecret, "evt_1", tsStr, sig, body, now))
	})

	t.Run("valid plain-text secret", func(t *testing.T) {
		sig := signStandardWebhook(t, plainSecret, "evt_1", ts, body)
		require.NoError(t, VerifyWebhookSignature(plainSecret, "evt_1", tsStr, sig, body, now))
	})

	t.Run("malformed whsec_ or whitespace secrets fail closed without raw fallback", func(t *testing.T) {
		for _, badSecret := range []string{
			"",
			"   \t\n",
			"whsec_",
			"whsec_   ",
			"whsec_====",
			"whsec_not!valid!base64",
			"whsec_ " + base64.StdEncoding.EncodeToString([]byte("key")),
			"whsec_a2\nV5",
		} {
			// Even if an attacker signs with the literal secret bytes, verification must fail closed.
			sig := signStandardWebhookRawKey([]byte(badSecret), "evt_1", tsStr, body)
			require.ErrorIs(t, VerifyWebhookSignature(badSecret, "evt_1", tsStr, sig, body, now), ErrInvalidWebhookSignature, "secret=%q", badSecret)
		}
	})

	t.Run("multiple space-separated v1 signatures for key rotation up to 16 tokens", func(t *testing.T) {
		oldSig := signStandardWebhook(t, "whsec_"+base64.StdEncoding.EncodeToString([]byte("old-key")), "evt_1", ts, body)
		currentSig := signStandardWebhook(t, whsecSecret, "evt_1", ts, body)
		header := "v2,ignored " + oldSig + "  " + currentSig
		require.NoError(t, VerifyWebhookSignature(whsecSecret, "evt_1", tsStr, header, body, now))

		// Exactly 16 tokens passes.
		tokens16 := append(strings.Split(strings.Repeat("v1,AAAA ", 15), " ")[:15], currentSig)
		require.NoError(t, VerifyWebhookSignature(whsecSecret, "evt_1", tsStr, strings.Join(tokens16, " "), body, now))

		// 17 tokens exceeds cap and fails closed.
		tokens17 := append(strings.Split(strings.Repeat("v1,AAAA ", 16), " ")[:16], currentSig)
		require.ErrorIs(t, VerifyWebhookSignature(whsecSecret, "evt_1", tsStr, strings.Join(tokens17, " "), body, now), ErrInvalidWebhookSignature)
	})

	t.Run("replay window boundary passes at +-300s", func(t *testing.T) {
		for _, delta := range []int64{-300, 300} {
			edgeTS := ts + delta
			sig := signStandardWebhook(t, whsecSecret, "evt_1", edgeTS, body)
			require.NoError(t, VerifyWebhookSignature(whsecSecret, "evt_1", strconv.FormatInt(edgeTS, 10), sig, body, now))
		}
	})

	t.Run("expired timestamp rejected (>300s old)", func(t *testing.T) {
		oldTS := ts - 301
		sig := signStandardWebhook(t, whsecSecret, "evt_1", oldTS, body)
		err := VerifyWebhookSignature(whsecSecret, "evt_1", strconv.FormatInt(oldTS, 10), sig, body, now)
		require.ErrorIs(t, err, ErrWebhookTimestampExpired)
	})

	t.Run("future timestamp rejected (>300s ahead)", func(t *testing.T) {
		futureTS := ts + 301
		sig := signStandardWebhook(t, whsecSecret, "evt_1", futureTS, body)
		err := VerifyWebhookSignature(whsecSecret, "evt_1", strconv.FormatInt(futureTS, 10), sig, body, now)
		require.ErrorIs(t, err, ErrWebhookTimestampExpired)
	})

	t.Run("non-canonical timestamps and unsafe webhook IDs rejected", func(t *testing.T) {
		key, err := webhookSigningKey(whsecSecret)
		require.NoError(t, err)

		for _, badTS := range []string{"+" + tsStr, "0" + tsStr, " " + tsStr, tsStr + " ", "0", "-1", "not-a-number"} {
			sig := signStandardWebhookRawKey(key, "evt_1", badTS, body)
			require.ErrorIs(t, VerifyWebhookSignature(whsecSecret, "evt_1", badTS, sig, body, now), ErrInvalidWebhookSignature, "ts=%q", badTS)
		}
		for _, badID := range []string{"", "evt.1", "evt 1", "evt\t1", "evt\r1", "evt\n1", " evt_1", "evt_1 "} {
			sig := signStandardWebhookRawKey(key, badID, tsStr, body)
			require.ErrorIs(t, VerifyWebhookSignature(whsecSecret, badID, tsStr, sig, body, now), ErrInvalidWebhookSignature, "id=%q", badID)
		}
	})

	t.Run("tampered body rejected", func(t *testing.T) {
		sig := signStandardWebhook(t, whsecSecret, "evt_1", ts, body)
		tampered := []byte(`{"id":"evt_1","type":"comment.received","apiVersion":2} `)
		err := VerifyWebhookSignature(whsecSecret, "evt_1", tsStr, sig, tampered, now)
		require.ErrorIs(t, err, ErrInvalidWebhookSignature)
	})

	t.Run("wrong secret rejected", func(t *testing.T) {
		sig := signStandardWebhook(t, whsecSecret, "evt_1", ts, body)
		err := VerifyWebhookSignature("wrong-secret", "evt_1", tsStr, sig, body, now)
		require.ErrorIs(t, err, ErrInvalidWebhookSignature)
	})

	t.Run("missing or malformed headers rejected", func(t *testing.T) {
		sig := signStandardWebhook(t, whsecSecret, "evt_1", ts, body)
		require.ErrorIs(t, VerifyWebhookSignature("", "evt_1", tsStr, sig, body, now), ErrInvalidWebhookSignature)
		require.ErrorIs(t, VerifyWebhookSignature(whsecSecret, "", tsStr, sig, body, now), ErrInvalidWebhookSignature)
		require.ErrorIs(t, VerifyWebhookSignature(whsecSecret, "evt_1", "not-a-number", sig, body, now), ErrInvalidWebhookSignature)
		require.ErrorIs(t, VerifyWebhookSignature(whsecSecret, "evt_1", tsStr, "", body, now), ErrInvalidWebhookSignature)
	})
}

func TestParseWebhookCommentEvent(t *testing.T) {
	t.Run("comment.received normalizes twitter to x and sanitizes URLs", func(t *testing.T) {
		raw := []byte(`{
			"id": "evt_rx_1",
			"type": "comment.received",
			"apiVersion": 2,
			"test": true,
			"truncated": true,
			"data": {
				"object": {
					"id": "acc_42:189000111:cmt_77",
					"platform": "twitter",
					"platformPostId": "189000111",
					"parentId": "acc_42:189000111:cmt_70",
					"message": "Great launch!",
					"createdTime": "2026-12-26T10:00:00Z",
					"from": {
						"id": "u_5",
						"name": "Ada",
						"username": "ada",
						"avatarUrl": "https://pbs.twimg.com/profile_images/1/ada.jpg",
						"isOwner": false
					},
					"canReply": true,
					"canHide": true,
					"canDelete": true,
					"canLike": true,
					"isHidden": false,
					"isLiked": true,
					"post": {
						"id": "189000111",
						"content": "Shipping v2 today",
						"permalink": "https://x.com/founder/status/189000111?s=20"
					}
				}
			}
		}`)

		ev, ok, err := ParseWebhookCommentEvent(raw)
		require.NoError(t, err)
		require.True(t, ok)
		require.Equal(t, "evt_rx_1", ev.EventID)
		require.Equal(t, "comment.received", ev.Type)
		require.True(t, ev.Test)
		require.True(t, ev.Truncated)
		require.Equal(t, "acc_42", ev.ZernioAccountID)
		require.Equal(t, "x", ev.Platform)
		require.Equal(t, "189000111", ev.PostID)
		require.Equal(t, "Shipping v2 today", ev.PostExcerpt)
		require.Equal(t, "https://x.com/founder/status/189000111", ev.PostURL)
		require.False(t, ev.IsLive)
		require.False(t, ev.IsDarkPostAd)

		require.Equal(t, "acc_42:189000111:cmt_77", ev.Comment.ID)
		require.Equal(t, "189000111", ev.Comment.ConversationID)
		require.Equal(t, "acc_42:189000111:cmt_70", ev.Comment.ParentID)
		require.Equal(t, "u_5", ev.Comment.AuthorID)
		require.Equal(t, "Ada", ev.Comment.AuthorName)
		require.Equal(t, "ada", ev.Comment.AuthorHandle)
		require.Equal(t, "https://pbs.twimg.com/profile_images/1/ada.jpg", ev.Comment.AuthorAvatarURL)
		require.Equal(t, "Great launch!", ev.Comment.Text)
		require.Equal(t, "2026-12-26T10:00:00Z", ev.Comment.CreatedAt)
		require.False(t, ev.Comment.IsOurs)
		require.True(t, ev.Comment.CanReply)
		require.True(t, ev.Comment.CanHide)
		require.True(t, ev.Comment.CanDelete)
		require.True(t, ev.Comment.CanLike)
		require.True(t, ev.Comment.CanUnlike)
		require.False(t, ev.Comment.Hidden)
		require.True(t, ev.Comment.Liked)
		require.True(t, ev.Comment.LikeStateKnown)
		require.False(t, ev.Comment.Deleted)
	})

	t.Run("comment.updated supports alternate field names and clears unsafe URLs", func(t *testing.T) {
		raw := []byte(`{
			"id": "evt_up_1",
			"type": "comment.updated",
			"apiVersion": 2,
			"data": {
				"object": {
					"id": "acc_1:post_9:cmt_2",
					"platform": "instagram",
					"text": "Edited comment",
					"createdAt": "2026-12-26T10:00:00Z",
					"updatedAt": "2026-12-26T10:05:00Z",
					"author": {
						"id": "u_9",
						"name": "Sam",
						"handle": "sam",
						"profilePicture": "javascript:alert(1)",
						"isOwner": true
					},
					"hidden": true,
					"liked": false,
					"post": {
						"excerpt": "Launch post",
						"url": "https://evil.example/phish"
					}
				}
			}
		}`)

		ev, ok, err := ParseWebhookCommentEvent(raw)
		require.NoError(t, err)
		require.True(t, ok)
		require.Equal(t, "comment.updated", ev.Type)
		require.Equal(t, "acc_1", ev.ZernioAccountID)
		require.Equal(t, "post_9", ev.PostID)
		require.Equal(t, "Launch post", ev.PostExcerpt)
		require.Empty(t, ev.PostURL)
		require.Equal(t, "Edited comment", ev.Comment.Text)
		require.Equal(t, "2026-12-26T10:05:00Z", ev.Comment.UpdatedAt)
		require.Empty(t, ev.Comment.AuthorAvatarURL)
		require.True(t, ev.Comment.IsOurs)
		require.True(t, ev.Comment.Hidden)
		require.False(t, ev.Comment.Liked)
		require.True(t, ev.Comment.LikeStateKnown)
		require.False(t, ev.Comment.Deleted)
	})

	t.Run("comment.deleted sets Deleted=true with composite or split fields", func(t *testing.T) {
		for _, tc := range []struct {
			name string
			raw  string
		}{
			{
				name: "composite id",
				raw:  `{"id":"evt_del_1","type":"comment.deleted","apiVersion":2,"data":{"object":{"id":"acc_1:post_9:cmt_3","accountId":"acc_1","platform":"facebook","platformPostId":"post_9"}}}`,
			},
			{
				name: "accountId + platformPostId + commentId",
				raw:  `{"id":"evt_del_1","type":"comment.deleted","apiVersion":2,"data":{"object":{"accountId":"acc_1","platform":"facebook","platformPostId":"post_9","commentId":"cmt_3"}}}`,
			},
		} {
			t.Run(tc.name, func(t *testing.T) {
				ev, ok, err := ParseWebhookCommentEvent([]byte(tc.raw))
				require.NoError(t, err)
				require.True(t, ok)
				require.Equal(t, "comment.deleted", ev.Type)
				require.Equal(t, "acc_1", ev.ZernioAccountID)
				require.Equal(t, "facebook", ev.Platform)
				require.Equal(t, "post_9", ev.PostID)
				require.Equal(t, "acc_1:post_9:cmt_3", ev.Comment.ID)
				require.Equal(t, "post_9", ev.Comment.ConversationID)
				require.True(t, ev.Comment.Deleted)
			})
		}
	})

	t.Run("isLive and ad.isDarkPost flags preserved", func(t *testing.T) {
		raw := []byte(`{
			"id": "evt_flags",
			"type": "comment.received",
			"apiVersion": 2,
			"data": {
				"object": {
					"id": "acc_1:live_post:cmt_1",
					"platform": "instagram",
					"platformPostId": "live_post",
					"message": "Watching live!",
					"isLive": true,
					"ad": {"isDarkPost": true}
				}
			}
		}`)
		ev, ok, err := ParseWebhookCommentEvent(raw)
		require.NoError(t, err)
		require.True(t, ok)
		require.True(t, ev.IsLive)
		require.True(t, ev.IsDarkPostAd)
	})

	t.Run("non-comment v2 events ignored cleanly", func(t *testing.T) {
		for _, eventType := range []string{"webhook.test", "post.published", "message.received"} {
			raw := []byte(fmt.Sprintf(`{"id":"evt_ign","type":%q,"apiVersion":2,"test":true,"data":{"object":{"ping":true}}}`, eventType))
			ev, ok, err := ParseWebhookCommentEvent(raw)
			require.NoError(t, err)
			require.False(t, ok)
			require.Equal(t, "evt_ign", ev.EventID)
			require.Equal(t, eventType, ev.Type)
			require.True(t, ev.Test)
		}
	})

	t.Run("apiVersion != 2 rejected", func(t *testing.T) {
		for _, raw := range []string{
			`{"id":"evt_v1","type":"comment.received","apiVersion":1,"data":{"object":{"id":"acc:post:1","platform":"instagram"}}}`,
			`{"id":"evt_no_ver","type":"comment.received","data":{"object":{"id":"acc:post:1","platform":"instagram"}}}`,
			`{"id":"evt_v3","type":"webhook.test","apiVersion":3}`,
		} {
			_, ok, err := ParseWebhookCommentEvent([]byte(raw))
			require.ErrorIs(t, err, ErrUnsupportedWebhookVersion)
			require.False(t, ok)
		}
	})

	t.Run("invalid composite IDs or mismatches rejected", func(t *testing.T) {
		for _, raw := range []string{
			// accountId disagrees with composite id prefix
			`{"id":"evt_bad","type":"comment.received","apiVersion":2,"data":{"object":{"id":"other:post:1","accountId":"dest","platform":"instagram","platformPostId":"post"}}}`,
			// platformPostId disagrees with composite id middle segment
			`{"id":"evt_bad","type":"comment.received","apiVersion":2,"data":{"object":{"id":"dest:other_post:1","platform":"instagram","platformPostId":"post"}}}`,
			// invalid characters in composite id
			`{"id":"evt_bad","type":"comment.received","apiVersion":2,"data":{"object":{"id":"dest:post:bad id","platform":"instagram","platformPostId":"post"}}}`,
			// foreign parentId
			`{"id":"evt_bad","type":"comment.received","apiVersion":2,"data":{"object":{"id":"dest:post:2","parentId":"other:post:1","platform":"instagram","platformPostId":"post"}}}`,
			// unknown platform
			`{"id":"evt_bad","type":"comment.received","apiVersion":2,"data":{"object":{"id":"dest:post:1","platform":"myspace","platformPostId":"post"}}}`,
			// empty platform on comment.received
			`{"id":"evt_bad","type":"comment.received","apiVersion":2,"data":{"object":{"id":"dest:post:1","platformPostId":"post"}}}`,
			// unrecognized platform on comment.deleted
			`{"id":"evt_bad","type":"comment.deleted","apiVersion":2,"data":{"object":{"id":"dest:post:1","platform":"myspace"}}}`,
			// ambiguous multi-colon rest without explicit post ID
			`{"id":"evt_bad","type":"comment.received","apiVersion":2,"data":{"object":{"id":"dest:a:b:c","platform":"instagram"}}}`,
			// bare URN or AT-URI without comment ID suffix when explicit post ID omitted
			`{"id":"evt_bad","type":"comment.received","apiVersion":2,"data":{"object":{"id":"dest:urn:li:share:718293019283","platform":"linkedin"}}}`,
			`{"id":"evt_bad","type":"comment.received","apiVersion":2,"data":{"object":{"id":"dest:at://did:plc:abc/app.bsky.feed.post/3k1","platform":"bluesky"}}}`,
			// trailing colon in composite ID
			`{"id":"evt_bad","type":"comment.received","apiVersion":2,"data":{"object":{"id":"dest:post:1:","platform":"instagram","platformPostId":"post"}}}`,
			// foreign composite ID rejected even when accountId + platformPostId provided
			`{"id":"evt_bad","type":"comment.received","apiVersion":2,"data":{"object":{"commentId":"other:post:1","accountId":"dest","platform":"instagram","platformPostId":"post"}}}`,
			// flat vs nested account ID mismatch
			`{"id":"evt_bad","type":"comment.received","apiVersion":2,"data":{"object":{"id":"dest:post:1","accountId":"dest","account":{"id":"other"},"platform":"instagram"}}}`,
			// nested account.id vs account.accountId mismatch
			`{"id":"evt_bad","type":"comment.received","apiVersion":2,"data":{"object":{"id":"dest:post:1","account":{"id":"dest","accountId":"other"},"platform":"instagram"}}}`,
			// flat vs nested platform mismatch
			`{"id":"evt_bad","type":"comment.received","apiVersion":2,"data":{"object":{"id":"dest:post:1","platform":"instagram","account":{"platform":"facebook"}}}}`,
		} {
			_, ok, err := ParseWebhookCommentEvent([]byte(raw))
			require.ErrorIs(t, err, ErrInvalidWebhookPayload, "raw=%s", raw)
			require.False(t, ok)
		}
	})

	t.Run("identity resolution handles commentId, bare native colon IDs, and unambiguous URN/AT-URI parsing", func(t *testing.T) {
		for _, tc := range []struct {
			name      string
			raw       string
			wantAcct  string
			wantPost  string
			wantCmtID string
		}{
			{
				name:      "comment.received adopts commentId without explicit postId",
				raw:       `{"id":"evt_1","type":"comment.received","apiVersion":2,"data":{"object":{"commentId":"acc_1:post_9:cmt_2","platform":"instagram"}}}`,
				wantAcct:  "acc_1",
				wantPost:  "post_9",
				wantCmtID: "acc_1:post_9:cmt_2",
			},
			{
				name:      "comment.received prepends prefix to bare commentId",
				raw:       `{"id":"evt_2","type":"comment.received","apiVersion":2,"data":{"object":{"commentId":"cmt_2","accountId":"acc_1","platformPostId":"post_9","platform":"instagram"}}}`,
				wantAcct:  "acc_1",
				wantPost:  "post_9",
				wantCmtID: "acc_1:post_9:cmt_2",
			},
			{
				name:      "bare bluesky at:// comment ID prepended with account and post",
				raw:       `{"id":"evt_3","type":"comment.received","apiVersion":2,"data":{"object":{"commentId":"at://did:plc:def/app.bsky.feed.post/3k2","accountId":"acc_1","platformPostId":"at://did:plc:abc/app.bsky.feed.post/3k1","platform":"bluesky"}}}`,
				wantAcct:  "acc_1",
				wantPost:  "at://did:plc:abc/app.bsky.feed.post/3k1",
				wantCmtID: "acc_1:at://did:plc:abc/app.bsky.feed.post/3k1:at://did:plc:def/app.bsky.feed.post/3k2",
			},
			{
				name:      "bare linkedin urn: comment ID prepended with account and post",
				raw:       `{"id":"evt_4","type":"comment.deleted","apiVersion":2,"data":{"object":{"commentId":"urn:li:comment:(urn:li:ugcPost:718293019283,99)","accountId":"acc_1","platformPostId":"urn:li:ugcPost:718293019283","platform":"linkedin"}}}`,
				wantAcct:  "acc_1",
				wantPost:  "urn:li:ugcPost:718293019283",
				wantCmtID: "acc_1:urn:li:ugcPost:718293019283:urn:li:comment:(urn:li:ugcPost:718293019283,99)",
			},
			{
				name:      "unambiguous linkedin share URN parsed without explicit postId",
				raw:       `{"id":"evt_5","type":"comment.received","apiVersion":2,"data":{"object":{"id":"acc_1:urn:li:share:718293019283:cmt_88","platform":"linkedin"}}}`,
				wantAcct:  "acc_1",
				wantPost:  "urn:li:share:718293019283",
				wantCmtID: "acc_1:urn:li:share:718293019283:cmt_88",
			},
			{
				name:      "unambiguous linkedin activity URN with URN comment parsed without explicit postId",
				raw:       `{"id":"evt_6","type":"comment.received","apiVersion":2,"data":{"object":{"id":"acc_1:urn:li:activity:718293019283:urn:li:comment:(urn:li:activity:718293019283,5)","platform":"linkedin"}}}`,
				wantAcct:  "acc_1",
				wantPost:  "urn:li:activity:718293019283",
				wantCmtID: "acc_1:urn:li:activity:718293019283:urn:li:comment:(urn:li:activity:718293019283,5)",
			},
			{
				name:      "unambiguous bluesky AT-URI parsed without explicit postId",
				raw:       `{"id":"evt_7","type":"comment.received","apiVersion":2,"data":{"object":{"id":"acc_1:at://did:plc:abc/app.bsky.feed.post/3k1:at://did:plc:def/app.bsky.feed.post/3k2","platform":"bluesky"}}}`,
				wantAcct:  "acc_1",
				wantPost:  "at://did:plc:abc/app.bsky.feed.post/3k1",
				wantCmtID: "acc_1:at://did:plc:abc/app.bsky.feed.post/3k1:at://did:plc:def/app.bsky.feed.post/3k2",
			},
		} {
			t.Run(tc.name, func(t *testing.T) {
				ev, ok, err := ParseWebhookCommentEvent([]byte(tc.raw))
				require.NoError(t, err)
				require.True(t, ok)
				require.Equal(t, tc.wantAcct, ev.ZernioAccountID)
				require.Equal(t, tc.wantPost, ev.PostID)
				require.Equal(t, tc.wantCmtID, ev.Comment.ID)
				require.Equal(t, tc.wantPost, ev.Comment.ConversationID)
			})
		}
	})

	t.Run("dataTruncated, isOwnAccount, nested account, and comment.deleted without platform", func(t *testing.T) {
		// dataTruncated at envelope, data, and object levels
		for _, raw := range []string{
			`{"id":"e1","type":"comment.received","apiVersion":2,"dataTruncated":true,"data":{"object":{"id":"acc_1:post_1:cmt_1","platform":"instagram"}}}`,
			`{"id":"e2","type":"comment.received","apiVersion":2,"data":{"dataTruncated":true,"object":{"id":"acc_1:post_1:cmt_1","platform":"instagram"}}}`,
			`{"id":"e3","type":"comment.received","apiVersion":2,"data":{"object":{"id":"acc_1:post_1:cmt_1","platform":"instagram","dataTruncated":true}}}`,
		} {
			ev, ok, err := ParseWebhookCommentEvent([]byte(raw))
			require.NoError(t, err)
			require.True(t, ok)
			require.True(t, ev.Truncated)
		}

		// isOwnAccount on from, author, and object
		for _, raw := range []string{
			`{"id":"e4","type":"comment.received","apiVersion":2,"data":{"object":{"id":"acc_1:post_1:cmt_1","platform":"instagram","from":{"isOwnAccount":true}}}}`,
			`{"id":"e5","type":"comment.received","apiVersion":2,"data":{"object":{"id":"acc_1:post_1:cmt_1","platform":"instagram","author":{"isOwnAccount":true}}}}`,
			`{"id":"e6","type":"comment.received","apiVersion":2,"data":{"object":{"id":"acc_1:post_1:cmt_1","platform":"instagram","isOwnAccount":true}}}`,
		} {
			ev, ok, err := ParseWebhookCommentEvent([]byte(raw))
			require.NoError(t, err)
			require.True(t, ok)
			require.True(t, ev.Comment.IsOurs)
		}

		// nested account object resolves accountId and platform (object-level and top-level)
		ev, ok, err := ParseWebhookCommentEvent([]byte(`{"id":"e7","type":"comment.received","apiVersion":2,"data":{"object":{"commentId":"cmt_1","platformPostId":"post_1","account":{"accountId":"acc_9","platform":"twitter"}}}}`))
		require.NoError(t, err)
		require.True(t, ok)
		require.Equal(t, "acc_9", ev.ZernioAccountID)
		require.Equal(t, "x", ev.Platform)
		require.Equal(t, "acc_9:post_1:cmt_1", ev.Comment.ID)

		evTop, ok, err := ParseWebhookCommentEvent([]byte(`{"id":"e8","type":"comment.received","apiVersion":2,"account":{"id":"acc_8","platform":"facebook"},"data":{"object":{"commentId":"cmt_2","platformPostId":"post_2"}}}`))
		require.NoError(t, err)
		require.True(t, ok)
		require.Equal(t, "acc_8", evTop.ZernioAccountID)
		require.Equal(t, "facebook", evTop.Platform)
		require.Equal(t, "acc_8:post_2:cmt_2", evTop.Comment.ID)

		// comment.deleted allows empty platform
		evDel, ok, err := ParseWebhookCommentEvent([]byte(`{"id":"e9","type":"comment.deleted","apiVersion":2,"data":{"object":{"id":"acc_1:post_1:cmt_9"}}}`))
		require.NoError(t, err)
		require.True(t, ok)
		require.Empty(t, evDel.Platform)
		require.True(t, evDel.Comment.Deleted)
		require.Equal(t, "acc_1:post_1:cmt_9", evDel.Comment.ID)
	})
}

func TestSafeHTTPSURL(t *testing.T) {
	require.Equal(t, "https://pbs.twimg.com/profile_images/1/ada.jpg", safeHTTPSURL("https://pbs.twimg.com/profile_images/1/ada.jpg"))

	longURL := "https://cdn.example.com/" + strings.Repeat("a", 2048)
	for _, rejected := range []string{
		"",
		"http://cdn.example.com/a.jpg",
		"javascript:alert(1)",
		"https://user:pass@cdn.example.com/a.jpg",
		"https://cdn.example.com/a.jpg#frag",
		"https://cdn.example.com:8443/a.jpg",
		"https://cdn.example.com:443/a.jpg",
		"https://cdn.example.com:/a.jpg",
		"https://127.0.0.1/a.jpg",
		"https://169.254.169.254/latest/meta-data/",
		"https://[::1]/a.jpg",
		"https://[2001:db8::1]/a.jpg",
		"https://localhost/a.jpg",
		"https://localhost./a.jpg",
		"https://sub.localhost/a.jpg",
		"https://printer.local/a.jpg",
		"https://metadata.google.internal/a.jpg",
		"https://intranet/a.jpg",
		"https://intranet./a.jpg",
		longURL,
	} {
		require.Empty(t, safeHTTPSURL(rejected), "expected rejected URL: %q", rejected)
	}
}

func TestWebhookCommentParityWithListComments(t *testing.T) {
	for _, tc := range []struct {
		name     string
		provider string
		wire     string
		postID   string
		parentID string
		cmtID    string
	}{
		{
			name:     "instagram reply",
			provider: "instagram",
			wire:     "instagram",
			postID:   "17895695668004550",
			parentID: "dest:17895695668004550:17895695668004999",
			cmtID:    "dest:17895695668004550:17895695668005001",
		},
		{
			name:     "linkedin URN post with colons",
			provider: "linkedin",
			wire:     "linkedin",
			postID:   "urn:li:share:718293019283",
			parentID: "",
			cmtID:    "dest:urn:li:share:718293019283:cmt_88",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			commentJSON := fmt.Sprintf(`{
				"id": %q,
				"platform": %q,
				"parentId": %q,
				"message": "Excited to try this!",
				"createdTime": "2026-12-26T11:30:00Z",
				"from": {"id": "author_7", "name": "Casey", "username": "casey", "isOwner": false},
				"canReply": true,
				"canHide": false,
				"canDelete": true,
				"canLike": true,
				"isHidden": false,
				"isLiked": true
			}`, tc.cmtID, tc.wire, tc.parentID)

			f := mockAccount(t, tc.provider, exchange{
				request: "GET /v2/comments?accountId=dest&limit=100&postId=" + urlQueryEscape(tc.postID),
				status:  200,
				body:    `{"pagination":{"hasMore":false},"data":[` + commentJSON + `]}`,
			})
			listed, err := f.ListComments(t.Context(), "", "user", tc.postID)
			require.NoError(t, err)
			require.Len(t, listed, 1)

			webhookJSON := fmt.Sprintf(`{
				"id": "evt_parity_1",
				"type": "comment.received",
				"apiVersion": 2,
				"data": {
					"object": %s
				}
			}`, injectField(commentJSON, fmt.Sprintf(`"platformPostId":%q`, tc.postID)))

			ev, ok, err := ParseWebhookCommentEvent([]byte(webhookJSON))
			require.NoError(t, err)
			require.True(t, ok)

			// Critical parity: identical composite Comment.ID and ConversationID.
			require.Equal(t, listed[0].ID, ev.Comment.ID)
			require.Equal(t, listed[0].ConversationID, ev.Comment.ConversationID)
			require.Equal(t, listed[0].ParentID, ev.Comment.ParentID)
			require.Equal(t, listed[0].AuthorID, ev.Comment.AuthorID)
			require.Equal(t, listed[0].AuthorName, ev.Comment.AuthorName)
			require.Equal(t, listed[0].AuthorHandle, ev.Comment.AuthorHandle)
			require.Equal(t, listed[0].Text, ev.Comment.Text)
			require.Equal(t, listed[0].CreatedAt, ev.Comment.CreatedAt)
			require.Equal(t, listed[0].IsOurs, ev.Comment.IsOurs)
			require.Equal(t, listed[0].Hidden, ev.Comment.Hidden)
			require.Equal(t, listed[0].Liked, ev.Comment.Liked)
			require.Equal(t, listed[0].CanReply, ev.Comment.CanReply)
			require.Equal(t, listed[0].CanDelete, ev.Comment.CanDelete)
			require.Equal(t, listed[0].CanLike, ev.Comment.CanLike)
			require.Equal(t, listed[0].CanUnlike, ev.Comment.CanUnlike)
		})
	}
}

func urlQueryEscape(s string) string {
	// url.Values.Encode escapes ':' as %3A.
	var b []byte
	for i := 0; i < len(s); i++ {
		if s[i] == ':' {
			b = append(b, "%3A"...)
		} else {
			b = append(b, s[i])
		}
	}
	return string(b)
}

func injectField(objectJSON, field string) string {
	// Inserts a JSON key:value right after the opening brace.
	for i := 0; i < len(objectJSON); i++ {
		if objectJSON[i] == '{' {
			return objectJSON[:i+1] + field + "," + objectJSON[i+1:]
		}
	}
	return objectJSON
}
