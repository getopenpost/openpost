package zernio

import (
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/require"
)

func threadUpload(t *testing.T, key, mimeType string) []exchange {
	id := strings.ReplaceAll(key, "-", "_")
	return []exchange{
		{request: "POST /v2/media/uploads", status: 201, body: `{"id":"` + id + `","uploadUrl":"https://storage.example/` + id + `"}`, check: func(r *http.Request) {
			require.Equal(t, "upload-pw_operation-"+key, r.Header.Get("Idempotency-Key"))
			body, err := io.ReadAll(r.Body)
			require.NoError(t, err)
			require.JSONEq(t, fmt.Sprintf(`{"filename":%q,"contentType":%q,"size":5}`, strings.Replace(mimeType, "/", ".", 1), mimeType), string(body))
		}},
		{request: "PUT https://storage.example/" + id, status: 200, check: func(r *http.Request) {
			require.Equal(t, mimeType, r.Header.Get("Content-Type"))
		}},
		{request: "POST /v2/media/uploads/" + id + "/complete", status: 200, body: `{"id":"` + id + `","status":"completed","url":"https://media.example/` + key + `"}`},
	}
}

func threadRequest(output string) (*platform.PublishRequest, []platform.ThreadPost) {
	post := func(content string, media ...platform.UploadMediaRequest) platform.ThreadPost {
		return platform.ThreadPost{Request: &platform.PublishRequest{Content: content, Profile: models.ContentProfileThread, OutputProfile: output}, Media: media}
	}
	image := platform.UploadMediaRequest{Reader: strings.NewReader("image"), MimeType: "image/png", Size: 5, Width: 1080, Height: 1080}
	video := platform.UploadMediaRequest{Reader: strings.NewReader("video"), MimeType: "video/mp4", Size: 5, Width: 1080, Height: 1920, DurationMS: 15000}
	posts := []platform.ThreadPost{post("First", image), post("Second"), post("Third", video)}
	posts[0].Request.MediaAltTexts = []string{"An orchard"}
	return &platform.PublishRequest{Content: "First", Profile: models.ContentProfileThread, OutputProfile: output, IdempotencyKey: "pw_operation"}, posts
}

func TestThreadPublishesEveryPostInOneRequest(t *testing.T) {
	for _, tc := range []struct{ network, remote, url string }{
		{"x", "twitter", "https://x.com/handle/status/1001"},
		{"threads", "threads", "https://www.threads.net/@handle/post/abc"},
		{"bluesky", "bluesky", "https://bsky.app/profile/handle/post/abc"},
	} {
		t.Run(tc.network, func(t *testing.T) {
			var begun bool
			var checkpoint platform.PublishResult
			steps := append(threadUpload(t, "s0-0", "image/png"), threadUpload(t, "s2-0", "video/mp4")...)
			published := `{"id":"42","platforms":[{"platform":"` + tc.remote + `","accountId":"dest","status":"published","platformPostId":"1001","platformPostUrl":"` + tc.url + `?s=20"}]}`
			steps = append(steps,
				exchange{request: "POST /v2/posts", status: 202, location: "/v2/jobs/job_post_42", body: `{"id":"42"}`, check: func(r *http.Request) {
					require.True(t, begun)
					require.Equal(t, "pw_operation", r.Header.Get("Idempotency-Key"))
					body, err := io.ReadAll(r.Body)
					require.NoError(t, err)
					require.JSONEq(t, `{"content":"First","publishNow":true,"platforms":[{"platform":"`+tc.remote+`","accountId":"dest","platformOptions":{"threadItems":[
						{"content":"First","mediaItems":[{"type":"image","url":"https://media.example/s0-0","altText":"An orchard"}]},
						{"content":"Second"},
						{"content":"Third","mediaItems":[{"type":"video","url":"https://media.example/s2-0"}]}]}}]}`, string(body))
				}},
				exchange{request: "GET /v2/jobs/job_post_42", status: 200, body: `{"id":"job_post_42","type":"post_publish","status":"succeeded","result":{"postId":"42"}}`},
				exchange{request: "GET /v2/posts/42", status: 200, body: published},
			)
			p := mock(t, steps...).Publisher("secret", tc.network, "dest", &testGuard{onReject: func() { t.Fatal("rejected key") }}).(platform.ThreadPublisher)
			req, posts := threadRequest(tc.network + ".thread")
			req.SetWriteFence(func(result platform.PublishResult) error {
				require.False(t, begun)
				require.Equal(t, platform.PublishRetryNever, result.RetrySafety)
				begun = true
				return nil
			}, func(result platform.PublishResult) error { checkpoint = result; return nil })
			result, err := p.PublishThread(t.Context(), "", "", req, posts)
			require.NoError(t, err)
			require.Equal(t, result, checkpoint)
			require.Equal(t, platform.PublishSubmissionPending, result.SubmissionState)
			require.Equal(t, "job_post_42", result.ProviderReference)

			// A restarted worker resumes from the stored reference without
			// uploading or posting again.
			resumed, posts := threadRequest(tc.network + ".thread")
			resumed.ResumeProviderReference = result.ProviderReference
			done, err := p.PublishThread(t.Context(), "", "", resumed, posts)
			require.NoError(t, err)
			require.Equal(t, platform.PublishSubmissionAccepted, done.SubmissionState)
			require.Equal(t, "1001", done.ExternalID)
			require.EqualValues(t, tc.url, done.ExternalURL)
		})
	}
}

