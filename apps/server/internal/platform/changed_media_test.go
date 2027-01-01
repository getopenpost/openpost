package platform

import (
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"testing/iotest"

	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/stretchr/testify/require"
)

// changedMedia ends the way a stored file does when it fails its check.
func changedMedia() io.Reader {
	return io.MultiReader(strings.NewReader("video"), iotest.ErrReader(mediastore.ErrObjectChanged))
}

//nolint:paralleltest // replaces the shared HTTP client
func TestAChangedFileStaysRecognisableThroughTheHTTPClient(t *testing.T) {
	original := httpClient
	t.Cleanup(func() { httpClient = original })
	httpClient = &http.Client{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, err := io.Copy(io.Discard, r.Body); err == nil {
			w.WriteHeader(http.StatusOK)
		}
	}))
	t.Cleanup(server.Close)
	body := func() (io.ReadCloser, error) { return io.NopCloser(changedMedia()), nil }
	media, err := body()
	require.NoError(t, err)
	_, err = DoRequest(t.Context(), http.MethodPut, server.URL+"/?access_token=secret", &mediaBody{ReadCloser: media, size: 10, reopen: body}, nil)
	require.ErrorIs(t, err, mediastore.ErrObjectChanged)
	require.NotContains(t, err.Error(), "secret")
}

//nolint:paralleltest // replaces the shared HTTP client
func TestFacebookDoesNotResumeAChangedVideo(t *testing.T) {
	original := httpClient
	t.Cleanup(func() { httpClient = original })
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		body, err := io.ReadAll(req.Body)
		if err != nil {
			return nil, err
		}
		form, _ := url.ParseQuery(string(body))
		require.Equal(t, "start", form.Get("upload_phase"), "a refused file is never finished")
		return jsonResponse(req, `{"video_id":"video-1","upload_url":"https://rupload.facebook.com/video-1"}`), nil
	})}
	result, err := NewFacebookAdapter("", "", "").PublishWithMedia(t.Context(), "page-token", "page-1", &PublishRequest{
		Profile: "short_video", OutputProfile: "facebook.reel", Media: []MediaItem{{ID: "media-1", MimeType: "video/mp4"}},
	}, []UploadMediaRequest{{Reader: changedMedia(), Size: 10, MimeType: "video/mp4", Filename: "clip.mp4"}})
	require.ErrorIs(t, err, mediastore.ErrObjectChanged)
	require.Equal(t, RefusalNotSent, result.RefusalProof())
}
