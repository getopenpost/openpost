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

// An Instagram Story saves its publish intent before media_publish. If the
// answer to media_publish is unconfirmed, the stored reference must stay at
// that intent so a later resume sees a FINISHED container and waits, instead
// of publishing the same container again. Only a rejection Meta confirmed with
// a 4xx status returns the Story to its reusable container.

const (
	readinessRejectionBody = `{"error":{"code":9007,"error_subcode":2207027,"message":"Media ID is not available"}}`
	rateLimitBody          = `{"error":{"code":4,"message":"Application request limit reached"}}`
	ordinaryRejectionBody  = `{"error":{"code":100,"message":"Invalid parameter"}}`
)

type storyAnswer struct {
	status int
	body   string
}

// storyGraph is a fake Instagram Graph server for Story containers.
type storyGraph struct {
	t               *testing.T
	containers      int
	containerStatus string
	// publishAnswers are consumed by successive media_publish calls; the last
	// one repeats.
	publishAnswers []storyAnswer
	publishCalls   int
}

func (g *storyGraph) respond(r *http.Request, _ url.Values) (int, string) {
	switch {
	case r.Method == http.MethodGet && strings.Contains(r.URL.Path, "/container-"):
		return http.StatusOK, fmt.Sprintf(`{"status_code":%q}`, g.containerStatus)
	case strings.HasSuffix(r.URL.Path, "/ig-1/media"):
		g.containers++
		return http.StatusOK, fmt.Sprintf(`{"id":"container-%d"}`, g.containers)
	case strings.HasSuffix(r.URL.Path, "/ig-1/media_publish"):
		answer := g.publishAnswers[min(g.publishCalls, len(g.publishAnswers)-1)]
		g.publishCalls++
		return answer.status, answer.body
	}
	g.t.Fatalf("unexpected request %s %s", r.Method, r.URL.Path)
	return 0, ""
}

func instagramStoryScenario(g *storyGraph, stories int) metaWriteScenario {
	request := platform.PublishRequest{Profile: "story"}
	for index := 0; index < stories; index++ {
		request.PlatformMediaIDs = append(request.PlatformMediaIDs, fmt.Sprintf("https://media.example/story-%d.jpg", index))
		request.Media = append(request.Media, platform.MediaItem{ID: "media", MimeType: "image/jpeg"})
	}
	return metaWriteScenario{
		name: "instagram story", provider: "instagram", account: "ig-1", pending: true, request: request,
		finalWrite: "media_publish",
		answers: func(*testing.T, int) func(*http.Request, url.Values) (int, string) {
			return g.respond
		},
	}
}

type storyShape struct {
	name    string
	stories int
	// failing is the zero-based story whose media_publish gets the answer
	// under test; earlier stories publish normally.
	failing int
}

var storyShapes = []storyShape{
	{"first story", 1, 0},
	{"later story in a sequence", 2, 1},
}

// storyAnswers lists the answers for a shape: earlier stories succeed, then
// the answers under test follow.
func (shape storyShape) storyAnswers(tested ...storyAnswer) []storyAnswer {
	answers := make([]storyAnswer, 0, shape.failing+len(tested))
	for index := 0; index < shape.failing; index++ {
		answers = append(answers, storyAnswer{http.StatusOK, fmt.Sprintf(`{"id":"post-%d"}`, index+1)})
	}
	return append(answers, tested...)
}

func (shape storyShape) acceptedAnswer() storyAnswer {
	return storyAnswer{http.StatusOK, fmt.Sprintf(`{"id":"post-%d"}`, shape.failing+1)}
}

func requirePendingOutcome(t *testing.T, err error) {
	t.Helper()
	_, pending := providerwrite.IsPending(err)
	require.True(t, pending, "the outcome waits for confirmation: %v", err)
}

