package platform

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestYouTubeGetProfileUsesGrantedYouTubeReadScope(t *testing.T) {
	originalClient := httpClient
	t.Cleanup(func() { httpClient = originalClient })
	requests := 0
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		requests++
		if req.URL.Path != "/youtube/v3/channels" {
			t.Fatalf("unexpected profile endpoint %s", req.URL)
		}
		if req.Header.Get(headerAuthorization) != "Bearer channel-token" {
			t.Fatalf("unexpected authorization header %q", req.Header.Get(headerAuthorization))
		}
		return jsonResponse(req, `{"items":[{"id":"channel-1","snippet":{"title":"Founder channel","customUrl":"@founder","thumbnails":{"default":{"url":"https://yt.example/avatar.jpg"}}}}]}`), nil
	})}

	profile, err := NewYouTubeAdapter("client", "secret", "https://app.example/callback").GetProfile(t.Context(), "channel-token")
	if err != nil {
		t.Fatalf("GetProfile returned error: %v", err)
	}
	if profile.ID != "channel-1" || profile.Username != "@founder" || profile.DisplayName != "Founder channel" {
		t.Fatalf("unexpected YouTube profile: %#v", profile)
	}
	if requests != 1 {
		t.Fatalf("GetProfile made %d requests, want exactly one authorized channel lookup", requests)
	}
}

func TestYouTubeAnalyticsSupportRequiresReconnectForOldGrants(t *testing.T) {
	support := NewYouTubeAdapter("", "", "").AnalyticsSupport()
	oldGrant := "https://www.googleapis.com/auth/youtube https://www.googleapis.com/auth/youtube.readonly"
	if missing := MissingAnalyticsScopes(oldGrant, support.AccountRequiredScopes); len(missing) != 1 || missing[0] != youtubeAnalyticsReadScope {
		t.Fatalf("old grant should require analytics reconnect, got %v", missing)
	}
	if missing := MissingAnalyticsScopes(oldGrant, support.ContentRequiredScopes); len(missing) != 1 || missing[0] != youtubeAnalyticsReadScope {
		t.Fatalf("old content grant should require analytics reconnect, got %v", missing)
	}
}

func TestYouTubeThumbnailPhoneVerificationUsesStableError(t *testing.T) {
	originalClient := httpClient
	t.Cleanup(func() { httpClient = originalClient })
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		return jsonResponseWithStatus(req, http.StatusForbidden, `{"error":{"errors":[{"domain":"youtube.thumbnail","reason":"forbidden"}],"message":"private provider detail"}}`), nil
	})}
	err := NewYouTubeAdapter("client", "secret", "https://app.example/callback").setYouTubeThumbnail(t.Context(), "token", "video-1", UploadMediaRequest{
		ThumbnailMimeType: "image/jpeg", ThumbnailSize: 5, ThumbnailReader: strings.NewReader("cover"),
	})
	var providerErr *HTTPError
	if !errors.As(err, &providerErr) || providerErr.Code != "youtube:thumbnail_channel_verification_required" || strings.Contains(err.Error(), "private provider detail") {
		t.Fatalf("unexpected thumbnail error: %v", err)
	}
}

