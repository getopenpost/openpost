package platform_test

import (
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/lifecycle"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/stretchr/testify/require"
)

// Meta can answer media_publish with a rate limit and still publish the post.
// These tests run the real adapter through the durable write fence against a
// fake Graph server that does exactly that.

const (
	blockedRateLimitBody = `{"error":{"code":4,"error_subcode":2207051,"message":"Application request limit reached"}}`
	imageFormatBody      = `{"error":{"code":9004,"error_subcode":2207005,"message":"The image format is not supported"}}`
)

// publishGraph answers media_publish with one configured answer. Containers
// read as FINISHED until that call, and as statusAfter from then on.
type publishGraph struct {
	t            *testing.T
	containers   int
	published    bool
	createAnswer *storyAnswer
	answer       storyAnswer
	statusAfter  storyAnswer
	// live lists the recent media the account reports after the call.
	live string
}

func (g *publishGraph) respond(r *http.Request, _ url.Values) (int, string) {
	switch {
	case r.Method == http.MethodGet && strings.Contains(r.URL.Path, "/container-"):
		if g.published {
			return g.statusAfter.status, g.statusAfter.body
		}
		return http.StatusOK, `{"status_code":"FINISHED"}`
	case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/ig-1/media"):
		return http.StatusOK, `{"data":[` + g.live + `]}`
	case strings.HasSuffix(r.URL.Path, "/ig-1/media"):
		if g.createAnswer != nil {
			return g.createAnswer.status, g.createAnswer.body
		}
		g.containers++
		return http.StatusOK, fmt.Sprintf(`{"id":"container-%d"}`, g.containers)
	case strings.HasSuffix(r.URL.Path, "/ig-1/media_publish"):
		g.published = true
		return g.answer.status, g.answer.body
	}
	g.t.Fatalf("unexpected request %s %s", r.Method, r.URL.Path)
	return 0, ""
}

type publishShape struct {
	name, profile, mediaType string
	items                    int
}

var (
	singleImage = publishShape{"single image", "", "IMAGE", 1}
	carousel    = publishShape{"carousel", "carousel", "CAROUSEL_ALBUM", 3}
	photoStory  = publishShape{"story", "story", "IMAGE", 1}
)

func (shape publishShape) scenario(graph *publishGraph) metaWriteScenario {
	request := platform.PublishRequest{Profile: shape.profile, Content: "Launch update"}
	for index := 0; index < shape.items; index++ {
		request.PlatformMediaIDs = append(request.PlatformMediaIDs, fmt.Sprintf("https://media.example/%d.jpg", index))
		request.Media = append(request.Media, platform.MediaItem{ID: "media", MimeType: "image/jpeg"})
	}
	return metaWriteScenario{
		name: shape.name, provider: "instagram", account: "ig-1", request: request, finalWrite: "media_publish",
		answers: func(*testing.T, int) func(*http.Request, url.Values) (int, string) { return graph.respond },
	}
}

func (shape publishShape) livePost(id, caption string) string {
	return fmt.Sprintf(`{"id":%q,"media_type":%q,"caption":%q,"timestamp":%q}`,
		id, shape.mediaType, caption, time.Now().UTC().Format("2006-01-02T15:04:05-0700"))
}

func containerStatus(status string) storyAnswer {
	return storyAnswer{http.StatusOK, fmt.Sprintf(`{"status_code":%q}`, status)}
}

// requireWaitsToLook proves the outcome is unknown: nothing offers a second
// write, and the first look waits out the rate limit.
func requireWaitsToLook(t *testing.T, run *metaWriteRun) {
	t.Helper()
	requirePendingOutcome(t, run.err)
	attempt := run.attempt(t)
	require.Equal(t, providerwrite.StatusSending, attempt.Status)
	require.Equal(t, string(platform.PublishSubmissionPending), attempt.SubmissionState)
	require.Equal(t, string(platform.PublishRetryReconcileOnly), attempt.RetrySafety)
	require.Regexp(t, `^ig1:[pt]:`, attempt.ProviderReference, "the saved publish intent stays")
	require.Greater(t, time.Until(attempt.ReconcileAfter), 14*time.Minute)
	require.Equal(t, providerwrite.DeliveryProcessing, run.delivery(t).State)
	require.ErrorIs(t, run.manualRetry(t), lifecycle.ErrRetryNeedsRecovery)
	require.Equal(t, 1, run.graph.writes["media_publish"])
}