func TestInstagramStoryUnknownErrorWaitsInsteadOfPublishingAgain(t *testing.T) {
	for _, shape := range storyShapes {
		for _, status := range []int{http.StatusInternalServerError, http.StatusRequestTimeout} {
			t.Run(fmt.Sprintf("%s %d", shape.name, status), func(t *testing.T) {
				graph := &storyGraph{t: t, containerStatus: "FINISHED", publishAnswers: shape.storyAnswers(storyAnswer{status, unknownErrorBody})}
				run := runMetaWrite(t, instagramStoryScenario(graph, shape.stories), status)

				published := shape.failing + 1
				requirePendingOutcome(t, run.err)
				require.Equal(t, published, run.graph.writes["media_publish"])
				reference := run.attempt(t).ProviderReference
				require.True(t, strings.HasPrefix(reference, fmt.Sprintf("ig1:t:%d:", shape.failing)),
					"the stored reference must stay at the saved publish intent, got %q", reference)
				requireStoryNeverPublishedAgain(t, run, published)
			})
		}
	}
}

// requireStoryNeverPublishedAgain resumes twice with a FINISHED container and
// proves each due pass ran: one more resume call and one more status read.
func requireStoryNeverPublishedAgain(t *testing.T, run *metaWriteRun, published int) {
	t.Helper()
	for pass := 1; pass <= 2; pass++ {
		readsBefore := run.graph.reads
		run.makeDue(t)
		requirePendingOutcome(t, run.executeAgain(t))
		require.Equal(t, pass, run.resumes, "the due pass must reach the adapter's resume function")
		require.Equal(t, readsBefore+1, run.graph.reads, "the due pass must check the container status once")
		require.Equal(t, published, run.graph.writes["media_publish"], "a resume must not publish the container again")
	}
	require.Equal(t, 1, run.sends)
	require.ErrorIs(t, run.manualRetry(t), lifecycle.ErrRetryNeedsRecovery)
}

func TestInstagramStoryUnknownErrorThenPublishedContainerIsAcceptedWithoutAnotherWrite(t *testing.T) {
	for _, shape := range storyShapes {
		t.Run(shape.name, func(t *testing.T) {
			graph := &storyGraph{t: t, containerStatus: "FINISHED", publishAnswers: shape.storyAnswers(storyAnswer{http.StatusInternalServerError, unknownErrorBody})}
			run := runMetaWrite(t, instagramStoryScenario(graph, shape.stories), http.StatusInternalServerError)
			published := shape.failing + 1
			require.Equal(t, published, run.graph.writes["media_publish"])

			graph.containerStatus = "PUBLISHED"
			run.makeDue(t)
			require.NoError(t, run.executeAgain(t), "Meta reports the container as published")
			require.Equal(t, 1, run.resumes)
			require.Equal(t, published, run.graph.writes["media_publish"], "confirming a published container needs no write")
			require.Equal(t, providerwrite.DeliveryLive, run.delivery(t).State)
		})
	}
}

func TestInstagramStoryTransportErrorWaitsInsteadOfPublishingAgain(t *testing.T) {
	graph := &storyGraph{t: t, containerStatus: "FINISHED", publishAnswers: []storyAnswer{{transportFailure, ""}}}
	run := runMetaWrite(t, instagramStoryScenario(graph, 1), http.StatusInternalServerError)

	requirePendingOutcome(t, run.err)
	require.Equal(t, 1, run.graph.writes["media_publish"])
	require.True(t, strings.HasPrefix(run.attempt(t).ProviderReference, "ig1:t:0:"))
	requireStoryNeverPublishedAgain(t, run, 1)
}

func TestInstagramStoryOrdinaryClientErrorStaysADefiniteRejection(t *testing.T) {
	graph := &storyGraph{t: t, containerStatus: "FINISHED", publishAnswers: []storyAnswer{{http.StatusBadRequest, ordinaryRejectionBody}}}
	run := runMetaWrite(t, instagramStoryScenario(graph, 1), http.StatusBadRequest)

	require.Error(t, run.err)
	_, pending := providerwrite.IsPending(run.err)
	require.False(t, pending)
	require.False(t, providerwrite.IsAmbiguous(run.err))
	require.Equal(t, 1, run.graph.writes["media_publish"])
	delivery := run.delivery(t)
	require.Equal(t, providerwrite.DeliveryRejected, delivery.State)
	require.Equal(t, "meta:100", delivery.SafeErrorCode)
}

