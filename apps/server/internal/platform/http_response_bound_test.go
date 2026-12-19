package platform

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// oversizedProviderBody returns a body one byte over the shared provider
// response bound.
func oversizedProviderBody() io.Reader {
	return strings.NewReader(strings.Repeat("x", maxProviderResponseBytes+1))
}

func oversizedStubResponse(_ *http.Request) (*http.Response, error) {
	return &http.Response{
		StatusCode: http.StatusOK,
		Header:     http.Header{},
		Body:       io.NopCloser(oversizedProviderBody()),
	}, nil
}

// withOversizedProviderClient swaps the shared provider client for a stub
// transport that serves a body over the bound.
func withOversizedProviderClient(t *testing.T) {
	t.Helper()
	original := httpClient
	httpClient = &http.Client{Transport: roundTripFunc(oversizedStubResponse)}
	t.Cleanup(func() { httpClient = original })
}

func TestPinterestVideoUploadRejectsOversizedResponse(t *testing.T) {
	withOversizedProviderClient(t)
	session := pinterestUploadSession{
		UploadURL:        "https://uploads.s3.amazonaws.com/bucket",
		UploadParameters: map[string]string{"key": "value"},
	}
	err := uploadPinterestVideo(context.Background(), session, UploadMediaRequest{}, strings.NewReader("video-bytes"))
	require.ErrorContains(t, err, "provider response exceeds")
}

func TestMediaDeadlineLeavesAPICallsShort(t *testing.T) {
	original := httpClient
	defer func() { httpClient = original }()
	var deadlines []time.Duration
	httpClient = &http.Client{Timeout: 30 * time.Second, Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		end, ok := r.Context().Deadline()
		require.True(t, ok)
		deadlines = append(deadlines, time.Until(end))
		return jsonResponse(r, `{}`), nil
	})}
	_, err := DoMultipart(t.Context(), "https://provider.test/media", "file", strings.NewReader("bytes"), "image.jpg", nil, nil)
	require.NoError(t, err)
	_, err = DoRequest(t.Context(), "GET", "https://provider.test/me", nil, nil)
	require.NoError(t, err)
	youtube := NewYouTubeAdapter("client", "secret", "https://app.example/callback")
	require.NoError(t, youtube.insertYouTubeCaption(t.Context(), "token", "video", UploadMediaRequest{
		Settings: map[string]any{"caption_language": "en"}, CaptionFilename: "en.vtt",
		CaptionMimeType: "text/vtt", CaptionSize: 7, CaptionReader: strings.NewReader("WEBVTT\n"),
	}))
	require.NoError(t, youtube.setYouTubeThumbnail(t.Context(), "token", "video", UploadMediaRequest{
		ThumbnailMimeType: "image/jpeg", ThumbnailSize: 5, ThumbnailReader: strings.NewReader("cover"),
	}))
	require.Len(t, deadlines, 4)
	require.LessOrEqual(t, deadlines[1], 30*time.Second)
	for _, index := range []int{0, 2, 3} {
		require.Greater(t, deadlines[index], time.Minute)
		require.LessOrEqual(t, deadlines[index], 10*time.Minute)
	}
}
