package platform

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestFacebookReadWebhookCommentHappyPathAndAliases(t *testing.T) {
	originalClient := httpClient
	t.Cleanup(func() { httpClient = originalClient })

	requests := 0
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		requests++
		require.Equal(t, http.MethodGet, req.Method)
		require.Equal(t, "Bearer page-token", req.Header.Get("Authorization"))
		switch {
		case strings.HasSuffix(req.URL.Path, "/comment-1"):
			require.Equal(t, facebookWebhookCommentFields, req.URL.Query().Get("fields"))
			require.Contains(t, req.URL.Query().Get("fields"), "object{id}")
			return jsonResponse(req, `{
				"id": "comment-1",
				"message": "Love this launch!",
				"created_time": "2026-10-24T10:00:00+0000",
				"from": {
					"id": "fan-42",
					"name": "Alice Fan",
					"picture": {"data": {"url": "https://cdn.example/alice.jpg"}}
				},
				"parent": {"id": "parent-9"},
				"is_hidden": false,
				"can_comment": true,
				"can_hide": true,
				"can_remove": false,
				"permalink_url": "https://www.facebook.com/page-1/posts/post-1?comment_id=comment-1",
				"attachment": {
					"type": "photo",
					"title": "Screenshot",
					"url": "https://www.facebook.com/photo/?fbid=777",
					"media": {"image": {"src": "https://cdn.example/photo.jpg"}}
				}
			}`), nil
		case strings.HasSuffix(req.URL.Path, "/page-1_post-1"):
			require.Equal(t, facebookWebhookPostFields, req.URL.Query().Get("fields"))
			return jsonResponse(req, `{
				"id": "page-1_post-1",
				"permalink_url": "https://www.facebook.com/page-1/posts/post-1",
				"from": {"id": "page-1"},
				"attachments": {
					"data": [{
						"target": {"id": "photo-100"},
						"subattachments": {
							"data": [
								{"target": {"id": "photo-101"}},
								{"target": {"id": "photo-100"}},
								{"target": {"id": "page-1_post-1"}}
							]
						}
					}]
				}
			}`), nil
		default:
			t.Fatalf("unexpected request: %s", req.URL.String())
			return nil, nil
		}
	})}

	var reader FacebookWebhookCommentReader = NewFacebookAdapter("", "", "")
	comment, permalink, aliases, err := reader.ReadFacebookWebhookComment(context.Background(), "page-token", "page-1", "comment-1", "page-1_post-1")
	require.NoError(t, err)
	require.Equal(t, 2, requests)
	require.Equal(t, "comment-1", comment.ID)
	require.Equal(t, "parent-9", comment.ParentID)
	require.Equal(t, "page-1_post-1", comment.ConversationID)
	require.Equal(t, "fan-42", comment.AuthorID)
	require.Equal(t, "Alice Fan", comment.AuthorName)
	require.Equal(t, "https://cdn.example/alice.jpg", comment.AuthorAvatarURL)
	require.Equal(t, "Love this launch!", comment.Text)
	require.Equal(t, "2026-10-24T10:00:00+0000", comment.CreatedAt)
	require.False(t, comment.IsOurs)
	require.True(t, comment.CanReply)
	require.True(t, comment.CanHide)
	require.False(t, comment.CanDelete)
	require.Equal(t, []CommentAttachment{{
		Type:      "image",
		URL:       "https://www.facebook.com/photo/?fbid=777",
		Name:      "Screenshot",
		Thumbnail: "https://cdn.example/photo.jpg",
	}}, comment.Attachments)
	require.Equal(t, "https://www.facebook.com/page-1/posts/post-1", permalink)
	require.Equal(t, []string{"photo-100", "photo-101"}, aliases)
}