// A rejection Meta confirmed (a 4xx status) proves the publish did not happen,
// so the Story returns to its reusable container and publishes once the delay
// has passed. The decision uses the status Meta sent: a 5xx or 408 with a
// rate-limit code normalizes to the same 429 but proves nothing.
func TestInstagramStoryConfirmedRateLimitRejectionPublishesAfterTheDelay(t *testing.T) {
	for _, shape := range storyShapes {
		for _, rejection := range []struct {
			name       string
			answer     storyAnswer
			retryAfter string
			minDelay   time.Duration
		}{
			{"bad request with rate-limit code", storyAnswer{http.StatusBadRequest, rateLimitBody}, "", 14 * time.Minute},
			{"forbidden with rate-limit code", storyAnswer{http.StatusForbidden, rateLimitBody}, "", 14 * time.Minute},
			{"too many requests", storyAnswer{http.StatusTooManyRequests, rateLimitBody}, "", 14 * time.Minute},
			{"too many requests with Retry-After", storyAnswer{http.StatusTooManyRequests, rateLimitBody}, "2400", 39 * time.Minute},
		} {
			t.Run(shape.name+" "+rejection.name, func(t *testing.T) {
				graph := &storyGraph{t: t, containerStatus: "FINISHED", publishAnswers: shape.storyAnswers(rejection.answer, shape.acceptedAnswer())}
				scenario := instagramStoryScenario(graph, shape.stories)
				run := runMetaWrite(t, withResponseHeader(scenario, rejection.retryAfter), rejection.answer.status)

				published := shape.failing + 1
				requirePendingOutcome(t, run.err)
				require.Equal(t, published, run.graph.writes["media_publish"])
				attempt := run.attempt(t)
				require.True(t, strings.HasPrefix(attempt.ProviderReference, fmt.Sprintf("ig1:s:%d:", shape.failing)),
					"a confirmed rate-limit rejection returns to the reusable container, got %q", attempt.ProviderReference)
				require.Greater(t, time.Until(attempt.ReconcileAfter), rejection.minDelay, "the rate-limit delay applies")

				// Nothing is sent while the delay runs.
				requirePendingOutcome(t, run.executeAgain(t))
				require.Zero(t, run.resumes)
				require.Equal(t, published, run.graph.writes["media_publish"])

				run.makeDue(t)
				require.NoError(t, run.executeAgain(t))
				require.Equal(t, 1, run.resumes)
				require.Equal(t, published+1, run.graph.writes["media_publish"], "exactly one more publish once the delay has passed")
				require.Equal(t, providerwrite.DeliveryLive, run.delivery(t).State)
			})
		}
	}
}

func TestInstagramStoryRateLimitCodeFromAServerErrorIsNotAConfirmedRejection(t *testing.T) {
	for _, shape := range storyShapes {
		for _, status := range []int{http.StatusInternalServerError, http.StatusRequestTimeout} {
			t.Run(fmt.Sprintf("%s %d", shape.name, status), func(t *testing.T) {
				graph := &storyGraph{t: t, containerStatus: "FINISHED", publishAnswers: shape.storyAnswers(storyAnswer{status, rateLimitBody}, shape.acceptedAnswer())}
				run := runMetaWrite(t, instagramStoryScenario(graph, shape.stories), status)

				published := shape.failing + 1
				requirePendingOutcome(t, run.err)
				require.True(t, strings.HasPrefix(run.attempt(t).ProviderReference, fmt.Sprintf("ig1:t:%d:", shape.failing)),
					"the write may be live, so the reference stays at the publish intent, got %q", run.attempt(t).ProviderReference)
				requireStoryNeverPublishedAgain(t, run, published)
			})
		}
	}
}