func TestThreadAllowsMixedThreadsCarouselPost(t *testing.T) {
	steps := append(threadUpload(t, "s0-0", "image/png"), threadUpload(t, "s0-1", "video/mp4")...)
	steps = append(steps, exchange{request: "POST /v2/posts", status: 201, body: `{"id":"42","platforms":[]}`, check: func(r *http.Request) {
		body, err := io.ReadAll(r.Body)
		require.NoError(t, err)
		require.JSONEq(t, `{"content":"First","publishNow":true,"platforms":[{"platform":"threads","accountId":"dest","platformOptions":{"threadItems":[
			{"content":"First","mediaItems":[{"type":"image","url":"https://media.example/s0-0","altText":"An orchard"},{"type":"video","url":"https://media.example/s0-1"}]},
			{"content":"Second"}]}}]}`, string(body))
	}})
	req, posts := threadRequest("threads.thread")
	posts[0].Media = append(posts[0].Media, posts[2].Media...)
	posts = posts[:2]
	result, err := mock(t, steps...).Publisher("secret", "threads", "dest", nil).(platform.ThreadPublisher).PublishThread(t.Context(), "", "", req, posts)
	require.NoError(t, err)
	require.Equal(t, platform.PublishSubmissionPending, result.SubmissionState)
}

func TestThreadRejectsEveryPostBeforeUpload(t *testing.T) {
	for name, mutate := range map[string]func(*platform.PublishRequest, []platform.ThreadPost) []platform.ThreadPost{
		"unsupported setting": func(_ *platform.PublishRequest, p []platform.ThreadPost) []platform.ThreadPost {
			p[2].Request.Settings = map[string]any{"reply_settings": "following"}
			return p
		},
		"too many images": func(_ *platform.PublishRequest, p []platform.ThreadPost) []platform.ThreadPost {
			for range 4 {
				p[0].Media = append(p[0].Media, p[0].Media[0])
			}
			return p
		},
		"video with image": func(_ *platform.PublishRequest, p []platform.ThreadPost) []platform.ThreadPost {
			p[2].Media = append(p[2].Media, p[0].Media[0])
			return p
		},
		"reply": func(_ *platform.PublishRequest, p []platform.ThreadPost) []platform.ThreadPost {
			p[1].Request.ReplyToID = "100"
			return p
		},
		"other format": func(_ *platform.PublishRequest, p []platform.ThreadPost) []platform.ThreadPost {
			p[1].Request.OutputProfile = "x.post"
			return p
		},
		"post format": func(r *platform.PublishRequest, p []platform.ThreadPost) []platform.ThreadPost {
			r.Profile, r.OutputProfile = models.ContentProfileShortText, "x.post"
			for _, post := range p {
				post.Request.Profile, post.Request.OutputProfile = r.Profile, r.OutputProfile
			}
			return p
		},
		"missing post": func(_ *platform.PublishRequest, p []platform.ThreadPost) []platform.ThreadPost {
			p[1].Request = nil
			return p
		},
		"empty": func(*platform.PublishRequest, []platform.ThreadPost) []platform.ThreadPost { return nil },
		"stale settings": func(_ *platform.PublishRequest, p []platform.ThreadPost) []platform.ThreadPost {
			p[1].Request.SettingsJSON = `{"alt_text":"x"}`
			return p
		},
		"too long": func(_ *platform.PublishRequest, p []platform.ThreadPost) []platform.ThreadPost {
			p[1].Request.Content = strings.Repeat("a", 25001)
			return p
		},
	} {
		t.Run(name, func(t *testing.T) {
			p := mock(t).Publisher("secret", "x", "dest", nil).(platform.ThreadPublisher)
			req, posts := threadRequest("x.thread")
			req.SetWriteFence(func(platform.PublishResult) error { t.Fatal("began the write"); return nil }, nil)
			_, err := p.PublishThread(t.Context(), "", "", req, mutate(req, posts))
			require.ErrorIs(t, err, errUnsupported)
		})
	}
}