func TestFacebookReadWebhookCommentDetectsOwnCommentAndSanitizesURLs(t *testing.T) {
	originalClient := httpClient
	t.Cleanup(func() { httpClient = originalClient })

	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		if strings.HasSuffix(req.URL.Path, "/comment-own") {
			return jsonResponse(req, `{
				"id": "comment-own",
				"message": "Thanks everyone!",
				"created_time": "2026-10-24T10:05:00+0000",
				"from": {
					"id": "page-1",
					"name": "My Page",
					"picture": {"data": {"url": "javascript:alert(1)"}}
				},
				"can_comment": true,
				"can_hide": false,
				"permalink_url": "https://www.facebook.com/page-1/posts/post-1?comment_id=comment-own"
			}`), nil
		}
		return jsonResponse(req, `{
			"id": "page-1_post-1",
			"permalink_url": "http://insecure.example/post",
			"from": {"id": "page-1"}
		}`), nil
	})}

	comment, permalink, aliases, err := NewFacebookAdapter("", "", "").ReadFacebookWebhookComment(context.Background(), "page-token", "page-1", "comment-own", "page-1_post-1")
	require.NoError(t, err)
	require.True(t, comment.IsOurs)
	require.True(t, comment.CanDelete, "omitted can_remove defaults to deletable")
	require.Empty(t, comment.AuthorAvatarURL, "unsafe avatar URL must be dropped")
	require.Equal(t, "page-1_post-1", comment.ConversationID)
	require.Equal(t, "https://www.facebook.com/page-1/posts/post-1?comment_id=comment-own", permalink)
	require.Empty(t, aliases)
}

func TestFacebookReadWebhookCommentRejectsWrongPageOrMismatchedIdentity(t *testing.T) {
	cases := []struct {
		name        string
		commentJSON string
		postJSON    string
	}{
		{
			name:        "post owned by another page",
			commentJSON: `{"id":"c1","message":"Hi","created_time":"2026-10-24T10:00:00+0000","from":{"id":"fan","name":"Fan"}}`,
			postJSON:    `{"id":"page-1_post-1","permalink_url":"https://www.facebook.com/other/posts/1","from":{"id":"other-page"}}`,
		},
		{
			name:        "post missing owner",
			commentJSON: `{"id":"c1","message":"Hi","created_time":"2026-10-24T10:00:00+0000","from":{"id":"fan","name":"Fan"}}`,
			postJSON:    `{"id":"page-1_post-1","permalink_url":"https://www.facebook.com/page-1/posts/1"}`,
		},
		{
			name:        "post id mismatch",
			commentJSON: `{"id":"c1","message":"Hi","created_time":"2026-10-24T10:00:00+0000","from":{"id":"fan","name":"Fan"}}`,
			postJSON:    `{"id":"page-1_other","from":{"id":"page-1"}}`,
		},
		{
			name:        "comment id mismatch",
			commentJSON: `{"id":"different","message":"Hi","created_time":"2026-10-24T10:00:00+0000"}`,
			postJSON:    `{"id":"page-1_post-1","from":{"id":"page-1"}}`,
		},
		{
			name:        "comment missing created_time",
			commentJSON: `{"id":"c1","message":"Hi"}`,
			postJSON:    `{"id":"page-1_post-1","from":{"id":"page-1"}}`,
		},
		{
			name:        "comment object belongs to unrelated post",
			commentJSON: `{"id":"c1","message":"Hi","created_time":"2026-10-24T10:00:00+0000","object":{"id":"other-post-99"}}`,
			postJSON:    `{"id":"page-1_post-1","from":{"id":"page-1"}}`,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			originalClient := httpClient
			t.Cleanup(func() { httpClient = originalClient })

			httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
				if strings.HasSuffix(req.URL.Path, "/c1") {
					return jsonResponse(req, tc.commentJSON), nil
				}
				return jsonResponse(req, tc.postJSON), nil
			})}

			_, _, _, err := NewFacebookAdapter("", "", "").ReadFacebookWebhookComment(context.Background(), "page-token", "page-1", "c1", "page-1_post-1")
			require.Error(t, err)
		})
	}
}

