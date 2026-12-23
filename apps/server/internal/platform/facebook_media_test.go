package platform

import (
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func facebookUpload(mime, data string) UploadMediaRequest {
	return UploadMediaRequest{MimeType: mime, Size: int64(len(data)), Reader: strings.NewReader(data)}
}

func TestFacebookDirectGraphMedia(t *testing.T) {
	const photo = "jpeg\x00\xff"
	const video = "mp4\x00\xfe"
	for _, tc := range []struct {
		profile string
		mime    string
		files   []string
		wantID  string
	}{
		{"facebook.photo", "image/jpeg", []string{photo}, "post"},
		{"facebook.carousel", "image/jpeg", []string{photo, "second"}, "feed"},
		{"facebook.story", "image/jpeg", []string{photo}, "story"},
		{"facebook.video", "video/mp4", []string{video}, "video"},
	} {
		t.Run(tc.profile, func(t *testing.T) {
			original := httpClient
			defer func() { httpClient = original }()
			var media []UploadMediaRequest
			for _, data := range tc.files {
				media = append(media, facebookUpload(tc.mime, data))
			}
			uploads := 0
			httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
				require.Equal(t, http.MethodPost, r.Method)
				if uploads < len(tc.files) {
					require.NoError(t, r.ParseMultipartForm(4096))
					require.NotContains(t, r.PostForm, "is_ai_generated")
					file, _, err := r.FormFile("source")
					require.NoError(t, err)
					defer file.Close()
					body, err := io.ReadAll(file)
					require.NoError(t, err)
					require.Equal(t, tc.files[uploads], string(body))
					require.Empty(t, r.FormValue("url"))
					require.Empty(t, r.FormValue("file_url"))
					require.Equal(t, "token", r.FormValue("access_token"))
					uploads++
					if tc.profile == "facebook.video" {
						require.Equal(t, "graph-video.facebook.com", r.URL.Host)
						require.True(t, strings.HasSuffix(r.URL.Path, "/page/videos"))
						require.NotContains(t, r.PostForm, "title", "the name inside OpenPost stays private")
						require.Equal(t, "Description", r.FormValue("description"))
						return jsonResponse(r, `{"id":"video","post_id":"post"}`), nil
					}
					require.True(t, strings.HasSuffix(r.URL.Path, "/page/photos"))
					require.Equal(t, fmt.Sprintf("alt %d", uploads), r.FormValue("alt_text_custom"))
					if tc.profile == "facebook.photo" {
						require.Equal(t, "true", r.FormValue("published"))
						require.Equal(t, "Caption", r.FormValue("caption"))
						return jsonResponse(r, `{"id":"photo","post_id":"post"}`), nil
					}
					require.Equal(t, "false", r.FormValue("published"))
					return jsonResponse(r, fmt.Sprintf(`{"id":"photo-%d"}`, uploads)), nil
				}
				require.NoError(t, r.ParseForm())
				require.NotContains(t, r.PostForm, "is_ai_generated")
				if tc.profile == "facebook.story" {
					require.True(t, strings.HasSuffix(r.URL.Path, "/page/photo_stories"))
					require.Equal(t, "photo-1", r.FormValue("photo_id"))
					return jsonResponse(r, `{"post_id":"story"}`), nil
				}
				require.True(t, strings.HasSuffix(r.URL.Path, "/page/feed"))
				require.Equal(t, "Caption", r.FormValue("message"))
				require.JSONEq(t, `{"media_fbid":"photo-1"}`, r.FormValue("attached_media[0]"))
				require.JSONEq(t, `{"media_fbid":"photo-2"}`, r.FormValue("attached_media[1]"))
				return jsonResponse(r, `{"id":"feed"}`), nil
			})}
			var direct DirectMediaPublisher = NewFacebookAdapter("", "", "")
			req := &PublishRequest{OutputProfile: tc.profile, Content: " Caption ", Title: "Title", Description: "Description", MediaAltTexts: []string{"alt 1", "alt 2"}}
			req.Settings = map[string]any{"is_ai_generated": true}
			result, err := direct.PublishWithMedia(t.Context(), "token", "page", req, media)
			require.NoError(t, err)
			require.Equal(t, len(tc.files), uploads)
			require.Equal(t, tc.wantID, result.ExternalID)
		})
	}
}

