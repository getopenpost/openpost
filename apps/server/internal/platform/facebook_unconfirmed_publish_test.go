package platform_test

import (
	"net/http"
	"net/url"
	"strings"
	"testing"

	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/lifecycle"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/stretchr/testify/require"
)

// pageGraph is a fake Page whose steps all work unless answers names another
// response for one of them.
type pageGraph struct {
	t       *testing.T
	answers map[string]storyAnswer
}

const (
	uploadedVideo  = `{"status":{"uploading_phase":{"status":"complete"}}}`
	publishedVideo = `{"status":{"video_status":"published"}}`
)

func (g *pageGraph) respond(r *http.Request, form url.Values) (int, string) {
	step := r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:]
	if phase := form.Get("upload_phase"); phase != "" {
		step = phase
	}
	if r.URL.Host == "rupload.facebook.com" {
		step = "transfer"
	}
	if r.Method == http.MethodGet {
		step = "status"
	}
	if answer, ok := g.answers[step]; ok {
		return answer.status, answer.body
	}
	body, ok := map[string]string{
		"photos": `{"id":"photo-1"}`, "feed": `{"id":"post-1"}`, "photo_stories": `{"post_id":"story-1"}`,
		"start":    `{"video_id":"video-1","upload_url":"https://rupload.facebook.com/video-1"}`,
		"transfer": `{"success":true}`, "status": uploadedVideo, "finish": `{"success":true,"post_id":"post-1"}`,
	}[step]
	require.True(g.t, ok, "unexpected request %s %s", r.Method, r.URL)
	return http.StatusOK, body
}

func (g *pageGraph) scenario(request platform.PublishRequest) metaWriteScenario {
	return metaWriteScenario{
		provider: "facebook", account: "page-1", request: request,
		answers: func(*testing.T, int) func(*http.Request, url.Values) (int, string) { return g.respond },
	}
}

func facebookReelRequest() platform.PublishRequest {
	return platform.PublishRequest{
		Profile: "short_video", OutputProfile: "facebook.reel", Content: "Launch reel",
		PlatformMediaIDs: []string{"https://media.example/reel.mp4"},
		Media:            []platform.MediaItem{{ID: "media", MimeType: "video/mp4"}},
	}
}

// Unpublished photos, upload sessions and transfers put nothing on the Page,
// so their failures leave the post free to send again.
func TestFacebookFailureBeforePublishingIsNotSent(t *testing.T) {
	story := facebookPhotoRequest(1)
	story.Profile = "story"
	unavailable := storyAnswer{http.StatusServiceUnavailable, unknownErrorBody}
	lost := storyAnswer{transportFailure, ""}
	for _, tc := range []struct {
		name, step string
		answer     storyAnswer
		request    platform.PublishRequest
		finalWrite string
	}{
		{"photo of a set", "photos", unavailable, facebookPhotoRequest(2), "feed"},
		{"photo of a set without an answer", "photos", lost, facebookPhotoRequest(2), "feed"},
		{"photo of a Story", "photos", unavailable, story, "photo_stories"},
		{"reel start", "start", unavailable, facebookReelRequest(), "video_reels:finish"},
		{"reel start without an answer", "start", lost, facebookReelRequest(), "video_reels:finish"},
		{"reel transfer", "transfer", storyAnswer{http.StatusBadRequest, `{}`}, facebookReelRequest(), "video_reels:finish"},
		{"reel transfer rate limit", "transfer", storyAnswer{http.StatusTooManyRequests, `{"error":{"code":4}}`}, facebookReelRequest(), "video_reels:finish"},
		{"reel transfer not accepted", "transfer", storyAnswer{http.StatusOK, `{"success":false}`}, facebookReelRequest(), "video_reels:finish"},
		{"reel processing", "status", storyAnswer{http.StatusOK, `{"status":{"video_status":"error"}}`}, facebookReelRequest(), "video_reels:finish"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			graph := &pageGraph{t: t, answers: map[string]storyAnswer{tc.step: tc.answer}}
			run := runMetaWrite(t, graph.scenario(tc.request), 0)
			require.Error(t, run.err)
			attempt := run.attempt(t)
			require.Equal(t, providerwrite.StatusDefiniteFailure, attempt.Status)
			require.Equal(t, string(platform.PublishSubmissionNotSent), attempt.SubmissionState)
			require.NoError(t, run.manualRetry(t))
			require.Zero(t, run.graph.writes[tc.finalWrite])

			delete(graph.answers, tc.step)
			again := run.executeAgain(t)
			if again != nil {
				requirePendingOutcome(t, again)
			}
			require.Equal(t, 1, run.graph.writes[tc.finalWrite])
		})
	}
}