func TestFacebookReadWebhookCommentRejectsMissingOrMalformedIDs(t *testing.T) {
	originalClient := httpClient
	t.Cleanup(func() { httpClient = originalClient })

	calls := 0
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		calls++
		t.Fatalf("unexpected network call: %s", req.URL.String())
		return nil, nil
	})}

	adapter := NewFacebookAdapter("", "", "")
	for _, tc := range []struct {
		name, pageID, commentID, postID string
	}{
		{name: "empty pageID", pageID: "", commentID: "c1", postID: "p1"},
		{name: "empty commentID", pageID: "page-1", commentID: "", postID: "p1"},
		{name: "empty postID", pageID: "page-1", commentID: "c1", postID: ""},
		{name: "path traversal commentID", pageID: "page-1", commentID: "../me", postID: "p1"},
		{name: "slash in postID", pageID: "page-1", commentID: "c1", postID: "p1/comments"},
		{name: "query injection in commentID", pageID: "page-1", commentID: "c1?fields=all", postID: "p1"},
		{name: "whitespace in pageID", pageID: "page 1", commentID: "c1", postID: "p1"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, _, _, err := adapter.ReadFacebookWebhookComment(context.Background(), "page-token", tc.pageID, tc.commentID, tc.postID)
			require.Error(t, err)
		})
	}
	require.Zero(t, calls)
}

func TestFacebookReadWebhookCommentObjectFieldFallbackOnlyOnGraph100(t *testing.T) {
	t.Run("falls back without object field on Graph #100", func(t *testing.T) {
		originalClient := httpClient
		t.Cleanup(func() { httpClient = originalClient })

		var commentFieldCalls []string
		httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
			if strings.HasSuffix(req.URL.Path, "/comment-1") {
				fields := req.URL.Query().Get("fields")
				commentFieldCalls = append(commentFieldCalls, fields)
				if len(commentFieldCalls) == 1 {
					require.Contains(t, fields, "object{id}")
					return jsonResponseWithStatus(req, http.StatusBadRequest, `{"error":{"message":"(#100) Tried accessing nonexisting field (object) on node type (Comment)","type":"OAuthException","code":100}}`), nil
				}
				require.Equal(t, facebookWebhookCommentFallbackFields, fields)
				require.NotContains(t, fields, "object{id}")
				return jsonResponse(req, `{
					"id": "comment-1",
					"message": "Fallback comment",
					"created_time": "2026-10-24T10:00:00+0000",
					"from": {"id": "fan-1", "name": "Fan"}
				}`), nil
			}
			return jsonResponse(req, `{"id":"page-1_post-1","permalink_url":"https://www.facebook.com/page-1/posts/post-1","from":{"id":"page-1"}}`), nil
		})}

		comment, permalink, _, err := NewFacebookAdapter("", "", "").ReadFacebookWebhookComment(context.Background(), "page-token", "page-1", "comment-1", "page-1_post-1")
		require.NoError(t, err)
		require.Len(t, commentFieldCalls, 2)
		require.Equal(t, "Fallback comment", comment.Text)
		require.Equal(t, "https://www.facebook.com/page-1/posts/post-1", permalink)
	})

	for _, tc := range []struct {
		name   string
		status int
		body   string
	}{
		{
			name:   "Graph 100 subcode 33 unavailable object does not retry",
			status: http.StatusBadRequest,
			body:   `{"error":{"message":"Unsupported get request","type":"GraphMethodException","code":100,"error_subcode":33}}`,
		},
		{
			name:   "Graph 200 permission error does not retry",
			status: http.StatusBadRequest,
			body:   `{"error":{"message":"Permissions error","type":"OAuthException","code":200}}`,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			originalClient := httpClient
			t.Cleanup(func() { httpClient = originalClient })

			calls := 0
			httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
				calls++
				return jsonResponseWithStatus(req, tc.status, tc.body), nil
			})}

			_, _, _, err := NewFacebookAdapter("", "", "").ReadFacebookWebhookComment(context.Background(), "page-token", "page-1", "comment-1", "page-1_post-1")
			require.Error(t, err)
			require.Equal(t, 1, calls)
		})
	}
}

