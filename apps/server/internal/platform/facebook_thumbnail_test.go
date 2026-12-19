package platform

import (
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestFacebookPreferredThumbnail(t *testing.T) {
	original := httpClient
	defer func() { httpClient = original }()
	ready := false
	uploads := 0
	httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.Method == http.MethodGet {
			require.True(t, strings.HasSuffix(r.URL.Path, "/video-123"))
			require.Equal(t, "status", r.URL.Query().Get("fields"))
			if !ready {
				return jsonResponse(r, `{"status":{"video_status":"processing"}}`), nil
			}
			return jsonResponse(r, `{"status":{"video_status":"ready"}}`), nil
		}
		uploads++
		require.True(t, strings.HasSuffix(r.URL.Path, "/video-123/thumbnails"))
		require.Equal(t, "POST", r.Method)
		require.Equal(t, "true", r.FormValue("is_preferred"))
		require.Equal(t, "Bearer page-token", r.Header.Get("Authorization"))
		image, _, err := r.FormFile("source")
		require.NoError(t, err)
		defer image.Close()
		body, err := io.ReadAll(image)
		require.NoError(t, err)
		require.Equal(t, "my cover", string(body))
		if uploads == 1 {
			return jsonResponse(r, `{"success":false}`), nil
		}
		return jsonResponse(r, `{"success":true}`), nil
	})}
	upload := func() error {
		return NewFacebookAdapter("", "", "").SetVideoThumbnail(t.Context(), "page-token", "video-123", "image/jpeg", strings.NewReader("my cover"))
	}
	require.ErrorIs(t, upload(), ErrFacebookVideoProcessing)
	require.Zero(t, uploads)
	ready = true
	require.Error(t, upload())
	require.NoError(t, upload())
	require.Equal(t, 2, uploads)
}

func TestInstagramReelCoverURL(t *testing.T) {
	original := httpClient
	defer func() { httpClient = original }()
	httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		require.Equal(t, "REELS", r.FormValue("media_type"))
		require.Equal(t, "https://media.example/ig.jpg", r.FormValue("cover_url"))
		return jsonResponse(r, `{"id":"container"}`), nil
	})}
	req := &PublishRequest{Profile: "short_video", OutputProfile: "instagram.reel", Settings: map[string]any{"cover_media_id": "https://media.example/ig.jpg"}}
	id, err := NewInstagramAdapter("", "", "").createMediaContainer(t.Context(), "token", "ig-account", "caption", "https://media.example/video.mp4", true, false, req, nil, "")
	require.NoError(t, err)
	require.Equal(t, "container", id)
}

func TestFacebookFeedVideoKeepsVideoIdentityForCover(t *testing.T) {
	original := httpClient
	defer func() { httpClient = original }()
	httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		require.True(t, strings.HasSuffix(r.URL.Path, "/page/videos"))
		require.Equal(t, "https://media.example/video.mp4", r.FormValue("file_url"))
		return jsonResponse(r, `{"id":"video-id","post_id":"page_post-id"}`), nil
	})}
	result, err := NewFacebookAdapter("", "", "").Publish(t.Context(), "token", "page", &PublishRequest{
		Profile: "long_video", OutputProfile: "facebook.video", Media: []MediaItem{{MimeType: "video/mp4"}}, PlatformMediaIDs: []string{"https://media.example/video.mp4"},
	})
	require.NoError(t, err)
	require.Equal(t, "video-id", result.ExternalID)
}
