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

// Meta can answer threads_publish with a rate limit and still publish the
// post. These tests run the real adapter through the durable write fence
// against a fake Threads server that does exactly that.

// threadsGraph answers threads_publish with one configured answer. Containers
// read as before until that call, and as after from then on.
type threadsGraph struct {
	t          *testing.T
	containers int
	published  bool
	before     storyAnswer
	answer     storyAnswer
	after      storyAnswer
	// live holds the posts each list of the account returns after the call.
	live map[string]string
}

func newThreadsGraph(t *testing.T, answer storyAnswer, after string) *threadsGraph {
	return &threadsGraph{t: t, before: threadsStatus("FINISHED"), answer: answer, after: threadsStatus(after), live: map[string]string{}}
}

func threadsStatus(status string) storyAnswer {
	return storyAnswer{http.StatusOK, fmt.Sprintf(`{"status":%q}`, status)}
}

var threadsLimited = storyAnswer{http.StatusTooManyRequests, blockedRateLimitBody}

func (g *threadsGraph) respond(r *http.Request, form url.Values) (int, string) {
	name := strings.TrimPrefix(r.URL.Path, "/v1.0/")
	switch {
	case r.Method == http.MethodGet && strings.HasPrefix(name, "user-1/"):
		return http.StatusOK, `{"data":[` + g.live[strings.TrimPrefix(name, "user-1/")] + `]}`
	case r.Method == http.MethodGet && strings.Contains(name, "container-"):
		if g.published {
			return g.after.status, g.after.body
		}
		return g.before.status, g.before.body
	case name == "user-1/threads":
		g.containers++
		return http.StatusOK, fmt.Sprintf(`{"id":"container-%d"}`, g.containers)
	case name == "user-1/threads_publish":
		require.Equal(g.t, fmt.Sprintf("container-%d", g.containers), form.Get("creation_id"))
		g.published = true
		return g.answer.status, g.answer.body
	}
	g.t.Fatalf("unexpected request %s %s", r.Method, r.URL.Path)
	return 0, ""
}

type threadsShape struct {
	name, mediaType, list string
	containers            int
	request               platform.PublishRequest
}

func threadsShapes() []threadsShape {
	media := func(mimeTypes ...string) platform.PublishRequest {
		request := platform.PublishRequest{Content: "Launch update"}
		for index, mimeType := range mimeTypes {
			request.PlatformMediaIDs = append(request.PlatformMediaIDs, fmt.Sprintf("https://media.example/%d", index))
			request.Media = append(request.Media, platform.MediaItem{MimeType: mimeType})
		}
		return request
	}
	text := func(replyTo string, settings map[string]any) platform.PublishRequest {
		return platform.PublishRequest{Content: "Launch update", ReplyToID: replyTo, Settings: settings}
	}
	return []threadsShape{
		{"text", "TEXT_POST", "threads", 1, text("", nil)},
		{"link", "TEXT_POST", "threads", 1, text("", map[string]any{"url": "https://openpo.st"})},
		{"poll", "TEXT_POST", "threads", 1, text("", map[string]any{"poll_options": "Yes\nNo"})},
		{"ghost post", "TEXT_POST", "ghost_posts", 1, text("", map[string]any{"ghost_post": true})},
		{"later part of a chain", "TEXT_POST", "replies", 1, text("previous-part", nil)},
		{"image", "IMAGE", "threads", 1, media("image/jpeg")},
		{"video", "VIDEO", "threads", 1, media("video/mp4")},
		{"carousel", "CAROUSEL_ALBUM", "threads", 3, media("image/jpeg", "video/mp4")},
	}
}

func (shape threadsShape) scenario(graph *threadsGraph) metaWriteScenario {
	return metaWriteScenario{
		name: shape.name, provider: "threads", account: "user-1", request: shape.request, finalWrite: "threads_publish",
		answers: func(*testing.T, int) func(*http.Request, url.Values) (int, string) { return graph.respond },
	}
}

func threadsPost(id, mediaType, text, parent string, at time.Time) string {
	return fmt.Sprintf(`{"id":%q,"media_type":%q,"text":%q,"replied_to":{"id":%q},"timestamp":%q}`,
		id, mediaType, text, parent, at.UTC().Format("2006-01-02T15:04:05-0700"))
}

