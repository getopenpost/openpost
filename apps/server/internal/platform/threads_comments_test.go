package platform

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// A voice reply is audio, not an image.
func TestThreadsListCommentsMapsAudioReplies(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()

	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		return jsonResponse(req, `{"data":[{"id":"reply-audio","text":"","username":"fan","timestamp":"2026-09-14T10:00:00+0000","replied_to":{"id":"root-1"},"media_url":"https://cdn.example/reply.m4a","media_type":"AUDIO"}]}`), nil
	})}

	comments, err := NewThreadsAdapter("", "", "").ListComments(context.Background(), "threads-token", "user-1", "root-1")

	require.NoError(t, err)
	require.Equal(t, "root-1", comments[0].ConversationID)
	require.Equal(t, []CommentAttachment{{Type: "audio", URL: "https://cdn.example/reply.m4a"}}, comments[0].Attachments)
}

// Threads returns a reply author's picture only when asked, and only on direct
// replies. A nested reply by the same author reuses the picture.
func TestThreadsListCommentsCarriesAuthorPictures(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()

	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		if !strings.Contains(req.URL.Query().Get("fields"), "profile_picture_url") {
			return jsonResponse(req, `{"data":[{"id":"r1","username":"katrina","replied_to":{"id":"root-1"}}]}`), nil
		}
		return jsonResponse(req, `{"data":[
			{"id":"r1","username":"katrina","replied_to":{"id":"root-1"},"profile_picture_url":"https://cdn.example/katrina.jpg"},
			{"id":"r2","username":"rodrgds","replied_to":{"id":"r1"},"is_reply_owned_by_me":true},
			{"id":"r3","username":"katrina","replied_to":{"id":"r2"}}
		]}`), nil
	})}

	comments, err := NewThreadsAdapter("", "", "").ListComments(context.Background(), "threads-token", "user-1", "root-1")

	require.NoError(t, err)
	require.Equal(t, "https://cdn.example/katrina.jpg", comments[0].AuthorAvatarURL)
	require.Empty(t, comments[1].AuthorAvatarURL)
	require.Equal(t, "https://cdn.example/katrina.jpg", comments[2].AuthorAvatarURL)
}