func TestYouTubeResumableUploadRejectsExpiredSessionWithoutProviderMutation(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()

	requests := 0
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		requests++
		t.Fatalf("expired session must not make a provider request: %s", req.URL.String())
		return nil, nil
	})}
	adapter := NewYouTubeAdapter("client-id", "client-secret", "https://app.example/callback")
	_, err := adapter.UploadMediaResumable(context.Background(), "access-token", "channel-1", UploadMediaRequest{
		MimeType: "video/mp4",
		Size:     11,
		Title:    "Expired session",
		Settings: map[string]interface{}{"privacy": "private", "category_id": "22"},
		OpenReaderAt: func(int64) (io.ReadCloser, error) {
			t.Fatal("expired session must not reopen media")
			return nil, nil
		},
	}, ResumableMediaUploadState{
		OpaqueState:         `{"session_url":"https://upload.youtube.test/session?upload_id=expired-secret"}`,
		SessionExpiresAt:    time.Now().Add(-time.Minute),
		Status:              MediaUploadUploading,
		RetryClassification: MediaRetrySafeResume,
	}, func(ResumableMediaUploadState) error { return nil })
	if err == nil || !strings.Contains(err.Error(), "session expired") {
		t.Fatalf("expected expired session error, got %v", err)
	}
	if retryClass, ok := MediaRetryClassificationForError(err); !ok || retryClass != MediaRetryTerminal {
		t.Fatalf("expected terminal media classification, got %q, %v", retryClass, ok)
	}
	if requests != 0 {
		t.Fatalf("expected no provider requests, got %d", requests)
	}
}

func TestYouTubeResumesInterruptedUploadAndRecoversLostFinalResponse(t *testing.T) {
	original := httpClient
	t.Cleanup(func() { httpClient = original })
	const session = "https://www.googleapis.com/upload/youtube/v3/videos/session"
	var ranges []string
	var starts, checks int
	httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		switch {
		case r.Method == "POST" && r.URL.Path == "/upload/youtube/v3/videos":
			starts++
			resp := jsonResponse(r, "{}")
			resp.Header.Set("Location", session)
			return resp, nil
		case r.Method == "PUT" && r.URL.String() == session:
			ranges = append(ranges, r.Header.Get("Content-Range"))
			body, err := io.ReadAll(r.Body)
			require.NoError(t, err)
			switch len(ranges) {
			case 1:
				require.Equal(t, "abcdefgh", string(body))
				return nil, io.ErrUnexpectedEOF
			case 2:
				require.Empty(t, body)
				resp := jsonResponseWithStatus(r, 308, "")
				resp.Header.Set("Range", "bytes=0-3")
				return resp, nil
			case 3:
				require.Equal(t, "efgh", string(body))
				return nil, io.ErrUnexpectedEOF
			case 4:
				require.Empty(t, body)
				return jsonResponseWithStatus(r, 201, `{"id":"video-1"}`), nil
			}
		case r.Method == "GET" && r.URL.Path == "/youtube/v3/videos":
			checks++
			require.Equal(t, "video-1", r.URL.Query().Get("id"))
			return jsonResponse(r, `{"items":[{"id":"video-1","status":{"uploadStatus":"processed"}}]}`), nil
		}
		t.Fatalf("unexpected request %s %s", r.Method, r.URL)
		return nil, nil
	})}
	var saved ResumableMediaUploadState
	var offsets []int64
	upload := func() (string, error) {
		return NewYouTubeAdapter("", "", "").UploadMediaResumable(t.Context(), "token", "channel", UploadMediaRequest{
			MimeType: "video/mp4", Size: 8, Title: "Launch",
			Settings: map[string]any{"privacy": "private", "category_id": "22"},
			OpenReaderAt: func(offset int64) (io.ReadCloser, error) {
				offsets = append(offsets, offset)
				return io.NopCloser(strings.NewReader("abcdefgh"[offset:])), nil
			},
		}, saved, func(next ResumableMediaUploadState) error { saved = next; return nil })
	}
	for range 2 {
		id, err := upload()
		require.ErrorIs(t, err, io.ErrUnexpectedEOF)
		require.Empty(t, id)
		require.Empty(t, saved.ProviderMediaID)
		saved.Status = MediaUploadFailed
	}
	id, err := upload()
	require.NoError(t, err)
	require.Equal(t, "video-1", id)
	require.Equal(t, id, saved.ProviderMediaID)
	require.Equal(t, 1, starts)
	require.Equal(t, 1, checks)
	require.Equal(t, []int64{0, 4}, offsets)
	require.Equal(t, []string{"bytes 0-7/8", "bytes */8", "bytes 4-7/8", "bytes */8"}, ranges)
}

