package platform

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/iotest"
	"time"

	"github.com/stretchr/testify/require"
)

// answer is one provider reply. Status -1 loses the reply on the way back.
type answer struct {
	status int
	body   string
}

func replaceHTTPClient(t *testing.T, respond func(*http.Request) answer) {
	t.Helper()
	original := httpClient
	t.Cleanup(func() { httpClient = original })
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		reply := respond(req)
		if reply.status == -1 {
			return nil, errors.New("connection reset by peer")
		}
		if reply.status == 0 {
			t.Errorf("unexpected request %s %s", req.Method, req.URL)
			reply.status = http.StatusTeapot
		}
		return jsonResponseWithStatus(req, reply.status, reply.body), nil
	})}
}

func tiktokDirectVideo() *PublishRequest {
	return &PublishRequest{
		Content: "Launch", PlatformMediaIDs: []string{"https://media.example/video.mp4"},
		Media:    []MediaItem{{ID: "media-1", MimeType: "video/mp4"}},
		Settings: map[string]interface{}{"content_posting_method": "DIRECT_POST", "privacy_level": "SELF_ONLY"},
	}
}

func tiktokProvider(creator, init, status answer) func(*http.Request) answer {
	return func(req *http.Request) answer {
		switch req.URL.String() {
		case tiktokCreatorInfoURL:
			return creator
		case tiktokVideoInitURL:
			return init
		case tiktokPublishStatusURL:
			return status
		}
		return answer{}
	}
}

var (
	tiktokCreatorOK = answer{200, `{"data":{"privacy_level_options":["SELF_ONLY"]},"error":{"code":"ok"}}`}
	tiktokInitOK    = answer{200, `{"data":{"publish_id":"publish-1"},"error":{"code":"ok"}}`}
)

func TestTikTokSubmittedPostOutcome(t *testing.T) {
	for _, tc := range []struct {
		name     string
		status   answer
		proof    RefusalProof
		state    PublishSubmissionState
		external string
	}{
		{"failure TikTok reports", answer{200, `{"data":{"status":"FAILED","fail_reason":"picture_size_check_failed"},"error":{"code":"ok"}}`}, RefusalReported, PublishSubmissionRejected, ""},
		{"denied lookup", answer{401, `{"error":{"code":"access_token_invalid"}}`}, "", PublishSubmissionPending, ""},
		{"lookup error in a successful answer", answer{200, `{"error":{"code":"scope_not_authorized"}}`}, "", PublishSubmissionPending, ""},
		{"lost lookup", answer{-1, ""}, "", PublishSubmissionPending, ""},
		{"published", answer{200, `{"data":{"status":"PUBLISH_COMPLETE"},"error":{"code":"ok"}}`}, "", PublishSubmissionAccepted, "publish-1"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			replaceHTTPClient(t, tiktokProvider(tiktokCreatorOK, tiktokInitOK, tc.status))
			adapter := NewTikTokAdapter("", "", "")
			published, publishErr := adapter.Publish(t.Context(), "token", "", tiktokDirectVideo())
			reconciled, reconcileErr := adapter.ReconcilePublishRequest(t.Context(), "token", "", tiktokDirectVideo(), "publish-1")
			require.Equal(t, publishErr == nil, reconcileErr == nil)
			for _, result := range []PublishResult{published, reconciled} {
				require.Equal(t, tc.proof, result.RefusalProof())
				require.Equal(t, tc.state, result.SubmissionState)
				require.Equal(t, "publish-1", result.ProviderReference)
				require.Equal(t, tc.external, result.ExternalID)
			}
			if tc.state == PublishSubmissionPending {
				require.Error(t, publishErr)
				require.False(t, ErrorProvesRefusal(publishErr))
				require.False(t, ErrorProvesRefusal(reconcileErr))
			}
		})
	}
}

func TestTikTokEntersTheFenceOnlyToSubmit(t *testing.T) {
	refusedCreator := answer{401, `{"error":{"code":"access_token_invalid"}}`}
	invalid := tiktokDirectVideo()
	invalid.Settings["cover_timestamp_ms"] = -1
	for _, tc := range []struct {
		name    string
		req     *PublishRequest
		creator answer
		init    answer
		begins  int
		refused bool
	}{
		{"invalid settings", invalid, tiktokCreatorOK, answer{}, 0, false},
		{"creator lookup denied", tiktokDirectVideo(), refusedCreator, answer{}, 0, true},
		{"submission refused", tiktokDirectVideo(), tiktokCreatorOK, answer{200, `{"error":{"code":"spam_risk_too_many_posts"}}`}, 1, true},
		{"submission unconfirmed", tiktokDirectVideo(), tiktokCreatorOK, answer{200, `{"data":{},"error":{"code":"ok"}}`}, 1, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			replaceHTTPClient(t, tiktokProvider(tc.creator, tc.init, answer{}))
			begins := 0
			tc.req.SetWriteFence(func(PublishResult) error { begins++; return nil }, nil)
			_, err := NewTikTokAdapter("", "", "").Publish(t.Context(), "token", "", tc.req)
			require.Error(t, err)
			require.Equal(t, tc.begins, begins)
			require.Equal(t, tc.refused, ErrorProvesRefusal(err))
		})
	}
}