func TestFacebookReadWebhookCommentPostFieldFallbacksAndSymmetricIdentity(t *testing.T) {
	t.Run("falls back to node-safe fields then link on Graph #100", func(t *testing.T) {
		originalClient := httpClient
		t.Cleanup(func() { httpClient = originalClient })

		var postFieldCalls []string
		httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
			if strings.HasSuffix(req.URL.Path, "/comment-1") {
				return jsonResponse(req, `{
					"id": "comment-1",
					"message": "Video comment",
					"created_time": "2026-10-24T10:00:00+0000",
					"from": {"id": "fan-1", "name": "Fan"},
					"object": {"id": "page-1_video-42"}
				}`), nil
			}
			fields := req.URL.Query().Get("fields")
			postFieldCalls = append(postFieldCalls, fields)
			switch len(postFieldCalls) {
			case 1:
				require.Equal(t, facebookWebhookPostFields, fields)
				return jsonResponseWithStatus(req, http.StatusBadRequest, `{"error":{"message":"(#100) Tried accessing nonexisting field (attachments)","code":100}}`), nil
			case 2:
				require.Equal(t, facebookWebhookPostNodeSafeFields, fields)
				return jsonResponseWithStatus(req, http.StatusBadRequest, `{"error":{"message":"(#100) Tried accessing nonexisting field (permalink_url)","code":100}}`), nil
			case 3:
				require.Equal(t, facebookWebhookPostLinkFallbackFields, fields)
				return jsonResponse(req, `{
					"id": "video-42",
					"from": {"id": "page-1"},
					"link": "https://www.facebook.com/page-1/videos/video-42"
				}`), nil
			default:
				t.Fatalf("unexpected post call %d", len(postFieldCalls))
				return nil, nil
			}
		})}

		comment, permalink, aliases, err := NewFacebookAdapter("", "", "").ReadFacebookWebhookComment(context.Background(), "page-token", "page-1", "comment-1", "video-42")
		require.NoError(t, err)
		require.Equal(t, []string{facebookWebhookPostFields, facebookWebhookPostNodeSafeFields, facebookWebhookPostLinkFallbackFields}, postFieldCalls)
		require.Equal(t, "video-42", comment.ConversationID)
		require.Equal(t, "https://www.facebook.com/page-1/videos/video-42", permalink)
		require.Equal(t, []string{"page-1_video-42"}, aliases)
	})

	t.Run("fallback still enforces post owner and post ID", func(t *testing.T) {
		originalClient := httpClient
		t.Cleanup(func() { httpClient = originalClient })

		postCalls := 0
		httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
			if strings.HasSuffix(req.URL.Path, "/comment-1") {
				return jsonResponse(req, `{"id":"comment-1","message":"Hi","created_time":"2026-10-24T10:00:00+0000"}`), nil
			}
			postCalls++
			if postCalls == 1 {
				return jsonResponseWithStatus(req, http.StatusBadRequest, `{"error":{"code":100}}`), nil
			}
			return jsonResponse(req, `{"id":"video-42","from":{"id":"other-page"},"permalink_url":"https://www.facebook.com/other/videos/42"}`), nil
		})}

		_, _, _, err := NewFacebookAdapter("", "", "").ReadFacebookWebhookComment(context.Background(), "page-token", "page-1", "comment-1", "video-42")
		require.Error(t, err)
	})

	t.Run("symmetric identity helper checks page prefix in both directions", func(t *testing.T) {
		require.True(t, matchesFacebookPostIdentity("page-1", "page-1_post-1", "page-1_post-1", nil))
		require.True(t, matchesFacebookPostIdentity("page-1", "page-1_post-1", "post-1", nil))
		require.True(t, matchesFacebookPostIdentity("page-1", "post-1", "page-1_post-1", nil))
		require.True(t, matchesFacebookPostIdentity("page-1", "post-1", "page-1_photo-9", []string{"photo-9"}))
		require.True(t, matchesFacebookPostIdentity("page-1", "post-1", "photo-9", []string{"page-1_photo-9"}))
		require.False(t, matchesFacebookPostIdentity("page-1", "page-1_post-1", "page-2_post-1", nil))
		require.False(t, matchesFacebookPostIdentity("page-1", "page-1_post-1", "other-post", []string{"photo-9"}))
		require.False(t, matchesFacebookPostIdentity("page-1", "page-1_post-1", "", []string{"photo-9"}))
	})
}