func (shape threadsShape) livePost(id, text string) string {
	return threadsPost(id, shape.mediaType, text, shape.request.ReplyToID, time.Now())
}

// requireThreadsWaits proves the outcome is unknown and nothing offers a
// second write.
func requireThreadsWaits(t *testing.T, run *metaWriteRun, outcome error) {
	t.Helper()
	requirePendingOutcome(t, outcome)
	attempt := run.attempt(t)
	require.Equal(t, providerwrite.StatusSending, attempt.Status)
	require.Equal(t, string(platform.PublishRetryReconcileOnly), attempt.RetrySafety)
	require.Equal(t, providerwrite.DeliveryProcessing, run.delivery(t).State)
	require.ErrorIs(t, run.manualRetry(t), lifecycle.ErrRetryNeedsRecovery)
}

func TestThreadsRateLimitedPublishThatWentLiveIsFoundInsteadOfSentAgain(t *testing.T) {
	for _, shape := range threadsShapes() {
		for _, status := range []int{http.StatusTooManyRequests, http.StatusBadRequest} {
			for name, after := range map[string]storyAnswer{
				"finished":          threadsStatus("FINISHED"),
				"published":         threadsStatus("PUBLISHED"),
				"status unreadable": {http.StatusUnauthorized, `{"error":{"code":190}}`},
			} {
				t.Run(fmt.Sprintf("%s %d %s", shape.name, status, name), func(t *testing.T) {
					graph := newThreadsGraph(t, storyAnswer{status, blockedRateLimitBody}, "")
					graph.after = after
					run := runMetaWrite(t, shape.scenario(graph), status)
					requireThreadsWaits(t, run, run.err)
					require.Greater(t, time.Until(run.attempt(t).ReconcileAfter), 14*time.Minute, "the first look waits out the rate limit")
					require.Regexp(t, `^th1:publishing:container-\d:\d+$`, run.attempt(t).ProviderReference)

					if name != "published" {
						graph.live[shape.list] = shape.livePost("other", "Something else")
						run.makeDue(t)
						requireThreadsWaits(t, run, run.executeAgain(t))
					}
					graph.live[shape.list] = shape.livePost("other", "Something else") + "," + shape.livePost("live-1", "Launch update")
					run.makeDue(t)
					require.NoError(t, run.executeAgain(t))
					require.Equal(t, "live-1", run.attempt(t).ExternalID)
					require.Equal(t, providerwrite.DeliveryLive, run.delivery(t).State)
					require.Equal(t, 1, run.sends)
					require.Equal(t, shape.containers, graph.containers)
					require.Equal(t, 1, run.graph.writes["threads_publish"])
				})
			}
		}
	}
}

func TestThreadsUnconfirmedPublishAcceptsOnlyOneCertainMatch(t *testing.T) {
	now := time.Now()
	match := threadsPost("live-1", "TEXT_POST", "Launch update", "previous-part", now)
	for name, live := range map[string]string{
		"nothing":        "",
		"two matches":    match + "," + threadsPost("live-2", "TEXT_POST", "Launch update", "previous-part", now),
		"another type":   threadsPost("live-1", "IMAGE", "Launch update", "previous-part", now),
		"another parent": threadsPost("live-1", "TEXT_POST", "Launch update", "other-part", now),
		"an older post":  threadsPost("live-1", "TEXT_POST", "Launch update", "previous-part", now.Add(-time.Hour)),
		"unreadable time": match + `,{"id":"live-2","media_type":"TEXT_POST","text":"Launch update",` +
			`"replied_to":{"id":"previous-part"},"timestamp":"soon"}`,
		"invalid id": threadsPost("0", "TEXT_POST", "Launch update", "previous-part", now),
	} {
		t.Run(name, func(t *testing.T) {
			graph := newThreadsGraph(t, threadsLimited, "FINISHED")
			shape := threadsShape{request: platform.PublishRequest{Content: "Launch update", ReplyToID: "previous-part"}}
			run := runMetaWrite(t, shape.scenario(graph), http.StatusTooManyRequests)
			requireThreadsWaits(t, run, run.err)
			graph.live["replies"] = live
			for range 2 {
				run.makeDue(t)
				requireThreadsWaits(t, run, run.executeAgain(t))
			}
			require.Equal(t, 1, graph.containers)
			require.Equal(t, 1, run.graph.writes["threads_publish"])
		})
	}
}