func TestFacebookBinaryVideoResumesWithoutRepeatingWrites(t *testing.T) {
	const payload = "\x00\xffmovie"
	for _, tc := range []struct {
		edge, profile, interrupted, wantID string
	}{
		{"video_reels", "facebook.reel", "transfer", "video-1"},
		{"video_reels", "facebook.reel", "finish", "video-1"},
		{"video_stories", "facebook.story", "", "story-1"},
	} {
		t.Run(tc.profile+"/"+tc.interrupted, func(t *testing.T) {
			original := httpClient
			defer func() { httpClient = original }()
			var checkpoint string
			var writes []string
			published := false
			httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
				if r.Method == http.MethodGet {
					require.True(t, strings.HasSuffix(r.URL.Path, "/video-1"))
					if published {
						return jsonResponse(r, `{"status":{"video_status":"published"}}`), nil
					}
					return jsonResponse(r, `{"status":{"uploading_phase":{"status":"complete"}}}`), nil
				}
				require.Equal(t, http.MethodPost, r.Method)
				if r.URL.Host == "rupload.facebook.com" {
					writes = append(writes, "transfer")
					require.Equal(t, "fb1:transfer:video-1", checkpoint)
					require.Equal(t, "OAuth token", r.Header.Get("Authorization"))
					require.Empty(t, r.Header.Get("file_url"))
					require.Equal(t, "application/octet-stream", r.Header.Get("Content-Type"))
					require.Equal(t, "0", r.Header.Get("offset"))
					require.Equal(t, "7", r.Header.Get("file_size"))
					require.Equal(t, int64(7), r.ContentLength)
					data, err := io.ReadAll(r.Body)
					require.NoError(t, err)
					require.Equal(t, payload, string(data))
					if tc.interrupted == "transfer" {
						return jsonResponse(r, "{"), nil
					}
					return jsonResponse(r, `{"success":true}`), nil
				}
				require.True(t, strings.HasSuffix(r.URL.Path, "/page/"+tc.edge))
				phase := r.FormValue("upload_phase")
				writes = append(writes, phase)
				if phase == "finish" && tc.profile == "facebook.reel" {
					require.Equal(t, "true", r.PostForm.Get("is_ai_generated"))
				} else {
					require.NotContains(t, r.PostForm, "is_ai_generated")
				}
				if phase == "start" {
					return jsonResponse(r, `{"video_id":"video-1","upload_url":"https://rupload.facebook.com/video-upload/video-1"}`), nil
				}
				require.Equal(t, "finish", phase)
				require.Equal(t, "video-1", r.FormValue("video_id"))
				require.Equal(t, "fb1:publishing:video-1", checkpoint)
				if tc.interrupted == "finish" {
					return jsonResponseWithStatus(r, 503, `{"error":{"code":1}}`), nil
				}
				return jsonResponse(r, `{"success":true,"post_id":"story-1"}`), nil
			})}
			adapter := NewFacebookAdapter("", "", "")
			req := &PublishRequest{OutputProfile: tc.profile, Settings: map[string]any{"is_ai_generated": true}}
			req.SetWriteFence(nil, func(result PublishResult) error { checkpoint = result.ProviderReference; return nil })
			result, err := adapter.PublishWithMedia(t.Context(), "token", "page", req, []UploadMediaRequest{facebookUpload("video/mp4", payload)})
			if tc.interrupted != "" {
				require.Error(t, err)
			} else {
				require.NoError(t, err)
			}
			require.Equal(t, PublishSubmissionPending, result.SubmissionState)
			require.Equal(t, PublishRetryReconcileOnly, result.RetrySafety)
			require.Equal(t, checkpoint, result.ProviderReference)
			result, err = adapter.ResumePublish(t.Context(), "token", "page", req, result.ProviderReference)
			require.NoError(t, err)
			require.Equal(t, PublishSubmissionPending, result.SubmissionState)
			published = true
			result, err = adapter.ResumePublish(t.Context(), "token", "page", req, result.ProviderReference)
			require.NoError(t, err)
			require.Equal(t, tc.wantID, result.ExternalID)
			require.Equal(t, []string{"start", "transfer", "finish"}, writes)
		})
	}
}

func TestFacebookReelOmitsDisabledAILabel(t *testing.T) {
	for _, settings := range []map[string]any{nil, {"is_ai_generated": false}} {
		edge, _, values := facebookVideoFinishRequest(&PublishRequest{OutputProfile: "facebook.reel", Settings: settings})
		require.Equal(t, "video_reels", edge)
		require.NotContains(t, values, "is_ai_generated")
	}
}

func TestFacebookDirectMediaNeverFallsBackAfterAmbiguousWrite(t *testing.T) {
	original := httpClient
	defer func() { httpClient = original }()
	calls := 0
	httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		calls++
		require.NoError(t, r.ParseMultipartForm(4096))
		require.Empty(t, r.FormValue("url"))
		return jsonResponseWithStatus(r, 503, `{"error":{"code":1}}`), nil
	})}
	req := &PublishRequest{Media: []MediaItem{{MimeType: "image/jpeg"}}, PlatformMediaIDs: []string{"https://media.example/image.jpg"}}
	result, err := NewFacebookAdapter("", "", "").PublishWithMedia(t.Context(), "token", "page", req, []UploadMediaRequest{facebookUpload("image/jpeg", "picture")})
	require.Error(t, err)
	require.Equal(t, PublishRetryNever, result.RetrySafety)
	require.Equal(t, 1, calls)
}

func TestFacebookInvalidMediaStopsBeforeWrite(t *testing.T) {
	adapter := NewFacebookAdapter("", "", "")
	req := &PublishRequest{OutputProfile: "facebook.reel", Media: []MediaItem{{MimeType: "video/mp4"}}, PlatformMediaIDs: []string{"http://media.example/video.mp4"}}
	req.SetWriteFence(func(PublishResult) error { t.Fatal("invalid source crossed the write fence"); return nil }, nil)
	_, err := adapter.Publish(t.Context(), "token", "page", req)
	require.Error(t, err)
	_, err = adapter.PublishWithMedia(t.Context(), "token", "page", req, []UploadMediaRequest{facebookUpload("video/mp4", "")})
	require.Error(t, err)
}