func TestYouTubeCaptionDuplicateResponseIsReconciled(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()

	requests := 0
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		requests++
		if req.Method != http.MethodPost || req.URL.Path != "/upload/youtube/v3/captions" {
			t.Fatalf("unexpected request %s %s", req.Method, req.URL.String())
		}
		return jsonResponseWithStatus(req, http.StatusConflict, `{"error":{"errors":[{"reason":"captionExists"}]}}`), nil
	})}
	adapter := NewYouTubeAdapter("client-id", "client-secret", "https://app.example/callback")
	err := adapter.insertYouTubeCaption(context.Background(), "access-token", "video-1", UploadMediaRequest{
		Settings:        map[string]interface{}{"caption_language": "en"},
		CaptionFilename: "captions.vtt",
		CaptionMimeType: "text/vtt",
		CaptionSize:     11,
		CaptionReader:   bytes.NewBufferString("caption-vtt"),
	})
	if err != nil {
		t.Fatalf("stable captionExists response must reconcile, got %v", err)
	}
	if requests != 1 {
		t.Fatalf("expected one native request, got %d", requests)
	}
}

func TestYouTubeResumableUploadReconcilesAcceptedPlaylistAndCaptionWrites(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()

	videoBytes := []byte("video-bytes")
	playlistInserts := 0
	playlistChecks := 0
	captionInserts := 0
	captionChecks := 0
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		switch {
		case req.Method == http.MethodPost && req.URL.Path == "/upload/youtube/v3/videos":
			resp := jsonResponse(req, `{}`)
			resp.Header.Set("Location", "https://www.googleapis.com/upload/youtube/v3/videos/session")
			return resp, nil
		case req.Method == http.MethodPut && req.URL.Path == "/upload/youtube/v3/videos/session":
			return jsonResponseWithStatus(req, http.StatusCreated, `{"id":"youtube-video-finalize"}`), nil
		case req.Method == http.MethodPost && req.URL.Path == "/youtube/v3/playlistItems":
			playlistInserts++
			return nil, errors.New("playlist response lost after provider accepted the item")
		case req.Method == http.MethodGet && req.URL.Path == "/youtube/v3/playlistItems":
			playlistChecks++
			query := req.URL.Query()
			if query.Get("part") != "id" || query.Get("playlistId") != "playlist-1" || query.Get("videoId") != "youtube-video-finalize" || query.Get("maxResults") != "1" {
				t.Fatalf("unexpected playlist reconciliation query %s", req.URL.RawQuery)
			}
			return jsonResponse(req, `{"items":[{"id":"playlist-item-accepted"}]}`), nil
		case req.Method == http.MethodPost && req.URL.Path == "/upload/youtube/v3/captions":
			captionInserts++
			return nil, errors.New("caption response lost after provider accepted the track")
		case req.Method == http.MethodGet && req.URL.Path == "/youtube/v3/captions":
			captionChecks++
			query := req.URL.Query()
			if query.Get("part") != "snippet" || query.Get("videoId") != "youtube-video-finalize" || query.Get("maxResults") != "50" {
				t.Fatalf("unexpected caption reconciliation query %s", req.URL.RawQuery)
			}
			if captionChecks == 1 {
				return jsonResponse(req, `{"items":[]}`), nil
			}
			if captionChecks == 2 {
				return jsonResponse(req, `{"nextPageToken":"captions-page-2","items":[]}`), nil
			}
			if query.Get("pageToken") != "captions-page-2" {
				t.Fatalf("expected caption page token, got %s", req.URL.RawQuery)
			}
			return jsonResponse(req, `{"items":[{"id":"caption-accepted","snippet":{"language":"en","name":"captions.vtt"}}]}`), nil
		case req.Method == http.MethodGet && req.URL.Path == "/youtube/v3/videos":
			return jsonResponse(req, `{"items":[{"id":"youtube-video-finalize","processingDetails":{"processingStatus":"processing"},"status":{"uploadStatus":"uploaded"}}]}`), nil
		default:
			t.Fatalf("unexpected request %s %s", req.Method, req.URL.String())
			return nil, nil
		}
	})}

	adapter := NewYouTubeAdapter("client-id", "client-secret", "https://app.example/callback")
	state := ResumableMediaUploadState{
		TotalBytes:          int64(len(videoBytes)),
		Status:              MediaUploadPending,
		RetryClassification: MediaRetrySafeResume,
	}
	checkpoint := func(next ResumableMediaUploadState) error {
		state = next
		return nil
	}
	request := func() UploadMediaRequest {
		return UploadMediaRequest{
			MimeType:        "video/mp4",
			Size:            int64(len(videoBytes)),
			Title:           "Ambiguous finalization",
			Description:     "Ambiguous finalization",
			CaptionMimeType: "text/vtt",
			CaptionFilename: "captions.vtt",
			CaptionSize:     11,
			CaptionReader:   bytes.NewBufferString("caption-vtt"),
			Settings: map[string]interface{}{
				"privacy":          "private",
				"category_id":      "22",
				"playlist_id":      "playlist-1",
				"caption_language": "en",
			},
			OpenReaderAt: func(offset int64) (io.ReadCloser, error) {
				return io.NopCloser(bytes.NewReader(videoBytes[offset:])), nil
			},
		}
	}

	_, err := adapter.UploadMediaResumable(context.Background(), "access-token", "channel-1", request(), state, checkpoint)
	if err == nil || !strings.Contains(err.Error(), "playlist response lost") {
		t.Fatalf("expected ambiguous playlist result, got %v", err)
	}
	if state.ProviderMediaID != "youtube-video-finalize" {
		t.Fatalf("video id must be durable before playlist finalization: %#v", state)
	}

	_, err = adapter.UploadMediaResumable(context.Background(), "access-token", "channel-1", request(), state, checkpoint)
	if err == nil || !strings.Contains(err.Error(), "caption response lost") {
		t.Fatalf("expected ambiguous caption result, got %v", err)
	}

	videoID, err := adapter.UploadMediaResumable(context.Background(), "access-token", "channel-1", request(), state, checkpoint)
	if err != nil {
		t.Fatalf("finalization reconciliation returned error: %v", err)
	}
	if videoID != "youtube-video-finalize" {
		t.Fatalf("unexpected video id %q", videoID)
	}
	if playlistInserts != 1 || playlistChecks != 1 || captionInserts != 1 || captionChecks != 3 {
		t.Fatalf("accepted writes must not be repeated: playlist inserts/checks=%d/%d caption inserts/checks=%d/%d", playlistInserts, playlistChecks, captionInserts, captionChecks)
	}
	providerState, err := decodeYouTubeResumableState(state.OpaqueState)
	if err != nil {
		t.Fatalf("decoding final provider state: %v", err)
	}
	if !providerState.PlaylistApplied || !providerState.CaptionApplied {
		t.Fatalf("expected reconciled finalization checkpoints, got %#v", providerState)
	}
}