func TestThreadsDeniedStatusLookupIsNotARefusedPost(t *testing.T) {
	denied := storyAnswer{http.StatusUnauthorized, `{"error":{"code":190}}`}
	for _, shape := range threadsShapes() {
		t.Run(shape.name, func(t *testing.T) {
			graph := newThreadsGraph(t, storyAnswer{http.StatusOK, `{"id":"live-1"}`}, "PUBLISHED")
			graph.before = denied
			run := runMetaWrite(t, shape.scenario(graph), http.StatusOK)
			requireThreadsWaits(t, run, run.err)
			run.makeDue(t)
			requireThreadsWaits(t, run, run.executeAgain(t))
			require.Zero(t, run.graph.writes["threads_publish"])

			// The account was reconnected. The saved container is still usable.
			graph.before = threadsStatus("FINISHED")
			run.makeDue(t)
			require.NoError(t, run.executeAgain(t))
			require.Equal(t, "live-1", run.attempt(t).ExternalID)
			require.Equal(t, shape.containers, graph.containers)
			require.Equal(t, 1, run.graph.writes["threads_publish"])
		})
	}
}

// Threads reports that the container expired unpublished, which proves that the
// unconfirmed call did nothing. A post that is there anyway still wins.
func TestThreadsUnconfirmedPublishEndsWhenThreadsReportsTheContainerExpired(t *testing.T) {
	for _, live := range []bool{false, true} {
		t.Run(fmt.Sprintf("live %t", live), func(t *testing.T) {
			graph := newThreadsGraph(t, threadsLimited, "EXPIRED")
			shape := threadsShapes()[0]
			run := runMetaWrite(t, shape.scenario(graph), http.StatusTooManyRequests)
			requireThreadsWaits(t, run, run.err)
			if live {
				graph.live["threads"] = shape.livePost("live-1", "Launch update")
			}
			run.makeDue(t)
			err := run.executeAgain(t)
			if live {
				require.NoError(t, err)
				require.Equal(t, "live-1", run.attempt(t).ExternalID)
				return
			}
			require.Error(t, err)
			require.Equal(t, providerwrite.DeliveryRejected, run.delivery(t).State)
			require.Equal(t, string(platform.PublishRetryNever), run.attempt(t).RetrySafety)
			require.Error(t, run.executeAgain(t))
			require.Equal(t, 1, run.graph.writes["threads_publish"])
		})
	}
}

// Checkpoints written by v9.51.0, copied from its format: no write time, and
// media posts only.
func TestThreadsResumesCheckpointsOfTheReleasedVersion(t *testing.T) {
	image, carousel := threadsShapes()[5], threadsShapes()[7]
	for _, tc := range []struct {
		name, reference, status string
		shape                   threadsShape
		created, publishes      int
		accepted                bool
	}{
		{"first carousel item", "th1:children:container-8", "FINISHED", carousel, 2, 1, true},
		{"all carousel items", "th1:children:container-7,container-8", "FINISHED", carousel, 1, 1, true},
		{"carousel item in progress", "th1:children:container-7,container-8", "IN_PROGRESS", carousel, 0, 0, false},
		{"final container", "th1:container:container-9", "FINISHED", image, 0, 1, true},
		{"final container in progress", "th1:container:container-9", "IN_PROGRESS", image, 0, 0, false},
		{"publish intent still finished", "th1:publishing:container-9", "FINISHED", image, 0, 0, false},
		{"publish intent published", "th1:publishing:container-9", "PUBLISHED", image, 0, 0, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			graph := newThreadsGraph(t, storyAnswer{http.StatusOK, `{"id":"live-1"}`}, "PUBLISHED")
			graph.before = threadsStatus("IN_PROGRESS")
			run := runMetaWrite(t, tc.shape.scenario(graph), http.StatusOK)
			requireThreadsWaits(t, run, run.err)
			_, err := run.db.NewRaw("UPDATE provider_write_attempts SET provider_reference = ?", tc.reference).Exec(t.Context())
			require.NoError(t, err)

			graph.containers, graph.before = 9-tc.created, threadsStatus(tc.status)
			// A post without a write time to compare is never claimed.
			if !tc.accepted {
				graph.live["threads"] = tc.shape.livePost("live-1", "Launch update")
			}
			created := run.graph.writes["threads"]
			run.makeDue(t)
			err = run.executeAgain(t)
			if tc.accepted {
				require.NoError(t, err)
				require.Equal(t, providerwrite.DeliveryLive, run.delivery(t).State)
			} else {
				requireThreadsWaits(t, run, err)
			}
			require.Equal(t, tc.created, run.graph.writes["threads"]-created)
			require.Equal(t, tc.publishes, run.graph.writes["threads_publish"])
		})
	}
}

