package platform

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestFacebookAndLinkedInFirstCommentReuseCommentPath(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()

	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		if strings.Contains(req.URL.Host, "linkedin") {
			return jsonResponse(req, `{"id":"1","commentUrn":"urn:li:comment:(urn:li:activity:1,2)"}`), nil
		}
		return jsonResponse(req, `{"id":"fb-comment-1"}`), nil
	})}

	fbID, err := (&FacebookAdapter{graphVersion: "v25.0"}).PostFirstComment(context.Background(), "token", "page-1", "post-1", "First!")
	require.NoError(t, err)
	require.Equal(t, "fb-comment-1", fbID)

	liID, err := (&LinkedInAdapter{}).PostFirstComment(context.Background(), "token", "urn:li:person:1", "urn:li:share:1", "First!")
	require.NoError(t, err)
	require.Equal(t, "urn:li:comment:(urn:li:activity:1,2)", liID)
}

func TestLinkedInFirstCommentStoppedBetweenRetriesIsStillRefused(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()
	ctx, cancel := context.WithCancel(t.Context())
	requests := 0
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		requests++
		// The worker stops while the next try waits for LinkedIn to catch up.
		time.AfterFunc(20*time.Millisecond, cancel)
		response := jsonResponse(req, `{"message":"not found"}`)
		response.StatusCode = http.StatusNotFound
		return response, nil
	})}

	_, err := (&LinkedInAdapter{}).PostFirstComment(ctx, "token", "urn:li:person:1", "urn:li:share:1", "First!")
	require.Error(t, err)
	require.Equal(t, 1, requests)
	require.True(t, FirstCommentRefused("linkedin", err), "the only answer refused the comment: %v", err)
}

func TestFirstCommentRefusedNeedsProof(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, provider string
		err            error
		refused        bool
	}{
		{"refused", "instagram", &HTTPError{StatusCode: http.StatusBadRequest}, true},
		{"Instagram rate limit", "instagram", &HTTPError{StatusCode: http.StatusTooManyRequests}, false},
		{"Facebook rate limit", "facebook", &HTTPError{StatusCode: http.StatusTooManyRequests}, false},
		{"YouTube rate limit", "youtube", &HTTPError{StatusCode: http.StatusTooManyRequests}, true},
		{"server error", "facebook", &HTTPError{StatusCode: http.StatusBadGateway}, false},
		{"lost answer", "linkedin", context.DeadlineExceeded, false},
	} {
		require.Equal(t, tc.refused, FirstCommentRefused(tc.provider, tc.err), tc.name)
	}
}