func TestInstagramStoryRateLimitRejectionDuringResumeStaysRecoverable(t *testing.T) {
	// The first publish is rejected as not ready, so the resume publishes the
	// container again. That publish is rejected for rate limiting and must
	// leave the Story recoverable instead of waiting on the publish intent.
	graph := &storyGraph{t: t, containerStatus: "FINISHED", publishAnswers: []storyAnswer{
		{http.StatusBadRequest, readinessRejectionBody},
		{http.StatusBadRequest, rateLimitBody},
		{http.StatusOK, `{"id":"post-1"}`},
	}}
	run := runMetaWrite(t, instagramStoryScenario(graph, 1), http.StatusBadRequest)
	requirePendingOutcome(t, run.err)
	require.True(t, strings.HasPrefix(run.attempt(t).ProviderReference, "ig1:s:0:"))

	run.makeDue(t)
	requirePendingOutcome(t, run.executeAgain(t))
	require.Equal(t, 1, run.resumes)
	require.Equal(t, 2, run.graph.writes["media_publish"])
	attempt := run.attempt(t)
	require.True(t, strings.HasPrefix(attempt.ProviderReference, "ig1:s:0:"), "got %q", attempt.ProviderReference)
	require.Greater(t, time.Until(attempt.ReconcileAfter), 14*time.Minute)

	run.makeDue(t)
	require.NoError(t, run.executeAgain(t))
	require.Equal(t, 2, run.resumes)
	require.Equal(t, 3, run.graph.writes["media_publish"])
	require.Equal(t, providerwrite.DeliveryLive, run.delivery(t).State)
}

func TestInstagramStoryReadinessRejectionMayPublishAgainOnResume(t *testing.T) {
	graph := &storyGraph{t: t, containerStatus: "FINISHED", publishAnswers: []storyAnswer{
		{http.StatusBadRequest, readinessRejectionBody},
		{http.StatusOK, `{"id":"post-1"}`},
	}}
	run := runMetaWrite(t, instagramStoryScenario(graph, 1), http.StatusBadRequest)

	requirePendingOutcome(t, run.err)
	reference := run.attempt(t).ProviderReference
	require.True(t, strings.HasPrefix(reference, "ig1:s:0:"), "a confirmed readiness rejection returns to the reusable container, got %q", reference)
	require.Equal(t, 1, run.graph.writes["media_publish"])

	run.makeDue(t)
	require.NoError(t, run.executeAgain(t))
	require.Equal(t, 1, run.resumes)
	require.Equal(t, 2, run.graph.writes["media_publish"], "the rejected publish is allowed once the media is ready")
	require.Equal(t, providerwrite.DeliveryLive, run.delivery(t).State)
}

// The readiness code is only a confirmed rejection when Meta sent a client
// error. After a 5xx or 408 the publish may be live, so it is never repeated.
func TestInstagramStoryReadinessCodeFromAServerErrorIsNotAConfirmedRejection(t *testing.T) {
	for _, status := range []int{http.StatusInternalServerError, http.StatusRequestTimeout} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			graph := &storyGraph{t: t, containerStatus: "FINISHED", publishAnswers: []storyAnswer{
				{status, readinessRejectionBody},
				{http.StatusOK, `{"id":"post-1"}`},
			}}
			run := runMetaWrite(t, instagramStoryScenario(graph, 1), status)

			requirePendingOutcome(t, run.err)
			require.True(t, strings.HasPrefix(run.attempt(t).ProviderReference, "ig1:t:0:"), "got %q", run.attempt(t).ProviderReference)
			requireStoryNeverPublishedAgain(t, run, 1)
		})
	}
}

// A feed post saves the publish intent as well; a readiness code from a server
// error must not move it back to the reusable container.
func TestInstagramFeedReadinessCodeFromAServerErrorKeepsThePublishIntent(t *testing.T) {
	graph := &storyGraph{t: t, containerStatus: "FINISHED", publishAnswers: []storyAnswer{{http.StatusInternalServerError, readinessRejectionBody}}}
	scenario := instagramStoryScenario(graph, 1)
	scenario.request.Profile = ""
	run := runMetaWrite(t, scenario, http.StatusInternalServerError)

	requirePendingOutcome(t, run.err)
	require.True(t, strings.HasPrefix(run.attempt(t).ProviderReference, "ig1:p:"), "got %q", run.attempt(t).ProviderReference)
	for pass := 1; pass <= 2; pass++ {
		run.makeDue(t)
		requirePendingOutcome(t, run.executeAgain(t))
		require.Equal(t, pass, run.resumes)
		require.Equal(t, 1, run.graph.writes["media_publish"])
	}
}

// withResponseHeader adds a Retry-After header to every fake response.
func withResponseHeader(scenario metaWriteScenario, retryAfter string) metaWriteScenario {
	if retryAfter != "" {
		scenario.responseHeader = http.Header{"Retry-After": []string{retryAfter}}
	}
	return scenario
}
