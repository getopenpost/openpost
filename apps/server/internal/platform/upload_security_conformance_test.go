package platform_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/services/telegram"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

type streamRoundTripFunc func(*http.Request) (*http.Response, error)

func (fn streamRoundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) { return fn(req) }

func streamJSONResponse(req *http.Request, status int, body string, header http.Header) *http.Response {
	if header == nil {
		header = http.Header{}
	}
	if header.Get("Content-Type") == "" {
		header.Set("Content-Type", "application/json")
	}
	return &http.Response{
		StatusCode: status,
		Header:     header,
		Body:       io.NopCloser(strings.NewReader(body)),
		Request:    req,
	}
}

type generatedStream struct {
	remaining int64
}

func (g *generatedStream) Read(p []byte) (int, error) {
	if g.remaining <= 0 {
		return 0, io.EOF
	}
	n := int64(len(p))
	if n > g.remaining {
		n = g.remaining
	}
	clear(p[:n])
	g.remaining -= n
	return int(n), nil
}

func generatedRanged(size int64) func(int64) (io.ReadCloser, error) {
	return func(offset int64) (io.ReadCloser, error) {
		if offset >= size {
			return io.NopCloser(&generatedStream{remaining: 0}), nil
		}
		return io.NopCloser(&generatedStream{remaining: size - offset}), nil
	}
}