func TestTikTokKeepsTheReceiptWhenItCannotBeSaved(t *testing.T) {
	replaceHTTPClient(t, tiktokProvider(tiktokCreatorOK, tiktokInitOK, answer{}))
	unavailable := errors.New("database unavailable")
	req := tiktokDirectVideo()
	req.SetWriteFence(nil, func(PublishResult) error { return unavailable })
	result, err := NewTikTokAdapter("", "", "").Publish(t.Context(), "token", "", req)
	require.ErrorIs(t, err, unavailable)
	require.Equal(t, PublishSubmissionPending, result.SubmissionState)
	require.Equal(t, "publish-1", result.ProviderReference)
}

func TestTikTokInboxUploadWithALostFinalAnswer(t *testing.T) {
	originalDelay := tiktokChunkRetryDelay
	tiktokChunkRetryDelay = 0
	t.Cleanup(func() { tiktokChunkRetryDelay = originalDelay })
	const uploadURL = "https://open-upload.tiktokapis.com/video/?upload_id=1"
	lost := answer{-1, ""}
	for _, tc := range []struct {
		name               string
		put, retry, status answer
		kept               bool
	}{
		{"in the inbox", lost, lost, answer{200, `{"data":{"status":"SEND_TO_USER_INBOX"}}`}, true},
		{"all bytes received", lost, lost, answer{200, `{"data":{"status":"PROCESSING_UPLOAD","uploaded_bytes":5}}`}, true},
		{"retry of a received range refused", lost, answer{416, `{}`}, answer{200, `{"data":{"status":"SEND_TO_USER_INBOX"}}`}, true},
		{"bytes missing", lost, lost, answer{200, `{"data":{"status":"PROCESSING_UPLOAD","uploaded_bytes":0}}`}, false},
		{"reported failed", lost, lost, answer{200, `{"data":{"status":"FAILED","fail_reason":"internal"}}`}, false},
		{"nothing known", lost, lost, answer{503, `{}`}, true},
		{"range refused", answer{403, `{}`}, answer{}, answer{}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			inits, puts := 0, 0
			replaceHTTPClient(t, func(req *http.Request) answer {
				switch req.URL.String() {
				case tiktokVideoInboxInitURL:
					inits++
					return answer{200, `{"data":{"publish_id":"inbox-1","upload_url":"` + uploadURL + `"},"error":{"code":"ok"}}`}
				case uploadURL:
					puts++
					if puts > 1 {
						return tc.retry
					}
					return tc.put
				case tiktokPublishStatusURL:
					return tc.status
				}
				return answer{}
			})
			id, err := NewTikTokAdapter("", "", "").UploadMediaWithMetadata(t.Context(), "token", "", UploadMediaRequest{
				MimeType: "video/mp4", Size: 5, Reader: strings.NewReader("video"),
				Settings: map[string]interface{}{"content_posting_method": "UPLOAD"},
			})
			require.Equal(t, 1, inits)
			if tc.kept {
				require.NoError(t, err)
				require.Equal(t, "inbox-1", id)
			} else {
				require.Error(t, err)
			}
		})
	}
}

