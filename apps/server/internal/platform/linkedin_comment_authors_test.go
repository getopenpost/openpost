package platform

import (
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

const linkedInCommentWithDecoratedActor = `{"elements":[{
	"id":"200","commentUrn":"urn:li:comment:(urn:li:activity:900,200)","actor":"urn:li:person:abc",
	"actor~":{"localizedFirstName":"Katrina","localizedLastName":"Stone","vanityName":"katrina",
		"profilePicture":{"displayImage~":{"elements":[{"identifiers":[{"identifier":"https://media.licdn.com/katrina.jpg"}]}]}}},
	"message":{"text":"Congrats"},"created":{"time":1764547200000}
}]}`

// LinkedIn names a commenter only by URN unless the request decorates the
// actor with a projection.
func TestLinkedInListCommentsNamesCommenters(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()

	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		if strings.Contains(req.URL.Query().Get("projection"), "actor~") {
			return jsonResponse(req, linkedInCommentWithDecoratedActor), nil
		}
		return jsonResponse(req, `{"elements":[{"id":"200","actor":"urn:li:person:abc","message":{"text":"Congrats"}}]}`), nil
	})}

	comments, err := NewLinkedInAdapter("", "", "", false).ListComments(t.Context(), "li-token", "urn:li:organization:1", "urn:li:activity:900")

	require.NoError(t, err)
	require.Len(t, comments, 1)
	require.Equal(t, "Katrina Stone", comments[0].AuthorName)
	require.Equal(t, "@katrina", comments[0].AuthorHandle)
	require.Equal(t, "https://media.licdn.com/katrina.jpg", comments[0].AuthorAvatarURL)
}

// Apps that LinkedIn refuses projections for still list comments.
func TestLinkedInListCommentsFallsBackWithoutProjection(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()

	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		if req.URL.Query().Get("projection") != "" {
			return jsonResponseWithStatus(req, http.StatusBadRequest, `{"status":400,"code":"ILLEGAL_ARGUMENT","message":"Invalid projection"}`), nil
		}
		return jsonResponse(req, `{"elements":[{"id":"200","actor":"urn:li:person:abc","message":{"text":"Congrats"}}]}`), nil
	})}

	comments, err := NewLinkedInAdapter("", "", "", false).ListComments(t.Context(), "li-token", "urn:li:organization:1", "urn:li:activity:900")

	require.NoError(t, err)
	require.Len(t, comments, 1)
	require.Equal(t, "Congrats", comments[0].Text)
	require.Empty(t, comments[0].AuthorName)
}