func TestYouTubeUploadMediaWithMetadataSurfacesProcessingFailures(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()

	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		switch {
		case req.Method == http.MethodPost && req.URL.Path == "/upload/youtube/v3/videos":
			resp := jsonResponse(req, `{}`)
			resp.Header.Set("Location", "https://www.googleapis.com/upload/youtube/v3/videos/session")
			return resp, nil
		case req.Method == http.MethodPut && req.URL.Path == "/upload/youtube/v3/videos/session":
			return jsonResponseWithStatus(req, http.StatusCreated, `{"id":"youtube-video-1"}`), nil
		case req.Method == http.MethodGet && req.URL.Path == "/youtube/v3/videos":
			return jsonResponse(req, `{"items":[{"id":"youtube-video-1","processingDetails":{"processingStatus":"failed","processingFailureReason":"unsupportedCodec"},"status":{"uploadStatus":"rejected","failureReason":"codec"}}]}`), nil
		default:
			t.Fatalf("unexpected request %s %s", req.Method, req.URL.String())
			return nil, nil
		}
	})}

	adapter := NewYouTubeAdapter("client-id", "client-secret", "https://app.example/callback")
	_, err := adapter.UploadMediaWithMetadata(context.Background(), "access-token", "channel-1", UploadMediaRequest{
		MimeType:    "video/mp4",
		Size:        11,
		Title:       "Launch Short",
		Description: "Launch Short",
		Settings: map[string]interface{}{
			"privacy":     "private",
			"category_id": "22",
		},
		Reader: bytes.NewBufferString("video-bytes"),
	})
	if err == nil || !strings.Contains(err.Error(), "processing failed") || !strings.Contains(err.Error(), "unsupportedCodec") {
		t.Fatalf("expected processing failure, got %v", err)
	}
	if retryClass, ok := MediaRetryClassificationForError(err); !ok || retryClass != MediaRetryTerminal {
		t.Fatalf("expected terminal processing classification, got %q, %v", retryClass, ok)
	}
}