func TestThreadsUnusableCheckpointNeedsAPersonInsteadOfARetry(t *testing.T) {
	text, carousel := threadsShapes()[0], threadsShapes()[7]
	for _, tc := range []struct {
		name, reference, status string
		shape                   threadsShape
	}{
		{"unknown version", "th9:container:container-1", "FINISHED", text},
		{"unknown stage", "th1:later:container-1", "FINISHED", text},
		{"invalid container", "th1:container:0", "FINISHED", text},
		{"invalid write time", "th1:publishing:container-1:soon", "FINISHED", text},
		{"carousel items of a text post", "th1:children:container-1", "FINISHED", text},
		{"too many carousel items", "th1:children:container-1,container-2,container-3", "FINISHED", carousel},
		{"carousel item already published", "th1:children:container-1,container-2", "PUBLISHED", carousel},
	} {
		t.Run(tc.name, func(t *testing.T) {
			graph := newThreadsGraph(t, threadsLimited, "FINISHED")
			run := runMetaWrite(t, tc.shape.scenario(graph), http.StatusTooManyRequests)
			requireThreadsWaits(t, run, run.err)
			_, err := run.db.NewRaw("UPDATE provider_write_attempts SET provider_reference = ?", tc.reference).Exec(t.Context())
			require.NoError(t, err)
			graph.after = threadsStatus(tc.status)

			run.makeDue(t)
			require.True(t, providerwrite.IsAmbiguous(run.executeAgain(t)))
			require.Equal(t, providerwrite.DeliveryManualResolution, run.delivery(t).State)
			require.True(t, providerwrite.IsAmbiguous(run.executeAgain(t)))
			require.Equal(t, 1, run.resumes)
			require.Equal(t, tc.shape.containers, graph.containers)
			require.Equal(t, 1, run.graph.writes["threads_publish"])
		})
	}
}

// A comment reply has no place to save a container, so its unclear answer stays
// unknown instead of becoming a refusal.
func TestThreadsCommentReplyRateLimitDoesNotProveARefusal(t *testing.T) {
	graph := newThreadsGraph(t, threadsLimited, "FINISHED")
	platform.ReplaceHTTPClientForTest(t, &http.Client{Transport: &fakeGraph{t: t, writes: map[string]int{}, respond: graph.respond}})
	_, err := platform.NewThreadsAdapter("", "", "").ReplyToComment(t.Context(), "token", "user-1", "comment-1", "Thanks")
	require.Error(t, err)
	require.False(t, platform.ErrorProvesRefusal(err))
}

// Nothing is public before threads_publish, so an answer that stops earlier was
// not sent, whatever the error looks like.
func TestThreadsCommentReplyThatStopsBeforePublishingWasNotSent(t *testing.T) {
	for name, tc := range map[string]struct {
		containerLost bool
		status        string
	}{
		"container answer lost": {containerLost: true},
		"container failed":      {status: "ERROR"},
	} {
		t.Run(name, func(t *testing.T) {
			graph := newThreadsGraph(t, threadsLimited, "FINISHED")
			graph.before = threadsStatus(tc.status)
			fake := &fakeGraph{t: t, writes: map[string]int{}, respond: func(r *http.Request, form url.Values) (int, string) {
				if tc.containerLost {
					return transportFailure, ""
				}
				return graph.respond(r, form)
			}}
			platform.ReplaceHTTPClientForTest(t, &http.Client{Transport: fake})
			_, err := platform.NewThreadsAdapter("", "", "").ReplyToComment(t.Context(), "token", "user-1", "comment-1", "Thanks")
			require.Error(t, err)
			require.True(t, platform.ErrorProvesRefusal(err))
			require.Equal(t, map[string]int{"threads": 1}, fake.writes)
		})
	}
}
