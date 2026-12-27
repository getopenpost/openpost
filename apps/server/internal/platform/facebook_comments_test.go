package platform

import (
	"context"
	"net/http"
	"testing"

	"github.com/stretchr/testify/require"
)

// A link attachment has no image. Its own URL is the stable target.
func TestFacebookListCommentsKeepsLinkAttachments(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()

	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		return jsonResponse(req, `{"data":[{"id":"comment-1","message":"Read this","created_time":"2026-09-14T10:00:00+0000","from":{"id":"fan","name":"Fan"},"attachment":{"type":"share","url":"https://example.com/article"}}]}`), nil
	})}

	comments, err := NewFacebookAdapter("", "", "").ListComments(context.Background(), "page-token", "page-1", "page-1_post-1")

	require.NoError(t, err)
	require.Equal(t, "page-1_post-1", comments[0].ConversationID)
	require.Equal(t, []CommentAttachment{{Type: "link", URL: "https://example.com/article"}}, comments[0].Attachments)
	require.True(t, comments[0].CanDelete, "omitted can_remove defaults to deletable")
}

func TestFacebookListCommentsRequestsAndAppliesCanRemove(t *testing.T) {
	originalClient := httpClient
	t.Cleanup(func() { httpClient = originalClient })

	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		require.Contains(t, req.URL.Query().Get("fields"), "can_remove")
		return jsonResponse(req, `{"data":[
			{"id":"c1","message":"Blocked delete","created_time":"2026-09-14T10:00:00+0000","from":{"id":"fan","name":"Fan"},"can_remove":false},
			{"id":"c2","message":"Allowed delete","created_time":"2026-09-14T10:01:00+0000","from":{"id":"fan","name":"Fan"},"can_remove":true},
			{"id":"c3","message":"Default delete","created_time":"2026-09-14T10:02:00+0000","from":{"id":"fan","name":"Fan"}}
		]}`), nil
	})}

	comments, err := NewFacebookAdapter("", "", "").ListComments(context.Background(), "page-token", "page-1", "page-1_post-1")
	require.NoError(t, err)
	require.Len(t, comments, 3)
	require.False(t, comments[0].CanDelete)
	require.True(t, comments[1].CanDelete)
	require.True(t, comments[2].CanDelete)
}