// A stored file that stops the send and an answer that is cut off look alike:
// both end early. Only the first proves that TikTok lacks part of the video.
func TestTikTokInboxUploadTellsAShortFileFromACutOffAnswer(t *testing.T) {
	originalDelay := tiktokChunkRetryDelay
	tiktokChunkRetryDelay = 0
	t.Cleanup(func() { tiktokChunkRetryDelay = originalDelay })
	const uploadURL = "https://open-upload.tiktokapis.com/video/?upload_id=1"
	for _, tc := range []struct {
		name string
		// files are the stored bytes found before each attempt; the last one
		// repeats and an empty one cannot be opened.
		files   []string
		cutOff  bool
		puts    int
		lookups int
		kept    bool
	}{
		{"answer cut off", []string{"video"}, true, tiktokChunkUploadMaxAttempts, 1, true},
		{"file gone after a cut off answer", []string{"video", ""}, true, 1, 1, true},
		{"file short after a cut off answer", []string{"video", "vid"}, true, 2, 1, true},
		{"file short from the start", []string{"vid"}, false, 1, 0, false},
		{"file longer than declared", []string{"video and more"}, false, 1, 0, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			puts, lookups := 0, 0
			replaceHTTPClientWith(t, &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
				switch req.URL.String() {
				case tiktokVideoInboxInitURL:
					return jsonResponse(req, `{"data":{"publish_id":"inbox-1","upload_url":"`+uploadURL+`"},"error":{"code":"ok"}}`), nil
				case uploadURL:
					puts++
					if _, err := io.Copy(io.Discard, req.Body); err != nil {
						return nil, err
					}
					response := jsonResponseWithStatus(req, http.StatusCreated, `{}`)
					if tc.cutOff {
						response.Body = io.NopCloser(iotest.ErrReader(io.ErrUnexpectedEOF))
					}
					return response, nil
				case tiktokPublishStatusURL:
					lookups++
					return jsonResponse(req, `{"data":{"status":"SEND_TO_USER_INBOX"}}`), nil
				}
				t.Errorf("unexpected request %s %s", req.Method, req.URL)
				return nil, errors.New("unexpected request")
			})})
			id, err := NewTikTokAdapter("", "", "").UploadMediaWithMetadata(t.Context(), "token", "", UploadMediaRequest{
				MimeType: "video/mp4", Size: 5,
				OpenReaderAt: func(offset int64) (io.ReadCloser, error) {
					file := tc.files[min(puts, len(tc.files)-1)]
					if file == "" {
						return nil, errors.New("storage unavailable")
					}
					return io.NopCloser(strings.NewReader(file[offset:])), nil
				},
				Settings: map[string]interface{}{"content_posting_method": "UPLOAD"},
			})
			require.Equal(t, tc.puts, puts)
			require.Equal(t, tc.lookups, lookups)
			if tc.kept {
				require.NoError(t, err)
				require.Equal(t, "inbox-1", id)
			} else {
				require.Error(t, err)
			}
		})
	}
}

func TestYouTubeSubmittedVideoOutcome(t *testing.T) {
	const reference = "yt1:video-1"
	video := func(body string) answer { return answer{200, `{"items":[{"id":"video-1",` + body + `}]}`} }
	for _, tc := range []struct {
		name   string
		status answer
		proof  RefusalProof
		state  PublishSubmissionState
	}{
		{"reported failure", video(`"status":{"uploadStatus":"rejected","rejectionReason":"duplicate"}`), RefusalReported, PublishSubmissionRejected},
		{"denied lookup", answer{403, `{}`}, "", PublishSubmissionPending},
		{"not listed yet", answer{200, `{"items":[]}`}, "", PublishSubmissionPending},
		{"processed", video(`"status":{"uploadStatus":"processed"}`), "", PublishSubmissionAccepted},
	} {
		t.Run(tc.name, func(t *testing.T) {
			replaceHTTPClient(t, func(*http.Request) answer { return tc.status })
			req := &PublishRequest{PlatformMediaIDs: []string{"video-1"}, Media: []MediaItem{{MimeType: "video/mp4"}}}
			adapter := NewYouTubeAdapter("", "", "")
			published, publishErr := adapter.Publish(t.Context(), "token", "", req)
			reconciled, reconcileErr := adapter.ReconcilePublishRequest(t.Context(), "token", "", req, reference)
			for _, result := range []PublishResult{published, reconciled} {
				require.Equal(t, tc.proof, result.RefusalProof())
				require.Equal(t, tc.state, result.SubmissionState)
				require.Equal(t, reference, result.ProviderReference)
			}
			require.False(t, ErrorProvesRefusal(publishErr))
			require.False(t, ErrorProvesRefusal(reconcileErr))
		})
	}
	result, err := NewYouTubeAdapter("", "", "").ReconcilePublishRequest(t.Context(), "token", "", nil, "yt9:video-1")
	require.ErrorIs(t, err, ErrUnreadableCheckpoint)
	require.Equal(t, PublishSubmissionUnknown, result.SubmissionState)
}