func TestForeignUploadAddressNeverReceivesToken(t *testing.T) {
	const (
		secretToken = "provider-secret-token-xyz"
		foreignHost = "attacker.example"
		foreignURL  = "https://" + foreignHost + "/steal"
	)

	cases := []struct {
		name        string
		allowScheme string
		badURLs     []string
		goodURL     string
		respond     func(targetURL string, r *http.Request) (*http.Response, error)
		run         func(context.Context, string) error
		resumed     bool
	}{
		{
			name:    "linkedin/image",
			badURLs: []string{foreignURL, "http://www.linkedin.com/dms-uploads/1", "https://www.linkedin.com@" + foreignHost + "/1", "https://evil-linkedin.com/1"},
			goodURL: "https://www.linkedin.com/dms-uploads/image-1",
			respond: func(targetURL string, r *http.Request) (*http.Response, error) {
				if r.Method == http.MethodPost && r.URL.Host == "api.linkedin.com" {
					return streamJSONResponse(r, http.StatusOK, `{"value":{"image":"urn:li:image:1","uploadUrl":"`+targetURL+`"}}`, nil), nil
				}
				return streamJSONResponse(r, http.StatusCreated, `{}`, nil), nil
			},
			run: func(ctx context.Context, _ string) error {
				_, err := platform.NewLinkedInAdapter("", "", "", false).UploadMedia(ctx, secretToken, "member-1", "image/png", strings.NewReader("img"))
				return err
			},
		},
		{
			name:    "linkedin/video",
			badURLs: []string{foreignURL, "http://api.linkedin.com/mediaUpload/1"},
			goodURL: "https://www.linkedin.com/dms-uploads/video-1",
			respond: func(targetURL string, r *http.Request) (*http.Response, error) {
				switch {
				case r.Method == http.MethodPost && r.URL.Path == "/rest/videos" && r.URL.Query().Get("action") == "initializeUpload":
					return streamJSONResponse(r, http.StatusOK, `{"value":{"video":"urn:li:video:1","uploadToken":"t","uploadInstructions":[{"uploadUrl":"`+targetURL+`","firstByte":0,"lastByte":3}]}}`, nil), nil
				case r.Method == http.MethodPut:
					return streamJSONResponse(r, http.StatusOK, `{}`, http.Header{"Etag": {`"1"`}}), nil
				case r.Method == http.MethodPost && r.URL.Query().Get("action") == "finalizeUpload":
					return streamJSONResponse(r, http.StatusOK, `{}`, nil), nil
				default:
					return streamJSONResponse(r, http.StatusOK, `{"status":"AVAILABLE"}`, nil), nil
				}
			},
			run: func(ctx context.Context, _ string) error {
				_, err := platform.NewLinkedInAdapter("", "", "", false).UploadMediaResumable(ctx, secretToken, "member-1", platform.UploadMediaRequest{
					MimeType: "video/mp4", Size: 4, OpenReaderAt: generatedRanged(4),
				}, platform.ResumableMediaUploadState{}, func(platform.ResumableMediaUploadState) error { return nil })
				return err
			},
		},
		{
			name:    "linkedin/document",
			badURLs: []string{foreignURL, "https://www.linkedin.com:8443/dms-uploads/doc-1"},
			goodURL: "https://www.linkedin.com/dms-uploads/doc-1",
			respond: func(targetURL string, r *http.Request) (*http.Response, error) {
				switch {
				case r.Method == http.MethodPost && r.URL.Host == "api.linkedin.com":
					return streamJSONResponse(r, http.StatusOK, `{"value":{"document":"urn:li:document:1","uploadUrl":"`+targetURL+`"}}`, nil), nil
				case r.Method == http.MethodPut:
					return streamJSONResponse(r, http.StatusCreated, `{}`, nil), nil
				default:
					return streamJSONResponse(r, http.StatusOK, `{"status":"AVAILABLE"}`, nil), nil
				}
			},
			run: func(ctx context.Context, _ string) error {
				_, err := platform.NewLinkedInAdapter("", "", "", false).UploadMedia(ctx, secretToken, "member-1", "application/pdf", strings.NewReader("pdf"))
				return err
			},
		},
		{
			name:    "peertube/resumable",
			badURLs: []string{foreignURL, "http://tube.example/api/v1/videos/upload-resumable?upload_id=1", "//" + foreignHost + "/upload", "https://tube.example:9443/upload"},
			goodURL: "//tube.example/api/v1/videos/upload-resumable?upload_id=1",
			respond: func(targetURL string, r *http.Request) (*http.Response, error) {
				switch {
				case r.Method == http.MethodGet && strings.Contains(r.URL.Path, "/video-channels/"):
					return streamJSONResponse(r, http.StatusOK, `{"id":7,"name":"demos"}`, nil), nil
				case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/upload-resumable"):
					return streamJSONResponse(r, http.StatusCreated, `{}`, http.Header{"Location": {targetURL}}), nil
				default:
					return streamJSONResponse(r, http.StatusOK, `{"video":{"uuid":"v1"}}`, nil), nil
				}
			},
			run: func(ctx context.Context, _ string) error {
				_, err := platform.NewPeerTubeAdapter("https://tube.example").UploadMediaResumable(ctx, secretToken, "demos", platform.UploadMediaRequest{
					MimeType: "video/mp4", Size: 4, Title: "Demo video", OpenReaderAt: generatedRanged(4),
				}, platform.ResumableMediaUploadState{}, func(platform.ResumableMediaUploadState) error { return nil })
				return err
			},
		},
		{
			name:        "peertube/http_private_network",
			allowScheme: "http",
			badURLs:     []string{"http://" + foreignHost + "/upload", "https://tube.local:8080/api/v1/videos/upload-resumable?upload_id=1", "//" + foreignHost + "/upload"},
			goodURL:     "//tube.local:8080/api/v1/videos/upload-resumable?upload_id=1",
			respond: func(targetURL string, r *http.Request) (*http.Response, error) {
				switch {
				case r.Method == http.MethodGet && strings.Contains(r.URL.Path, "/video-channels/"):
					return streamJSONResponse(r, http.StatusOK, `{"id":7,"name":"demos"}`, nil), nil
				case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/upload-resumable"):
					return streamJSONResponse(r, http.StatusCreated, `{}`, http.Header{"Location": {targetURL}}), nil
				default:
					return streamJSONResponse(r, http.StatusOK, `{"video":{"uuid":"v1"}}`, nil), nil
				}
			},
			run: func(ctx context.Context, _ string) error {
				_, err := platform.NewPeerTubeAdapter("http://tube.local:8080").UploadMediaResumable(ctx, secretToken, "demos", platform.UploadMediaRequest{
					MimeType: "video/mp4", Size: 4, Title: "Demo video", OpenReaderAt: generatedRanged(4),
				}, platform.ResumableMediaUploadState{}, func(platform.ResumableMediaUploadState) error { return nil })
				return err
			},
		},
		{
			name:    "peertube/resumed_checkpoint",
			badURLs: []string{foreignURL},
			goodURL: "https://tube.example/api/v1/videos/upload-resumable?upload_id=1",
			resumed: true,
			respond: func(_ string, r *http.Request) (*http.Response, error) {
				if r.Method == http.MethodGet && strings.Contains(r.URL.Path, "/video-channels/") {
					return streamJSONResponse(r, http.StatusOK, `{"id":7,"name":"demos"}`, nil), nil
				}
				return streamJSONResponse(r, http.StatusOK, `{"video":{"uuid":"v1"}}`, nil), nil
			},
			run: func(ctx context.Context, checkpointURL string) error {
				opaque, _ := json.Marshal(map[string]string{"upload_url": checkpointURL})
				_, err := platform.NewPeerTubeAdapter("https://tube.example").UploadMediaResumable(ctx, secretToken, "demos", platform.UploadMediaRequest{
					MimeType: "video/mp4", Size: 4, Title: "Demo video", OpenReaderAt: generatedRanged(4),
				}, platform.ResumableMediaUploadState{OpaqueState: string(opaque), Status: platform.MediaUploadUploading}, func(platform.ResumableMediaUploadState) error { return nil })
				return err
			},
		},
		{
			name:    "youtube/resumable",
			badURLs: []string{foreignURL, "http://www.googleapis.com/upload/youtube/v3/videos?upload_id=1", "https://storage.googleapis.com/attacker/upload", "https://www.googleapis.com@" + foreignHost + "/upload"},
			goodURL: "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=ok",
			respond: func(targetURL string, r *http.Request) (*http.Response, error) {
				if r.Method == http.MethodPost && strings.Contains(r.URL.Path, "/upload/youtube/v3/videos") {
					return streamJSONResponse(r, http.StatusOK, `{}`, http.Header{"Location": {targetURL}}), nil
				}
				return streamJSONResponse(r, http.StatusCreated, `{"id":"yt-1"}`, nil), nil
			},
			run: func(ctx context.Context, _ string) error {
				_, err := platform.NewYouTubeAdapter("cid", "csec", "https://app.example/cb").UploadMediaResumable(ctx, secretToken, "ch-1", platform.UploadMediaRequest{
					MimeType: "video/mp4", Size: 4, Title: "Demo video",
					Settings:     map[string]any{"privacy": "private", "category_id": "22"},
					OpenReaderAt: generatedRanged(4),
				}, platform.ResumableMediaUploadState{}, func(platform.ResumableMediaUploadState) error { return nil })
				return err
			},
		},
		{
			name:    "youtube/resumed_checkpoint",
			badURLs: []string{foreignURL},
			goodURL: "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=ok",
			resumed: true,
			respond: func(_ string, r *http.Request) (*http.Response, error) {
				return streamJSONResponse(r, http.StatusCreated, `{"id":"yt-1"}`, nil), nil
			},
			run: func(ctx context.Context, checkpointURL string) error {
				opaque, _ := json.Marshal(map[string]string{"session_url": checkpointURL})
				_, err := platform.NewYouTubeAdapter("cid", "csec", "https://app.example/cb").UploadMediaResumable(ctx, secretToken, "ch-1", platform.UploadMediaRequest{
					MimeType: "video/mp4", Size: 4, Title: "Demo video",
					Settings:     map[string]any{"privacy": "private", "category_id": "22"},
					OpenReaderAt: generatedRanged(4),
				}, platform.ResumableMediaUploadState{OpaqueState: string(opaque), Status: platform.MediaUploadUploading}, func(platform.ResumableMediaUploadState) error { return nil })
				return err
			},
		},
		{
			name:    "facebook/reels",
			badURLs: []string{foreignURL, "https://rupload.facebook.com@" + foreignHost + "/video-1"},
			goodURL: "https://rupload.facebook.com/video-upload/video-1",
			respond: func(targetURL string, r *http.Request) (*http.Response, error) {
				switch {
				case r.URL.Host == "graph.facebook.com" && strings.HasSuffix(r.URL.Path, "/video_reels"):
					if r.FormValue("upload_phase") == "start" {
						return streamJSONResponse(r, http.StatusOK, `{"video_id":"300000001","upload_url":"`+targetURL+`"}`, nil), nil
					}
					return streamJSONResponse(r, http.StatusOK, `{"success":true,"post_id":"300000001"}`, nil), nil
				case r.URL.Host == "rupload.facebook.com":
					return streamJSONResponse(r, http.StatusOK, `{"success":true}`, nil), nil
				default:
					return streamJSONResponse(r, http.StatusOK, `{"id":"300000001","status":{"video_status":"ready","uploading_phase":{"status":"complete"},"processing_phase":{"status":"complete"},"publishing_phase":{"status":"complete","publish_status":"published"}}}`, nil), nil
				}
			},
			run: func(ctx context.Context, _ string) error {
				_, err := platform.NewFacebookAdapter("", "", "").PublishWithMedia(ctx, secretToken, "page-1", &platform.PublishRequest{
					Profile: "short_video", Media: []platform.MediaItem{{MimeType: "video/mp4", Size: 4}},
				}, []platform.UploadMediaRequest{{MimeType: "video/mp4", Filename: "reel.mp4", Size: 4, Reader: &generatedStream{remaining: 4}}})
				return err
			},
		},
		{
			name:    "pinterest/video",
			badURLs: []string{foreignURL, "http://pin-upload.s3.amazonaws.com/"},
			goodURL: "https://pin-upload.s3.amazonaws.com/",
			respond: func(targetURL string, r *http.Request) (*http.Response, error) {
				switch {
				case r.Method == http.MethodPost && r.URL.Host == "api.pinterest.com":
					return streamJSONResponse(r, http.StatusCreated, `{"media_id":"700000001","upload_url":"`+targetURL+`","upload_parameters":{"key":"val"}}`, nil), nil
				case r.Method == http.MethodGet && r.URL.Host == "api.pinterest.com":
					return streamJSONResponse(r, http.StatusOK, `{"media_id":"700000001","status":"succeeded"}`, nil), nil
				default:
					return streamJSONResponse(r, http.StatusNoContent, ``, nil), nil
				}
			},
			run: func(ctx context.Context, _ string) error {
				_, err := platform.NewPinterestAdapter("", "", "").UploadMediaResumable(ctx, secretToken, "acct", platform.UploadMediaRequest{
					MimeType: "video/mp4", Size: 4, OpenReaderAt: generatedRanged(4),
					ThumbnailMimeType: "image/jpeg", ThumbnailSize: 3, ThumbnailReader: strings.NewReader("jpg"),
				}, platform.ResumableMediaUploadState{}, func(platform.ResumableMediaUploadState) error { return nil })
				return err
			},
		},
		{
			name:    "tiktok/inbox",
			badURLs: []string{foreignURL, "http://open-upload.tiktokapis.com/video/?upload_id=1"},
			goodURL: "https://open-upload.tiktokapis.com/video/?upload_id=1",
			respond: func(targetURL string, r *http.Request) (*http.Response, error) {
				if r.URL.Path == "/v2/post/publish/inbox/video/init/" {
					return streamJSONResponse(r, http.StatusOK, `{"data":{"publish_id":"pub-1","upload_url":"`+targetURL+`"},"error":{"code":"ok"}}`, nil), nil
				}
				if r.URL.Path == "/v2/post/publish/status/fetch/" {
					return streamJSONResponse(r, http.StatusOK, `{"data":{"status":"SEND_TO_USER_INBOX"},"error":{"code":"ok"}}`, nil), nil
				}
				return streamJSONResponse(r, http.StatusCreated, `{}`, nil), nil
			},
			run: func(ctx context.Context, _ string) error {
				_, err := platform.NewTikTokAdapter("key", "secret", "https://app.example/cb").UploadMediaWithMetadata(ctx, secretToken, "open-1", platform.UploadMediaRequest{
					MimeType: "video/mp4", Size: 4, Reader: &generatedStream{remaining: 4},
					Settings: map[string]any{"content_posting_method": "UPLOAD"},
				})
				return err
			},
		},
	}

	for _, tc := range cases {
		wantScheme := tc.allowScheme
		if wantScheme == "" {
			wantScheme = "https"
		}
		for _, badURL := range tc.badURLs {
			t.Run(tc.name+"/reject/"+badURL, func(t *testing.T) {
				var foreignHits int
				var leakedToken bool
				platform.ReplaceHTTPClientForTest(t, &http.Client{Transport: streamRoundTripFunc(func(r *http.Request) (*http.Response, error) {
					if r.URL.Host == foreignHost || r.URL.Scheme != wantScheme || r.URL.String() == badURL {
						if r.Method == http.MethodPut || r.URL.Host == foreignHost || r.URL.Scheme != wantScheme {
							foreignHits++
							if strings.Contains(r.Header.Get("Authorization"), secretToken) {
								leakedToken = true
							}
						}
					}
					return tc.respond(badURL, r)
				})})
				err := tc.run(t.Context(), badURL)
				require.Error(t, err, "foreign upload address must be rejected")
				require.Zero(t, foreignHits, "no request may be sent to an untrusted upload URL")
				require.False(t, leakedToken, "provider token must never be sent to an untrusted upload URL")
			})
		}

		t.Run(tc.name+"/accept_official", func(t *testing.T) {
			platform.ReplaceHTTPClientForTest(t, &http.Client{Transport: streamRoundTripFunc(func(r *http.Request) (*http.Response, error) {
				return tc.respond(tc.goodURL, r)
			})})
			require.NoError(t, tc.run(t.Context(), tc.goodURL))
		})
	}
}