// A denied status read says nothing about the video it asked about.
func TestFacebookDeniedStatusReadKeepsTheReelUnderReview(t *testing.T) {
	for _, status := range []int{http.StatusBadRequest, http.StatusUnauthorized, http.StatusForbidden, http.StatusNotFound} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			denied := storyAnswer{status, `{"error":{"code":100,"error_subcode":33}}`}
			graph := &pageGraph{t: t, answers: map[string]storyAnswer{"status": denied}}
			run := runMetaWrite(t, graph.scenario(facebookReelRequest()), 0)
			requirePendingOutcome(t, run.err)
			require.Equal(t, "fb1:processing:video-1", run.attempt(t).ProviderReference)
			require.Zero(t, run.graph.writes["video_reels:finish"])

			graph.answers["status"] = storyAnswer{http.StatusOK, uploadedVideo}
			run.makeDue(t)
			requirePendingOutcome(t, run.executeAgain(t))
			require.Equal(t, "fb1:publishing:video-1:post-1", run.attempt(t).ProviderReference)

			graph.answers["status"] = denied
			run.makeDue(t)
			requirePendingOutcome(t, run.executeAgain(t))
			require.Equal(t, "fb1:publishing:video-1:post-1", run.attempt(t).ProviderReference)
			require.ErrorIs(t, run.manualRetry(t), lifecycle.ErrRetryNeedsRecovery)

			graph.answers["status"] = storyAnswer{http.StatusOK, publishedVideo}
			run.makeDue(t)
			require.NoError(t, run.executeAgain(t))
			require.Equal(t, providerwrite.DeliveryLive, run.delivery(t).State)
			require.Equal(t, 1, run.graph.writes["video_reels:start"])
			require.Equal(t, 1, run.graph.writes["video_reels:finish"])
		})
	}
}

// Meta has answered a publish with these limits and published anyway. The
// upload can still tell, so a limited finish is looked up and never repeated.
func TestFacebookLimitedFinishIsLookedUp(t *testing.T) {
	for name, answer := range map[string]storyAnswer{
		"rate limit":                   {http.StatusTooManyRequests, `{"error":{"code":4}}`},
		"blocked action":               {http.StatusTooManyRequests, blockedRateLimitBody},
		"blocked action without a 429": {http.StatusBadRequest, `{"error":{"code":9,"error_subcode":2207051}}`},
	} {
		t.Run(name, func(t *testing.T) {
			graph := &pageGraph{t: t, answers: map[string]storyAnswer{"finish": answer}}
			run := runMetaWrite(t, graph.scenario(facebookReelRequest()), 0)
			requirePendingOutcome(t, run.err)
			require.Equal(t, "fb1:publishing:video-1", run.attempt(t).ProviderReference)
			graph.answers["status"] = storyAnswer{http.StatusOK, publishedVideo}
			run.makeDue(t)
			require.NoError(t, run.executeAgain(t))
			require.Equal(t, "video-1", run.attempt(t).ExternalID)
			require.Equal(t, 1, run.graph.writes["video_reels:finish"])
		})
	}
}

func TestFacebookReportedReelFailureIsNeverRetried(t *testing.T) {
	graph := &pageGraph{t: t, answers: map[string]storyAnswer{}}
	run := runMetaWrite(t, graph.scenario(facebookReelRequest()), 0)
	requirePendingOutcome(t, run.err)
	graph.answers["status"] = storyAnswer{http.StatusOK, `{"status":{"publishing_phase":{"status":"error"}}}`}
	run.makeDue(t)
	require.Error(t, run.executeAgain(t))
	attempt := run.attempt(t)
	require.Equal(t, providerwrite.StatusDefiniteFailure, attempt.Status)
	require.Equal(t, string(platform.PublishRetryNever), attempt.RetrySafety)
}

// A post id beside an error still names a post on the Page.
func TestFacebookPostIDBesideAnErrorIsKept(t *testing.T) {
	graph := &pageGraph{t: t, answers: map[string]storyAnswer{
		"feed": {http.StatusOK, `{"id":"post-1","error":{"code":1,"message":"An unknown error occurred"}}`},
	}}
	run := runMetaWrite(t, graph.scenario(platform.PublishRequest{Content: "Launch update"}), 0)
	require.NoError(t, run.err)
	require.Equal(t, "post-1", run.attempt(t).ExternalID)
}

// Only an answer that proves the first post was refused may send it again
// without its link.
func TestFacebookLinkFallbackNeedsAProvenRefusal(t *testing.T) {
	for name, answer := range map[string]storyAnswer{
		"conflict":                        {http.StatusConflict, `{"error":{"code":1609005}}`},
		"duplicate":                       {http.StatusBadRequest, `{"error":{"code":1609005,"message":"Duplicate status message"}}`},
		"duplicate in an accepted answer": {http.StatusOK, `{"error":{"code":1609005,"message":"Duplicate status message"}}`},
		"post id":                         {http.StatusOK, `{"id":"post-1","error":{"code":1609005}}`},
	} {
		t.Run(name, func(t *testing.T) {
			graph := &pageGraph{t: t, answers: map[string]storyAnswer{"feed": answer}}
			run := runMetaWrite(t, graph.scenario(platform.PublishRequest{Content: "Read https://example.com/launch"}), 0)
			require.Equal(t, 1, run.graph.writes["feed"])
			require.NotEqual(t, providerwrite.StatusDefiniteFailure, run.attempt(t).Status)
		})
	}
}