func TestInstagramRateLimitedPublishThatWentLiveIsAcceptedOnTheLaterLook(t *testing.T) {
	for _, tc := range []struct {
		shape  publishShape
		wantID string
	}{
		{singleImage, "live-1"},
		{carousel, "live-1"},
		// Meta does not list Stories with their caption, so a Story settles on
		// its container alone.
		{photoStory, ""},
	} {
		for _, status := range []int{http.StatusTooManyRequests, http.StatusBadRequest, http.StatusForbidden} {
			t.Run(fmt.Sprintf("%s %d", tc.shape.name, status), func(t *testing.T) {
				graph := &publishGraph{t: t, answer: storyAnswer{status, blockedRateLimitBody}, statusAfter: containerStatus("PUBLISHED")}
				run := runMetaWrite(t, tc.shape.scenario(graph), status)
				requireWaitsToLook(t, run)

				graph.live = tc.shape.livePost("live-1", "Launch update")
				run.makeDue(t)
				require.NoError(t, run.executeAgain(t))
				require.Equal(t, 1, run.graph.writes["media_publish"])
				require.Equal(t, 1, run.sends)
				require.Equal(t, tc.wantID, run.attempt(t).ExternalID)
				require.Equal(t, providerwrite.DeliveryLive, run.delivery(t).State)
			})
		}
	}
}

// Meta can leave the container at FINISHED, or stop answering for it, after
// the post went live. The account's recent posts then settle the outcome.
func TestInstagramUnconfirmedPublishIsFoundAmongRecentPosts(t *testing.T) {
	for _, shape := range []publishShape{singleImage, carousel} {
		for name, after := range map[string]storyAnswer{
			"finished":           containerStatus("FINISHED"),
			"status unreadable":  {http.StatusBadRequest, `{"error":{"code":100,"error_subcode":33}}`},
			"status server fail": {http.StatusBadGateway, `{}`},
			"status empty":       {http.StatusOK, `{}`},
		} {
			t.Run(shape.name+" "+name, func(t *testing.T) {
				graph := &publishGraph{t: t, answer: storyAnswer{http.StatusTooManyRequests, blockedRateLimitBody}, statusAfter: after}
				run := runMetaWrite(t, shape.scenario(graph), http.StatusTooManyRequests)
				requireWaitsToLook(t, run)

				// Another post of the same minute is not ours.
				graph.live = shape.livePost("other", "Something else")
				run.makeDue(t)
				requirePendingOutcome(t, run.executeAgain(t))

				graph.live += "," + shape.livePost("live-1", "Launch update")
				run.makeDue(t)
				require.NoError(t, run.executeAgain(t))
				require.Equal(t, "live-1", run.attempt(t).ExternalID)
				require.Equal(t, providerwrite.DeliveryLive, run.delivery(t).State)
				require.Equal(t, 1, run.graph.writes["media_publish"])
			})
		}
	}
}

func TestInstagramUnconfirmedPublishWithoutAMatchNeverPublishesAgain(t *testing.T) {
	for _, shape := range []publishShape{singleImage, carousel, photoStory} {
		t.Run(shape.name, func(t *testing.T) {
			graph := &publishGraph{t: t, answer: storyAnswer{http.StatusTooManyRequests, blockedRateLimitBody}, statusAfter: containerStatus("FINISHED")}
			run := runMetaWrite(t, shape.scenario(graph), http.StatusTooManyRequests)
			requireWaitsToLook(t, run)
			for range 2 {
				run.makeDue(t)
				requirePendingOutcome(t, run.executeAgain(t))
				require.Regexp(t, `^ig1:[pt]:`, run.attempt(t).ProviderReference)
				require.Equal(t, 1, run.graph.writes["media_publish"])
			}
		})
	}
}

// The container expired without being published, so Meta itself reports that
// the unconfirmed call did nothing.
func TestInstagramUnconfirmedPublishFailsOnceMetaReportsTheContainerExpired(t *testing.T) {
	graph := &publishGraph{t: t, answer: storyAnswer{http.StatusTooManyRequests, blockedRateLimitBody}, statusAfter: containerStatus("EXPIRED")}
	run := runMetaWrite(t, singleImage.scenario(graph), http.StatusTooManyRequests)
	requireWaitsToLook(t, run)
	run.makeDue(t)
	err := run.executeAgain(t)
	require.Error(t, err)
	require.False(t, providerwrite.IsAmbiguous(err))
	require.Equal(t, providerwrite.DeliveryRejected, run.delivery(t).State)
	require.Equal(t, string(platform.PublishRetryNever), run.attempt(t).RetrySafety)
}

func TestInstagramGenuineRefusalFailsImmediatelyWithItsMessage(t *testing.T) {
	for _, shape := range []publishShape{singleImage, carousel, photoStory} {
		for _, stage := range []string{"media", "media_publish"} {
			t.Run(shape.name+" "+stage, func(t *testing.T) {
				refusal := storyAnswer{http.StatusBadRequest, imageFormatBody}
				graph := &publishGraph{t: t, answer: refusal, statusAfter: containerStatus("FINISHED")}
				if stage == "media" {
					graph.createAnswer = &refusal
				}
				run := runMetaWrite(t, shape.scenario(graph), http.StatusBadRequest)

				require.Error(t, run.err)
				_, pending := providerwrite.IsPending(run.err)
				require.False(t, pending, "%v", run.err)
				require.False(t, providerwrite.IsAmbiguous(run.err), "%v", run.err)
				delivery := run.delivery(t)
				require.Equal(t, providerwrite.DeliveryRejected, delivery.State)
				require.Equal(t, "meta:media_rejected:2207005:subcode:2207005", delivery.SafeErrorCode)
				require.Contains(t, platform.MetaFailureMessageForItem("meta:media_rejected:2207005", 0), "image format")
				require.NoError(t, run.manualRetry(t), "nothing was published, so a retry is safe")
				require.Equal(t, 1, run.graph.writes[stage])
			})
		}
	}
}