func TestPublishersStreamLargeMediaWithinAllocationLimit(t *testing.T) {
	const (
		mediaSize  = 24 << 20 // 24 MiB generated stream
		allocLimit = 6 << 20  // 6 MiB max heap allocation for streaming a 24 MiB file
	)
	discardBuf := make([]byte, 32*1024)
	drain := func(r *http.Request) {
		if r.Body != nil {
			_, _ = io.CopyBuffer(io.Discard, r.Body, discardBuf)
			_ = r.Body.Close()
		}
	}

	type streamCase struct {
		registration string
		label        string
		expectErr    bool
		respond      func(*http.Request) (*http.Response, error)
		run          func(context.Context, *http.Client) error
	}

	db := testdb.New(t)
	seedConformanceAccount(t, db, providerwrite.Input{
		OperationID: "op-tg-stream", AuthorizationID: "auth-tg-stream", WorkspaceID: "workspace-1",
		PublicationID: "pub-tg-stream", RenditionID: "ren-tg-stream", SocialAccountID: "acct-tg-stream",
		TargetKey: "telegram:account", Provider: "telegram", Operation: "publish", PayloadFingerprint: "fp-tg",
	})

	cases := []streamCase{
		{
			registration: "mastodon:oauth_oob",
			label:        "opaque_reader",
			respond: func(r *http.Request) (*http.Response, error) {
				drain(r)
				require.Greater(t, r.ContentLength, int64(mediaSize))
				return streamJSONResponse(r, http.StatusOK, `{"id":"m1","url":"https://social.example/media/1"}`, nil), nil
			},
			run: func(ctx context.Context, _ *http.Client) error {
				_, err := platform.NewMastodonAdapter("cid", "csec", "urn:ietf:wg:oauth:2.0:oob", "https://social.example").UploadMedia(ctx, "tok", "1", "video/mp4", &generatedStream{remaining: mediaSize})
				return err
			},
		},
		{
			registration: "pixelfed:oauth_oob",
			label:        "opaque_reader",
			respond: func(r *http.Request) (*http.Response, error) {
				drain(r)
				require.Greater(t, r.ContentLength, int64(mediaSize))
				return streamJSONResponse(r, http.StatusOK, `{"id":"p1","url":"https://social.example/media/1"}`, nil), nil
			},
			run: func(ctx context.Context, _ *http.Client) error {
				_, err := platform.NewPixelfedAdapter("cid", "csec", "urn:ietf:wg:oauth:2.0:oob", "https://social.example").UploadMedia(ctx, "tok", "1", "video/mp4", &generatedStream{remaining: mediaSize})
				return err
			},
		},
		{
			registration: "lemmy:app_password",
			label:        "opaque_reader",
			respond: func(r *http.Request) (*http.Response, error) {
				drain(r)
				require.Greater(t, r.ContentLength, int64(mediaSize))
				return streamJSONResponse(r, http.StatusOK, `{"msg":"ok","files":[{"file":"a.jpg"}]}`, nil), nil
			},
			run: func(ctx context.Context, _ *http.Client) error {
				_, err := platform.NewLemmyAdapter("https://lemmy.example").UploadMedia(ctx, "tok", "1", "image/jpeg", &generatedStream{remaining: mediaSize})
				return err
			},
		},
		{
			registration: "piefed:app_password",
			label:        "opaque_reader",
			respond: func(r *http.Request) (*http.Response, error) {
				drain(r)
				require.Greater(t, r.ContentLength, int64(mediaSize))
				return streamJSONResponse(r, http.StatusOK, `{"url":"https://piefed.example/img/a.jpg"}`, nil), nil
			},
			run: func(ctx context.Context, _ *http.Client) error {
				_, err := platform.NewPieFedAdapter("https://piefed.example").UploadMedia(ctx, "tok", "1", "image/jpeg", &generatedStream{remaining: mediaSize})
				return err
			},
		},
		{
			registration: "linkedin:oauth",
			label:        "video_resumable",
			respond: func(r *http.Request) (*http.Response, error) {
				drain(r)
				switch {
				case r.Method == http.MethodPost && r.URL.Query().Get("action") == "initializeUpload":
					return streamJSONResponse(r, http.StatusOK, `{"value":{"video":"urn:li:video:1","uploadToken":"t","uploadInstructions":[{"uploadUrl":"https://www.linkedin.com/dms-uploads/part1","firstByte":0,"lastByte":25165823}]}}`, nil), nil
				case r.Method == http.MethodPut:
					return streamJSONResponse(r, http.StatusOK, `{}`, http.Header{"Etag": {`"e1"`}}), nil
				case r.Method == http.MethodPost && r.URL.Query().Get("action") == "finalizeUpload":
					return streamJSONResponse(r, http.StatusOK, `{}`, nil), nil
				default:
					return streamJSONResponse(r, http.StatusOK, `{"status":"AVAILABLE"}`, nil), nil
				}
			},
			run: func(ctx context.Context, _ *http.Client) error {
				_, err := platform.NewLinkedInAdapter("", "", "", false).UploadMediaResumable(ctx, "tok", "member-1", platform.UploadMediaRequest{
					MimeType: "video/mp4", Size: mediaSize, OpenReaderAt: generatedRanged(mediaSize),
				}, platform.ResumableMediaUploadState{}, func(platform.ResumableMediaUploadState) error { return nil })
				return err
			},
		},
		{
			registration: "youtube:oauth",
			label:        "metadata_opaque_reader",
			respond: func(r *http.Request) (*http.Response, error) {
				drain(r)
				switch {
				case r.Method == http.MethodPost && strings.Contains(r.URL.Path, "/upload/youtube/v3/videos"):
					return streamJSONResponse(r, http.StatusOK, `{}`, http.Header{"Location": {"https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=1"}}), nil
				case r.Method == http.MethodPut:
					rangeHdr := r.Header.Get("Content-Range")
					if strings.Contains(rangeHdr, "-25165823/") {
						return streamJSONResponse(r, http.StatusCreated, `{"id":"yt-1"}`, nil), nil
					}
					parts := strings.Split(strings.TrimPrefix(rangeHdr, "bytes "), "/")
					end := strings.Split(parts[0], "-")[1]
					return streamJSONResponse(r, http.StatusPermanentRedirect, ``, http.Header{"Range": {"bytes=0-" + end}}), nil
				default:
					return streamJSONResponse(r, http.StatusOK, `{}`, nil), nil
				}
			},
			run: func(ctx context.Context, _ *http.Client) error {
				_, err := platform.NewYouTubeAdapter("cid", "csec", "https://app.example/cb").UploadMediaWithMetadata(ctx, "tok", "ch-1", platform.UploadMediaRequest{
					MimeType: "video/mp4", Size: mediaSize, Title: "Large stream",
					Settings: map[string]any{"privacy": "private", "category_id": "22"},
					Reader:   &generatedStream{remaining: mediaSize},
				})
				return err
			},
		},
		{
			registration: "peertube:app_password",
			label:        "resumable_chunks",
			respond: func(r *http.Request) (*http.Response, error) {
				drain(r)
				switch {
				case r.Method == http.MethodGet && strings.Contains(r.URL.Path, "/video-channels/"):
					return streamJSONResponse(r, http.StatusOK, `{"id":7,"name":"demos"}`, nil), nil
				case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/upload-resumable"):
					return streamJSONResponse(r, http.StatusCreated, `{}`, http.Header{"Location": {"/api/v1/videos/upload-resumable?upload_id=1"}}), nil
				case r.Method == http.MethodPut:
					rangeHdr := r.Header.Get("Content-Range")
					if strings.Contains(rangeHdr, "-25165823/") {
						return streamJSONResponse(r, http.StatusOK, `{"video":{"uuid":"pt-1"}}`, nil), nil
					}
					parts := strings.Split(strings.TrimPrefix(rangeHdr, "bytes "), "/")
					end := strings.Split(parts[0], "-")[1]
					return streamJSONResponse(r, 308, ``, http.Header{"Range": {"bytes=0-" + end}}), nil
				default:
					return streamJSONResponse(r, http.StatusOK, `{}`, nil), nil
				}
			},
			run: func(ctx context.Context, _ *http.Client) error {
				_, err := platform.NewPeerTubeAdapter("https://tube.example").UploadMediaResumable(ctx, "tok", "demos", platform.UploadMediaRequest{
					MimeType: "video/mp4", Size: mediaSize, Title: "Large stream", OpenReaderAt: generatedRanged(mediaSize),
				}, platform.ResumableMediaUploadState{}, func(platform.ResumableMediaUploadState) error { return nil })
				return err
			},
		},
		{
			registration: "tiktok:oauth",
			label:        "inbox_stream",
			respond: func(r *http.Request) (*http.Response, error) {
				drain(r)
				switch r.URL.Path {
				case "/v2/post/publish/inbox/video/init/":
					return streamJSONResponse(r, http.StatusOK, `{"data":{"publish_id":"pub-1","upload_url":"https://open-upload.tiktokapis.com/video/?upload_id=1"},"error":{"code":"ok"}}`, nil), nil
				case "/v2/post/publish/status/fetch/":
					return streamJSONResponse(r, http.StatusOK, `{"data":{"status":"SEND_TO_USER_INBOX"},"error":{"code":"ok"}}`, nil), nil
				default:
					return streamJSONResponse(r, http.StatusCreated, `{}`, nil), nil
				}
			},
			run: func(ctx context.Context, _ *http.Client) error {
				_, err := platform.NewTikTokAdapter("key", "secret", "https://app.example/cb").UploadMediaWithMetadata(ctx, "tok", "open-1", platform.UploadMediaRequest{
					MimeType: "video/mp4", Size: mediaSize, Reader: &generatedStream{remaining: mediaSize},
					Settings: map[string]any{"content_posting_method": "UPLOAD"},
				})
				return err
			},
		},
		{
			registration: "x:oauth",
			label:        "video_resumable",
			respond: func(r *http.Request) (*http.Response, error) {
				drain(r)
				switch {
				case strings.HasSuffix(r.URL.Path, "/initialize"):
					return streamJSONResponse(r, http.StatusOK, `{"data":{"id":"x-media-1","expires_after_secs":3600}}`, nil), nil
				case strings.HasSuffix(r.URL.Path, "/append"):
					return streamJSONResponse(r, http.StatusNoContent, ``, nil), nil
				case strings.HasSuffix(r.URL.Path, "/finalize"):
					return streamJSONResponse(r, http.StatusOK, `{"data":{"id":"x-media-1"}}`, nil), nil
				default:
					return streamJSONResponse(r, http.StatusOK, `{"data":{"id":"x-media-1"}}`, nil), nil
				}
			},
			run: func(ctx context.Context, _ *http.Client) error {
				_, err := platform.NewXAdapter("cid", "csec", "https://app.example/cb").UploadMediaResumable(ctx, "oauth2-bearer-token", "1000", platform.UploadMediaRequest{
					MimeType: "video/mp4", Size: mediaSize, OpenReaderAt: generatedRanged(mediaSize),
				}, platform.ResumableMediaUploadState{}, func(platform.ResumableMediaUploadState) error { return nil })
				return err
			},
		},
		{
			registration: "bluesky:app_password",
			label:        "video_stream",
			respond: func(r *http.Request) (*http.Response, error) {
				drain(r)
				switch {
				case strings.Contains(r.URL.Path, "getSession"):
					return streamJSONResponse(r, http.StatusOK, `{"did":"did:plc:openpost","emailConfirmed":true}`, nil), nil
				case strings.Contains(r.URL.Path, "getServiceAuth"):
					return streamJSONResponse(r, http.StatusOK, `{"token":"svc-tok"}`, nil), nil
				case strings.Contains(r.URL.Path, "uploadVideo"):
					return streamJSONResponse(r, http.StatusOK, `{"jobId":"job-1","state":"JOB_STATE_COMPLETED","blob":{"$type":"blob","ref":{"$link":"bafk1"},"mimeType":"video/mp4","size":25165824}}`, nil), nil
				default:
					return streamJSONResponse(r, http.StatusOK, `{}`, nil), nil
				}
			},
			run: func(ctx context.Context, _ *http.Client) error {
				_, err := platform.NewBlueskyAdapter("").UploadMediaResumable(ctx, "tok", "did:plc:openpost", platform.UploadMediaRequest{
					MimeType: "video/mp4", Size: mediaSize, OpenReaderAt: generatedRanged(mediaSize),
				}, platform.ResumableMediaUploadState{}, func(platform.ResumableMediaUploadState) error { return nil })
				return err
			},
		},
		{
			registration: "facebook:oauth",
			label:        "page_video_multipart",
			respond: func(r *http.Request) (*http.Response, error) {
				drain(r)
				require.Greater(t, r.ContentLength, int64(mediaSize))
				return streamJSONResponse(r, http.StatusOK, `{"id":"fb-video-1"}`, nil), nil
			},
			run: func(ctx context.Context, _ *http.Client) error {
				_, err := platform.NewFacebookAdapter("", "", "").PublishWithMedia(ctx, "tok", "page-1", &platform.PublishRequest{
					Profile: "long_video", Media: []platform.MediaItem{{MimeType: "video/mp4", Size: mediaSize}},
				}, []platform.UploadMediaRequest{{MimeType: "video/mp4", Filename: "v.mp4", Size: mediaSize, Reader: &generatedStream{remaining: mediaSize}}})
				return err
			},
		},
		{
			registration: "pinterest:oauth",
			label:        "video_resumable",
			respond: func(r *http.Request) (*http.Response, error) {
				drain(r)
				switch {
				case r.Method == http.MethodPost && r.URL.Host == "api.pinterest.com":
					return streamJSONResponse(r, http.StatusCreated, `{"media_id":"700000001","upload_url":"https://pin-upload.s3.amazonaws.com/","upload_parameters":{"key":"val"}}`, nil), nil
				case r.Method == http.MethodGet && r.URL.Host == "api.pinterest.com":
					return streamJSONResponse(r, http.StatusOK, `{"media_id":"700000001","status":"succeeded"}`, nil), nil
				default:
					return streamJSONResponse(r, http.StatusNoContent, ``, nil), nil
				}
			},
			run: func(ctx context.Context, _ *http.Client) error {
				_, err := platform.NewPinterestAdapter("", "", "").UploadMediaResumable(ctx, "tok", "acct", platform.UploadMediaRequest{
					MimeType: "video/mp4", Size: mediaSize, OpenReaderAt: generatedRanged(mediaSize),
					ThumbnailMimeType: "image/jpeg", ThumbnailSize: 3, ThumbnailReader: strings.NewReader("jpg"),
				}, platform.ResumableMediaUploadState{}, func(platform.ResumableMediaUploadState) error { return nil })
				return err
			},
		},
		{
			registration: "discord:webhook",
			label:        "multipart_stream",
			respond: func(r *http.Request) (*http.Response, error) {
				drain(r)
				return streamJSONResponse(r, http.StatusOK, `{"id":"1100000000000000001","channel_id":"200"}`, nil), nil
			},
			run: func(ctx context.Context, _ *http.Client) error {
				_, err := platform.NewDiscordAdapter().PublishWithMedia(ctx, "https://discord.com/api/webhooks/100/hook-token", "100", &platform.PublishRequest{
					Content: "Update", Profile: "short_video", Media: []platform.MediaItem{{MimeType: "video/mp4", Size: mediaSize}},
				}, []platform.UploadMediaRequest{{MimeType: "video/mp4", Filename: "v.mp4", Size: mediaSize, Reader: &generatedStream{remaining: mediaSize}}})
				return err
			},
		},
		{
			registration: "discord:bot",
			label:        "multipart_stream",
			respond: func(r *http.Request) (*http.Response, error) {
				drain(r)
				switch {
				case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/guilds/100"):
					return streamJSONResponse(r, http.StatusOK, `{"id":"100","roles":[{"id":"100","permissions":"35840"}]}`, nil), nil
				case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/users/@me"):
					return streamJSONResponse(r, http.StatusOK, `{"id":"300"}`, nil), nil
				case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/members/300"):
					return streamJSONResponse(r, http.StatusOK, `{"user":{"id":"300"}}`, nil), nil
				case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/channels"):
					return streamJSONResponse(r, http.StatusOK, `[{"id":"200","guild_id":"100","name":"general","type":0}]`, nil), nil
				default:
					return streamJSONResponse(r, http.StatusOK, `{"id":"1100000000000000001","channel_id":"200"}`, nil), nil
				}
			},
			run: func(ctx context.Context, _ *http.Client) error {
				_, err := platform.NewDiscordBotAdapter("client-id", "client-secret", "bot-token", "https://app.example.test/callback").PublishWithMedia(ctx, "", "100", &platform.PublishRequest{
					Content: "Update", Profile: "short_video", Settings: map[string]any{"channel_id": "200"},
					Media: []platform.MediaItem{{MimeType: "video/mp4", Size: mediaSize}},
				}, []platform.UploadMediaRequest{{MimeType: "video/mp4", Filename: "v.mp4", Size: mediaSize, Reader: &generatedStream{remaining: mediaSize}}})
				return err
			},
		},
		{
			registration: "telegram:bot",
			label:        "multipart_stream",
			respond: func(r *http.Request) (*http.Response, error) {
				drain(r)
				switch {
				case strings.HasSuffix(r.URL.Path, "/getMe"):
					return streamJSONResponse(r, http.StatusOK, `{"ok":true,"result":{"id":7}}`, nil), nil
				case strings.HasSuffix(r.URL.Path, "/getChat"):
					return streamJSONResponse(r, http.StatusOK, `{"ok":true,"result":{"id":-100123,"type":"channel"}}`, nil), nil
				case strings.HasSuffix(r.URL.Path, "/getChatMember"):
					return streamJSONResponse(r, http.StatusOK, `{"ok":true,"result":{"status":"administrator","can_post_messages":true}}`, nil), nil
				default:
					return streamJSONResponse(r, http.StatusOK, `{"ok":true,"result":{"message_id":4200001,"chat":{"id":-100123}}}`, nil), nil
				}
			},
			run: func(ctx context.Context, client *http.Client) error {
				svc := telegram.NewService(db, telegram.NewHTTPBotAPI("token", client), "testbot", "secret")
				_, err := svc.PublishWithMedia(ctx, "", telegramChat, &platform.PublishRequest{
					OperationID: "op-tg-stream", RenditionID: "ren-tg-stream",
					Content: "Update", Profile: "short_video", Settings: map[string]any{"chat_id": telegramChat},
					Media: []platform.MediaItem{{MimeType: "video/mp4", Size: mediaSize}},
				}, []platform.UploadMediaRequest{{MimeType: "video/mp4", Filename: "v.mp4", Size: mediaSize, Reader: &generatedStream{remaining: mediaSize}}})
				return err
			},
		},
		{
			registration: "devnull:ssh_signature",
			label:        "rejects_over_limit_without_buffering_stream",
			expectErr:    true,
			respond: func(r *http.Request) (*http.Response, error) {
				drain(r)
				return streamJSONResponse(r, http.StatusOK, "Committed: https://dev-null.sh/1", nil), nil
			},
			run: func(ctx context.Context, _ *http.Client) error {
				_, err := platform.NewDevNullAdapter("").PublishWithMedia(ctx, devNullCredential(), "openpost", &platform.PublishRequest{
					Content: "Launch update", Profile: "image_post", Media: []platform.MediaItem{{MimeType: "image/png", Size: mediaSize}},
				}, []platform.UploadMediaRequest{{MimeType: "image/png", Filename: "big.png", Size: mediaSize, Reader: &generatedStream{remaining: mediaSize}}})
				return err
			},
		},
		{
			registration: "snapchat:oauth",
			label:        "rejects_over_limit_without_buffering_stream",
			expectErr:    true,
			respond: func(r *http.Request) (*http.Response, error) {
				drain(r)
				return streamJSONResponse(r, http.StatusOK, `{"request_status":"SUCCESS"}`, nil), nil
			},
			run: func(ctx context.Context, _ *http.Client) error {
				_, err := conformancePublisher(t, db, http.DefaultClient, "snapchat", "oauth").(platform.DirectMediaPublisher).PublishWithMedia(ctx, "tok", snapProfile, &platform.PublishRequest{
					Profile: "story", OutputProfile: "snapchat.story",
				}, []platform.UploadMediaRequest{{MimeType: "image/jpeg", Filename: "big.jpg", Size: mediaSize, Reader: &generatedStream{remaining: mediaSize}}})
				return err
			},
		},
	}

	// URL-only and text-only publishers never buffer uploaded media streams.
	nonBinaryRegistrations := []string{
		"instagram:oauth",
		"instagram:instagram_login",
		"threads:oauth",
		"googlebusiness:oauth",
		"slack:bot",
	}
	nonBinaryCases := make([]streamCase, 0, len(nonBinaryRegistrations))
	for _, registration := range nonBinaryRegistrations {
		provider, mode, _ := strings.Cut(registration, ":")
		nonBinaryCases = append(nonBinaryCases, streamCase{
			registration: registration,
			label:        "rejects_binary_upload_without_reading",
			expectErr:    true,
			respond: func(r *http.Request) (*http.Response, error) {
				drain(r)
				return streamJSONResponse(r, http.StatusOK, `{}`, nil), nil
			},
			run: func(ctx context.Context, client *http.Client) error {
				pub := conformancePublisher(t, db, client, provider, mode)
				uploader, ok := pub.(platform.MediaUploader)
				if !ok {
					return io.ErrUnexpectedEOF
				}
				_, err := uploader.UploadMedia(ctx, "tok", "acct", "video/mp4", &generatedStream{remaining: mediaSize})
				return err
			},
		})
	}

	allCases := make([]streamCase, 0, len(cases)+len(nonBinaryCases))
	allCases = append(allCases, cases...)
	allCases = append(allCases, nonBinaryCases...)
	covered := map[string]bool{}
	for _, tc := range allCases {
		covered[tc.registration] = true
		t.Run(strings.ReplaceAll(tc.registration, ":", "_")+"/"+tc.label, func(t *testing.T) {
			client := &http.Client{Transport: streamRoundTripFunc(tc.respond)}
			platform.ReplaceHTTPClientForTest(t, client)
			runtime.GC()
			var before, after runtime.MemStats
			runtime.ReadMemStats(&before)
			err := tc.run(t.Context(), client)
			runtime.ReadMemStats(&after)
			if tc.expectErr {
				require.Error(t, err)
			} else {
				require.NoError(t, err)
			}
			allocated := after.TotalAlloc - before.TotalAlloc
			require.Less(t, allocated, uint64(allocLimit), "%s/%s allocated %d bytes while handling %d-byte stream", tc.registration, tc.label, allocated, mediaSize)
		})
	}

	for _, registration := range platform.PublisherRegistrationsForTest() {
		require.True(t, covered[registration], "%s must have a streaming-upload allocation scenario in TestPublishersStreamLargeMediaWithinAllocationLimit", registration)
	}
}