func TestYouTubeChannelFailures(t *testing.T) {
	original := httpClient
	t.Cleanup(func() { httpClient = original })
	for _, tc := range []struct {
		status     int
		body, code string
	}{
		{200, `{"items":[]}`, "youtube:no_channel"},
		{401, `{"error":{"code":401,"errors":[{"reason":"youtubeSignupRequired"}]}}`, "youtube:no_channel"},
		{403, `{"error":{"code":403,"errors":[{"reason":"authenticatedUserAccountSuspended"}]}}`, "youtube:channel_suspended"},
		{403, `{"error":{"code":403,"errors":[{"reason":"insufficientPermissions"}]}}`, "403"},
	} {
		httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			return jsonResponseWithStatus(r, tc.status, tc.body), nil
		})}
		_, err := NewYouTubeAdapter("", "", "").GetProfile(t.Context(), "token")
		var failure *HTTPError
		if !errors.As(err, &failure) || failure.Code != tc.code {
			t.Errorf("want %s, got %v", tc.code, err)
		}
	}
}

func TestYouTubeChannelQuotaIsNotATemporarySlowdown(t *testing.T) {
	err := youtubeAPIError(&youtubeHTTPResponse{
		statusCode: http.StatusBadRequest,
		body:       []byte(`{"error":{"code":400,"errors":[{"reason":"uploadLimitExceeded","domain":"youtube.video"}]}}`),
	})
	var rejection *HTTPError
	if !errors.As(err, &rejection) || rejection.Code != "uploadLimitExceeded" || rejection.RetryAfter != 0 {
		t.Fatalf("want channel upload limit, got %#v", err)
	}
}

func TestYouTubeThumbnailReplaysAfterRedirect(t *testing.T) {
	original := httpClient
	t.Cleanup(func() { httpClient = original })
	calls := 0
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		calls++
		require.Equal(t, http.MethodPost, req.Method)
		require.EqualValues(t, 5, req.ContentLength)
		data, err := io.ReadAll(req.Body)
		require.NoError(t, err)
		require.Equal(t, "cover", string(data))
		if calls == 1 {
			resp := jsonResponseWithStatus(req, http.StatusTemporaryRedirect, "")
			resp.Header.Set("Location", "/resumed")
			return resp, nil
		}
		require.Equal(t, "/resumed", req.URL.Path)
		return jsonResponse(req, "{}"), nil
	})}
	err := NewYouTubeAdapter("client", "secret", "https://app.example/callback").setYouTubeThumbnail(t.Context(), "token", "video-1", UploadMediaRequest{ThumbnailMimeType: "image/jpeg", ThumbnailSize: 5, ThumbnailReader: strings.NewReader("cover")})
	require.NoError(t, err)
	require.Equal(t, 2, calls)
}