// A later Story can fail for good while earlier ones are live. Retrying the
// whole sequence would publish those again.
func TestInstagramRefusedLaterStoryNeverOffersToRepeatTheLiveOnes(t *testing.T) {
	graph := &storyGraph{t: t, containerStatus: "FINISHED", publishAnswers: []storyAnswer{
		{http.StatusOK, `{"id":"post-1"}`}, {http.StatusBadRequest, ordinaryRejectionBody},
	}}
	run := runMetaWrite(t, instagramStoryScenario(graph, 2), http.StatusBadRequest)
	require.Error(t, run.err)
	require.Equal(t, providerwrite.DeliveryRejected, run.delivery(t).State)
	require.Equal(t, string(platform.PublishRetryNever), run.attempt(t).RetrySafety)
	require.Error(t, run.manualRetry(t))
	require.Error(t, run.executeAgain(t))
	require.Equal(t, 2, run.graph.writes["media_publish"])
}

func TestInstagramUnreadableCheckpointNeedsAPersonInsteadOfARetry(t *testing.T) {
	graph := &publishGraph{t: t, answer: storyAnswer{http.StatusTooManyRequests, blockedRateLimitBody}, statusAfter: containerStatus("FINISHED")}
	run := runMetaWrite(t, singleImage.scenario(graph), http.StatusTooManyRequests)
	requireWaitsToLook(t, run)
	_, err := run.db.NewRaw("UPDATE provider_write_attempts SET provider_reference = 'ig9:future:format'").Exec(t.Context())
	require.NoError(t, err)

	run.makeDue(t)
	require.True(t, providerwrite.IsAmbiguous(run.executeAgain(t)))
	require.Equal(t, providerwrite.DeliveryManualResolution, run.delivery(t).State)
	require.Equal(t, providerwrite.RecoveryManualResolution, providerwrite.DeliveryRecoveryAction(run.delivery(t)))
	require.True(t, providerwrite.IsAmbiguous(run.executeAgain(t)))
	require.Equal(t, 1, run.graph.writes["media_publish"])
	require.Equal(t, 1, run.resumes)
}

// Creating a container publishes nothing, so even an unclear answer to it is a
// safe failure instead of a post that may already be live.
func TestInstagramFailedPreparationIsNeverReportedAsPossiblyLive(t *testing.T) {
	for name, answer := range map[string]storyAnswer{
		"server error": {http.StatusBadGateway, `{}`},
		"rate limit":   {http.StatusTooManyRequests, rateLimitBody},
		"lost answer":  {transportFailure, ""},
	} {
		t.Run(name, func(t *testing.T) {
			graph := &publishGraph{t: t, createAnswer: &answer}
			run := runMetaWrite(t, singleImage.scenario(graph), answer.status)
			require.Error(t, run.err)
			require.False(t, providerwrite.IsAmbiguous(run.err), "%v", run.err)
			require.Equal(t, string(platform.PublishSubmissionNotSent), run.attempt(t).SubmissionState)
			require.NoError(t, run.manualRetry(t))
			require.Zero(t, run.graph.writes["media_publish"])
		})
	}
}

// The second item has tags Instagram cannot take. Nothing was sent for it, so
// waiting for an answer would never end.
func TestInstagramInvalidItemFailsImmediatelyAfterEarlierItemsWerePrepared(t *testing.T) {
	for _, tc := range []struct {
		profile string
		retry   platform.PublishRetrySafety
	}{
		{"carousel", platform.PublishRetrySafe},
		// The first Story is live by then, so the sequence must not repeat.
		{"story", platform.PublishRetryNever},
	} {
		t.Run(tc.profile, func(t *testing.T) {
			graph := &publishGraph{t: t, answer: storyAnswer{http.StatusOK, `{"id":"post-1"}`}, statusAfter: containerStatus("FINISHED")}
			scenario := publishShape{tc.profile, tc.profile, "", 2}.scenario(graph)
			scenario.request.MediaSettings = []map[string]interface{}{nil, {"user_tags": "not json"}}
			run := runMetaWrite(t, scenario, http.StatusOK)
			require.ErrorContains(t, run.err, "tags must be a JSON array")
			attempt := run.attempt(t)
			require.Equal(t, providerwrite.StatusDefiniteFailure, attempt.Status)
			require.Equal(t, string(platform.PublishSubmissionNotSent), attempt.SubmissionState)
			require.Equal(t, string(tc.retry), attempt.RetrySafety)
			require.Equal(t, 1, graph.containers)
		})
	}
}