func TestPeerTubeCrossOriginUploadErrorIsActionable(t *testing.T) {
	client := &http.Client{Transport: streamRoundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.Method == http.MethodGet && strings.Contains(r.URL.Path, "/video-channels/") {
			return streamJSONResponse(r, http.StatusOK, `{"id":7,"name":"demos"}`, nil), nil
		}
		return streamJSONResponse(r, http.StatusCreated, `{}`, http.Header{
			"Location": {"https://cdn.other.example/api/v1/videos/upload-resumable?upload_id=1"},
		}), nil
	})}
	platform.ReplaceHTTPClientForTest(t, client)

	_, err := platform.NewPeerTubeAdapter("https://tube.example").UploadMediaResumable(t.Context(), "tok", "demos", platform.UploadMediaRequest{
		MimeType: "video/mp4", Size: 4, Title: "Demo video", OpenReaderAt: generatedRanged(4),
	}, platform.ResumableMediaUploadState{}, func(platform.ResumableMediaUploadState) error { return nil })
	require.ErrorContains(t, err, "sends uploads to another address")
	require.ErrorContains(t, err, "connect the account with that address")
}

func TestTikTokInboxUploadWorksWithS3StorageReturning416AtEOF(t *testing.T) {
	var mu sync.Mutex
	objects := map[string][]byte{}
	var got416 bool

	s3Server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		key := strings.TrimPrefix(r.URL.Path, "/media/")
		switch r.Method {
		case http.MethodPut:
			body, err := io.ReadAll(r.Body)
			if err != nil {
				http.Error(w, err.Error(), http.StatusInternalServerError)
				return
			}
			mu.Lock()
			objects[key] = body
			mu.Unlock()
			w.Header().Set("ETag", `"etag-1"`)
			w.WriteHeader(http.StatusOK)
		case http.MethodDelete:
			mu.Lock()
			delete(objects, key)
			mu.Unlock()
			w.WriteHeader(http.StatusNoContent)
		case http.MethodGet:
			mu.Lock()
			data, ok := objects[key]
			mu.Unlock()
			if !ok {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			byteRange := r.Header.Get("Range")
			if byteRange != "" {
				rawStart := strings.TrimSuffix(strings.TrimPrefix(byteRange, "bytes="), "-")
				start, err := strconv.Atoi(rawStart)
				if err != nil || start < 0 || start >= len(data) {
					mu.Lock()
					got416 = true
					mu.Unlock()
					w.Header().Set("Content-Range", fmt.Sprintf("bytes */%d", len(data)))
					w.WriteHeader(http.StatusRequestedRangeNotSatisfiable)
					return
				}
				w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, len(data)-1, len(data)))
				w.Header().Set("Content-Length", strconv.Itoa(len(data)-start))
				w.WriteHeader(http.StatusPartialContent)
				_, _ = w.Write(data[start:])
				return
			}
			w.Header().Set("Content-Length", strconv.Itoa(len(data)))
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(data)
		default:
			w.WriteHeader(http.StatusMethodNotAllowed)
		}
	}))
	defer s3Server.Close()

	storage, err := mediastore.NewS3Storage(t.Context(), mediastore.S3Config{
		Endpoint:        s3Server.URL,
		Region:          "us-east-1",
		Bucket:          "media",
		AccessKeyID:     "test",
		SecretAccessKey: "test",
		ForcePathStyle:  true,
	})
	require.NoError(t, err)

	// 11 MiB exercises multi-chunk TikTok uploads (> 10 MiB threshold) as well as
	// the final chunk check against S3.
	payload := bytes.Repeat([]byte("t"), 11*1024*1024)
	savedKey := "tiktok-video.mp4"
	mu.Lock()
	objects[savedKey] = payload
	mu.Unlock()

	var uploaded bytes.Buffer
	client := &http.Client{Transport: streamRoundTripFunc(func(r *http.Request) (*http.Response, error) {
		switch {
		case r.Method == http.MethodPost && strings.Contains(r.URL.Path, "/video/init/"):
			return streamJSONResponse(r, http.StatusOK, `{"data":{"publish_id":"pub-s3-1","upload_url":"https://open-upload.tiktokapis.com/video/?upload_id=s3"}}`, nil), nil
		case r.Method == http.MethodPut:
			chunk, readErr := io.ReadAll(r.Body)
			if readErr != nil {
				return nil, readErr
			}
			uploaded.Write(chunk)
			return streamJSONResponse(r, http.StatusCreated, `{}`, nil), nil
		default:
			return streamJSONResponse(r, http.StatusOK, `{"data":{"status":"SEND_TO_USER_INBOX"}}`, nil), nil
		}
	})}
	platform.ReplaceHTTPClientForTest(t, client)

	publishID, err := platform.NewTikTokAdapter("key", "secret", "").UploadMediaWithMetadata(t.Context(), "access", "account", platform.UploadMediaRequest{
		Size:     int64(len(payload)),
		MimeType: "video/mp4",
		Settings: map[string]any{"content_posting_method": "UPLOAD"},
		OpenReaderAt: func(offset int64) (io.ReadCloser, error) {
			return storage.OpenRange(t.Context(), savedKey, offset)
		},
	})
	require.NoError(t, err)
	require.Equal(t, "pub-s3-1", publishID)
	require.Equal(t, len(payload), uploaded.Len())
	require.False(t, got416, "TikTok upload must never open S3 at offset == size and trigger 416")

	// Declaring a smaller size than the stored S3 object must fail before finishing.
	uploaded.Reset()
	_, err = platform.NewTikTokAdapter("key", "secret", "").UploadMediaWithMetadata(t.Context(), "access", "account", platform.UploadMediaRequest{
		Size:     int64(len(payload) - 1024),
		MimeType: "video/mp4",
		Settings: map[string]any{"content_posting_method": "UPLOAD"},
		OpenReaderAt: func(offset int64) (io.ReadCloser, error) {
			return storage.OpenRange(t.Context(), savedKey, offset)
		},
	})
	require.ErrorContains(t, err, "exceeds declared size")
	require.False(t, got416)
}
