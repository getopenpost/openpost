package platform_test

import (
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/stretchr/testify/require"
)

func (run *writeRun) refusedParts() []string {
	run.t.Helper()
	var rendition models.Rendition
	require.NoError(run.t, run.db.NewSelect().Model(&rendition).Where("id = ?", run.input.RenditionID).Scan(run.t.Context()))
	return rendition.RefusedParts
}

const blueskyLivePost = `{"uri":"at://did:plc:openpost/app.bsky.feed.post/3kpost","cid":"bafypost"}`

func TestBlueskyReportsARefusedReplyLimit(t *testing.T) {
	limited := platform.PublishRequest{Content: "Hello", Settings: map[string]any{"thread_gate": "nobody"}}
	for _, tc := range []struct {
		name    string
		request platform.PublishRequest
		gate    int
		want    []string
	}{
		{"refused", limited, http.StatusForbidden, []string{"reply_limit"}},
		{"accepted", limited, http.StatusOK, nil},
		{"not asked for", platform.PublishRequest{Content: "Hello"}, http.StatusForbidden, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			run := blueskyRun(t, tc.request, func(call fakeCall) (int, string) {
				if call.path == blueskyPut {
					return tc.gate, `{}`
				}
				return http.StatusOK, blueskyLivePost
			})
			// The second run is a job that stopped right after the acceptance.
			for range 2 {
				_, err := run.execute()
				require.NoError(t, err)
				run.requireAttempt(providerwrite.StatusAccepted, platform.PublishSubmissionAccepted, platform.PublishRetryNever)
				require.ElementsMatch(t, tc.want, run.refusedParts())
			}
			require.Len(t, run.fake.sent(http.MethodPost, blueskyCreate), 1)
		})
	}
}

func TestBlueskySetsTheReplyLimitAfterAWorkerStopped(t *testing.T) {
	stopped := false
	run := blueskyRun(t, platform.PublishRequest{Content: "Hello", Settings: map[string]any{"thread_gate": "nobody"}}, nil)
	run.fake.respond = func(call fakeCall) (int, string) {
		if call.path != blueskyPut {
			return http.StatusOK, blueskyLivePost
		}
		if !stopped {
			stopped = true
			panic("worker stopped")
		}
		return http.StatusForbidden, `{}`
	}
	require.Panics(t, func() { _, _ = run.execute() })
	require.Contains(t, run.attempt().ExternalID, "3kpost", "the live post is saved before its reply limit")

	_, err := run.execute()
	require.NoError(t, err)
	run.requireAttempt(providerwrite.StatusAccepted, platform.PublishSubmissionAccepted, platform.PublishRetryNever)
	require.Equal(t, []string{"reply_limit"}, run.refusedParts())
	require.Len(t, run.fake.sent(http.MethodPost, blueskyCreate), 1)
}

func TestUploadedVideoKeepsItsRefusedParts(t *testing.T) {
	for _, tc := range []struct {
		name     string
		uploader platform.ResumableMetadataMediaUploader
		refuses  string
		settings map[string]any
		saved    platform.ResumableMediaUploadState
		want     []platform.PostPart
	}{
		{"youtube thumbnail", platform.NewYouTubeAdapter("", "", ""), "/thumbnails/set", nil, platform.ResumableMediaUploadState{}, []platform.PostPart{platform.PartThumbnail}},
		{"youtube playlist", platform.NewYouTubeAdapter("", "", ""), "/v3/playlistItems", map[string]any{"playlist_id": "list-1"}, platform.ResumableMediaUploadState{}, []platform.PostPart{platform.PartPlaylist}},
		{"youtube translations", platform.NewYouTubeAdapter("", "", ""), "/v3/videos", map[string]any{
			"default_language": "en", "localizations": map[string]any{"pt": map[string]any{"title": "Lançamento"}},
		}, platform.ResumableMediaUploadState{}, []platform.PostPart{platform.PartTranslations}},
		{"youtube captions", platform.NewYouTubeAdapter("", "", ""), "/v3/captions", map[string]any{"caption_language": "en"}, platform.ResumableMediaUploadState{}, []platform.PostPart{platform.PartCaptions}},
		{"youtube keeps a part an earlier run lost", platform.NewYouTubeAdapter("", "", ""), "none", nil, platform.ResumableMediaUploadState{
			OpaqueState: `{"thumbnail_applied":true}`, RefusedParts: []platform.PostPart{platform.PartThumbnail},
		}, []platform.PostPart{platform.PartThumbnail}},
		{"youtube ordinary", platform.NewYouTubeAdapter("", "", ""), "none", nil, platform.ResumableMediaUploadState{}, nil},
		{"peertube thumbnail", platform.NewPeerTubeAdapter("https://tube.example"), "/api/v1/videos/video-1", nil, platform.ResumableMediaUploadState{}, []platform.PostPart{platform.PartThumbnail}},
		{"peertube captions", platform.NewPeerTubeAdapter("https://tube.example"), "/captions", nil, platform.ResumableMediaUploadState{}, []platform.PostPart{platform.PartCaptions}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			refused := 0
			fake := &fakeProvider{respond: func(call fakeCall) (int, string) {
				if call.method != http.MethodGet && strings.HasSuffix(call.path, tc.refuses) {
					refused++
					return http.StatusForbidden, `{}`
				}
				if call.method == http.MethodGet && strings.HasSuffix(call.path, "/v3/videos") {
					return http.StatusOK, `{"items":[{"id":"video-1","status":{"uploadStatus":"processed"},"snippet":{"title":"Launch","categoryId":"22"}}]}`
				}
				return http.StatusOK, `{"id":7,"items":[]}`
			}}
			platform.ReplaceHTTPClientForTest(t, &http.Client{Transport: fake})
			req := platform.UploadMediaRequest{
				MimeType: "video/mp4", Size: 5, Title: "Launch", ThumbnailReader: strings.NewReader("jpeg"),
				Settings:     map[string]any{"privacy": "public", "category_id": "22"},
				OpenReaderAt: func(int64) (io.ReadCloser, error) { return nil, errors.New("the video must not be read again") },
			}
			for key, value := range tc.settings {
				req.Settings[key] = value
			}
			if strings.Contains(tc.name, "captions") {
				req.CaptionReader, req.CaptionFilename, req.CaptionMimeType = strings.NewReader("WEBVTT"), "en.vtt", "text/vtt"
				req.CaptionSize = 6
			}
			state := tc.saved
			state.ProviderMediaID = "video-1"
			var saved platform.ResumableMediaUploadState
			id, err := tc.uploader.UploadMediaResumable(t.Context(), "token", "demos", req, state, func(next platform.ResumableMediaUploadState) error {
				saved = next
				return nil
			})
			require.NoError(t, err)
			require.Equal(t, "video-1", id)
			require.Equal(t, tc.want, saved.RefusedParts)
			if len(tc.want) > 0 && tc.refuses != "none" {
				require.Equal(t, 1, refused)
			}
		})
	}
}