// The video is on the channel once its bytes arrived. Nothing that follows may
// fail the upload for good, because replacing it would publish a second video.
func TestYouTubeUploadSurvivesRefusedAdditions(t *testing.T) {
	refused := answer{403, `{"error":{"errors":[{"domain":"youtube.thumbnail","reason":"forbidden"}]}}`}
	processed := answer{200, `{"items":[{"id":"video-1","status":{"uploadStatus":"processed"}}]}`}
	for _, tc := range []struct {
		name                        string
		thumbnail, playlist, status answer
		wantStatus                  int
	}{
		{"everything accepted", answer{200, `{}`}, answer{200, `{}`}, processed, 0},
		{"thumbnail and playlist refused", refused, answer{404, `{}`}, processed, 0},
		{"processing status denied", answer{200, `{}`}, answer{200, `{}`}, answer{403, `{}`}, 0},
		{"sign-in expired", answer{401, `{}`}, answer{}, processed, 401},
		{"rate limited", answer{429, `{}`}, answer{}, processed, 429},
	} {
		t.Run(tc.name, func(t *testing.T) {
			replaceHTTPClient(t, func(req *http.Request) answer {
				switch req.Method + " " + req.URL.Path {
				case "POST /upload/youtube/v3/thumbnails/set":
					return tc.thumbnail
				case "GET /youtube/v3/playlistItems":
					return answer{200, `{"items":[]}`}
				case "POST /youtube/v3/playlistItems":
					return tc.playlist
				case "GET /youtube/v3/videos":
					return tc.status
				}
				return answer{}
			})
			req := UploadMediaRequest{
				MimeType: "video/mp4", Size: 5, Title: "Launch", ThumbnailReader: strings.NewReader("jpeg"),
				Settings:     map[string]interface{}{"privacy": "public", "category_id": "22", "playlist_id": "list-1"},
				OpenReaderAt: func(int64) (io.ReadCloser, error) { return nil, errors.New("the video must not be read again") },
			}
			var saved ResumableMediaUploadState
			id, err := NewYouTubeAdapter("", "", "").UploadMediaResumable(t.Context(), "token", "", req,
				ResumableMediaUploadState{ProviderMediaID: "video-1"}, func(next ResumableMediaUploadState) error { saved = next; return nil })
			if tc.wantStatus != 0 {
				var failure *HTTPError
				require.ErrorAs(t, err, &failure)
				require.Equal(t, tc.wantStatus, failure.StatusCode)
				return
			}
			require.NoError(t, err)
			require.Equal(t, "video-1", id)
			require.Equal(t, "video-1", saved.ProviderMediaID)
		})
	}
}

func TestYouTubeShortWaitsThroughAFailedStatusRead(t *testing.T) {
	originalInterval := youtubeShortsThumbnailPollInterval
	youtubeShortsThumbnailPollInterval = 0
	t.Cleanup(func() { youtubeShortsThumbnailPollInterval = originalInterval })
	for _, tc := range []struct {
		status, reads int
	}{{403, youtubeShortsThumbnailMaxPolls}, {401, 1}} {
		reads := 0
		replaceHTTPClient(t, func(*http.Request) answer { reads++; return answer{tc.status, `{}`} })
		err := NewYouTubeAdapter("", "", "").waitForYouTubeShortProcessing(t.Context(), "token", "video-1")
		require.Error(t, err)
		require.Equal(t, tc.reads, reads)
		classification, classified := MediaRetryClassificationForError(err)
		var failure *HTTPError
		if tc.status == 401 {
			require.ErrorAs(t, err, &failure, "an expired sign-in is refreshed by the caller")
			continue
		}
		require.True(t, classified)
		require.Equal(t, MediaRetrySafeResume, classification)
		require.False(t, errors.As(err, &failure), "the failed read must not become the reason of the post")
	}
}

func TestPeerTubeUploadedVideoOutcome(t *testing.T) {
	for _, tc := range []struct {
		name  string
		video answer
		proof RefusalProof
		state PublishSubmissionState
	}{
		{"transcoding failed", answer{200, `{"uuid":"uuid-1","state":{"id":7,"label":"Transcoding failed"}}`}, RefusalReported, PublishSubmissionRejected},
		{"not found", answer{404, `{}`}, "", PublishSubmissionPending},
		{"denied lookup", answer{403, `{}`}, "", PublishSubmissionPending},
		{"published", answer{200, `{"uuid":"uuid-1","state":{"id":1}}`}, "", PublishSubmissionAccepted},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(tc.video.status)
				_, _ = io.WriteString(w, tc.video.body)
			}))
			t.Cleanup(server.Close)
			replaceHTTPClientWith(t, server.Client())
			adapter := NewPeerTubeAdapter(server.URL)
			req := &PublishRequest{PlatformMediaIDs: []string{"uuid-1"}}
			var begun PublishResult
			req.SetWriteFence(func(result PublishResult) error { begun = result; return nil }, nil)
			published, publishErr := adapter.Publish(t.Context(), "token", "demos", req)
			reconciled, reconcileErr := adapter.ReconcilePublish(t.Context(), "token", "demos", "uuid-1")
			require.Equal(t, "uuid-1", begun.ProviderReference, "a worker lost here must still find the video")
			for _, result := range []PublishResult{published, reconciled} {
				require.Equal(t, tc.proof, result.RefusalProof())
				require.Equal(t, tc.state, result.SubmissionState)
				require.Equal(t, "uuid-1", result.ProviderReference)
			}
			require.False(t, ErrorProvesRefusal(publishErr))
			require.False(t, ErrorProvesRefusal(reconcileErr))
		})
	}
}

func replaceHTTPClientWith(t *testing.T, client *http.Client) {
	t.Helper()
	original := httpClient
	t.Cleanup(func() { httpClient = original })
	httpClient = client
}

func TestPeerTubeUploadSurvivesRefusedAdditions(t *testing.T) {
	for _, tc := range []struct {
		name               string
		thumbnail, caption int
		retry              MediaRetryClassification
	}{
		{"accepted", 204, 204, ""},
		{"refused", 413, 404, ""},
		{"sign-in expired", 204, 401, MediaRetryReconcile},
		{"provider down", 503, 204, MediaRetrySafeResume},
	} {
		t.Run(tc.name, func(t *testing.T) {
			replaceHTTPClient(t, func(req *http.Request) answer {
				if req.Method == http.MethodPut {
					return answer{tc.thumbnail, `{}`}
				}
				return answer{tc.caption, `{}`}
			})
			state := ResumableMediaUploadState{ProviderMediaID: "uuid-1"}
			err := NewPeerTubeAdapter("https://videos.example").finalizePeerTubeUpload(context.Background(), "token", "uuid-1",
				UploadMediaRequest{ThumbnailReader: bytes.NewReader([]byte("jpeg")), CaptionReader: bytes.NewReader([]byte("WEBVTT"))},
				&peertubeUploadSession{}, &state, func(ResumableMediaUploadState) error { return nil })
			classification, classified := MediaRetryClassificationForError(err)
			require.Equal(t, tc.retry, classification)
			require.Equal(t, tc.retry != "", classified)
			if tc.retry == "" {
				require.NoError(t, err)
				var session peertubeUploadSession
				require.NoError(t, json.Unmarshal([]byte(state.OpaqueState), &session))
				require.True(t, session.ThumbnailApplied && session.CaptionApplied)
			}
		})
	}
}

func TestDiscordBotReconcileOnlyLooks(t *testing.T) {
	adapter := NewDiscordBotAdapter("app", "secret", "bot-token", "https://openpost.test/callback")
	for _, tc := range []struct {
		name           string
		guild, message int
	}{{"message not found", 200, 404}, {"message denied", 200, 403}, {"server denied", 403, 0}} {
		t.Run(tc.name, func(t *testing.T) {
			replaceHTTPClient(t, func(req *http.Request) answer {
				switch req.URL.Path {
				case "/api/v10/guilds/100":
					return answer{tc.guild, `{"id":"100","roles":[{"id":"100","permissions":"3072"}]}`}
				case "/api/v10/users/@me":
					return answer{200, `{"id":"bot-1"}`}
				case "/api/v10/guilds/100/members/bot-1":
					return answer{200, `{"user":{"id":"bot-1"}}`}
				case "/api/v10/guilds/100/channels":
					return answer{200, `[{"id":"channel-1","guild_id":"100","name":"general","type":0}]`}
				case "/api/v10/channels/channel-1/messages/message-1":
					return answer{tc.message, `{}`}
				}
				return answer{}
			})
			result, err := adapter.ReconcilePublish(t.Context(), "", "100", "discord:channel-1:message-1:")
			require.Error(t, err)
			require.False(t, ErrorProvesRefusal(err))
			require.Equal(t, PublishSubmissionPending, result.SubmissionState)
			require.Equal(t, "discord:channel-1:message-1:", result.ProviderReference)
			require.Equal(t, time.Duration(0), result.ReconcileAfter)
		})
	}
	_, err := adapter.ReconcilePublish(t.Context(), "", "100", "message-1")
	require.ErrorIs(t, err, ErrUnreadableCheckpoint)
}
