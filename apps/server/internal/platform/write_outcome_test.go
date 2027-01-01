package platform_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

// These tests run the real adapters through the durable write fence against a
// fake provider, and check what OpenPost records about the write.

// fakeCall is one request the fake provider received.
type fakeCall struct {
	method, host, path, query string
	header                    http.Header
	body                      string
}

type fakeProvider struct {
	calls []fakeCall
	// respond answers a request. A negative status drops the connection.
	respond func(call fakeCall) (int, string)
	// answerHeader adds headers to the answer that respond just gave.
	answerHeader http.Header
}

func (p *fakeProvider) RoundTrip(r *http.Request) (*http.Response, error) {
	call := fakeCall{method: r.Method, host: r.URL.Host, path: r.URL.Path, query: r.URL.RawQuery, header: r.Header}
	if r.Body != nil {
		raw, err := io.ReadAll(r.Body)
		if err != nil {
			return nil, err
		}
		call.body = string(raw)
	}
	p.calls = append(p.calls, call)
	status, body := p.respond(call)
	if status < 0 {
		return nil, errors.New("connection reset by peer")
	}
	header := http.Header{"Content-Type": []string{"application/json"}}
	for name, values := range p.answerHeader {
		header[name] = values
	}
	return &http.Response{
		StatusCode: status, Header: header,
		Body: io.NopCloser(strings.NewReader(body)), Request: r,
	}, nil
}

func (p *fakeProvider) sent(method, path string) []fakeCall {
	var matches []fakeCall
	for _, call := range p.calls {
		if call.method == method && call.path == path {
			matches = append(matches, call)
		}
	}
	return matches
}

type writeRun struct {
	t       *testing.T
	db      *bun.DB
	fake    *fakeProvider
	adapter platform.Publisher
	input   providerwrite.Input
	token   string
	account string
	request platform.PublishRequest
}

func newWriteRun(t *testing.T, provider string, adapter platform.Publisher, token, account string, request platform.PublishRequest, respond func(fakeCall) (int, string)) *writeRun {
	t.Helper()
	run := &writeRun{t: t, db: testdb.New(t), fake: &fakeProvider{respond: respond}, adapter: adapter, token: token, account: account, request: request}
	platform.ReplaceHTTPClientForTest(t, &http.Client{Transport: run.fake})
	fingerprint, err := providerwrite.Fingerprint("test", map[string]string{"content": "never persisted"})
	require.NoError(t, err)
	run.input = providerwrite.Input{
		OperationID: "operation-1", AuthorizationID: "authorization-1", WorkspaceID: "workspace-1", PublicationID: "publication-1",
		RenditionID: "rendition-1", SocialAccountID: "account-1", TargetKey: provider + ":account-1",
		Provider: provider, Operation: "publish", PayloadFingerprint: fingerprint,
	}
	seedMetaWriteParents(t, run.db, run.input)
	return run
}

// execute runs the operation the way a job does, again on every call.
func (run *writeRun) execute() (platform.PublishResult, error) {
	run.t.Helper()
	bound := func(control *providerwrite.Control) *platform.PublishRequest {
		request := run.request
		control.BindPublishRequest(&request)
		return &request
	}
	var resume providerwrite.ResumeFunc
	if resumer, ok := run.adapter.(platform.PublishResumer); ok {
		resume = func(ctx context.Context, control *providerwrite.Control, reference string) (platform.PublishResult, error) {
			return resumer.ResumePublish(ctx, run.token, run.account, bound(control), reference)
		}
	}
	return providerwrite.New(run.db).Execute(run.t.Context(), run.input, func(ctx context.Context, control *providerwrite.Control) (platform.PublishResult, error) {
		return run.adapter.Publish(ctx, run.token, run.account, bound(control))
	}, nil, resume)
}

func (run *writeRun) attempt() models.ProviderWriteAttempt {
	run.t.Helper()
	var attempt models.ProviderWriteAttempt
	require.NoError(run.t, run.db.NewSelect().Model(&attempt).
		Where("operation_id = ?", run.input.OperationID).Order("attempt_number DESC").Limit(1).Scan(run.t.Context()))
	return attempt
}

func (run *writeRun) requireAttempt(status string, submission platform.PublishSubmissionState, retry platform.PublishRetrySafety) models.ProviderWriteAttempt {
	run.t.Helper()
	attempt := run.attempt()
	require.Equal(run.t, status, attempt.Status)
	require.Equal(run.t, string(submission), attempt.SubmissionState)
	require.Equal(run.t, string(retry), attempt.RetrySafety)
	return attempt
}

func (run *writeRun) makeDue() {
	run.t.Helper()
	_, err := run.db.NewUpdate().Model((*models.ProviderWriteAttempt)(nil)).
		Set("reconcile_after = ?", time.Now().UTC().Add(-time.Minute)).
		Where("operation_id = ?", run.input.OperationID).Exec(run.t.Context())
	require.NoError(run.t, err)
}

const (
	blueskyCreate = "/xrpc/com.atproto.repo.createRecord"
	blueskyPut    = "/xrpc/com.atproto.repo.putRecord"
	blueskyGet    = "/xrpc/com.atproto.repo.getRecord"
	blueskyDID    = "did:plc:openpost"
)

func blueskyRun(t *testing.T, request platform.PublishRequest, respond func(fakeCall) (int, string)) *writeRun {
	t.Helper()
	return newWriteRun(t, "bluesky", platform.NewBlueskyAdapter("https://pds.example"), "token", blueskyDID, request, respond)
}

func blueskyKey(t *testing.T, call fakeCall) string {
	t.Helper()
	var payload struct {
		RKey string `json:"rkey"`
	}
	require.NoError(t, json.Unmarshal([]byte(call.body), &payload))
	return payload.RKey
}

func TestBlueskyThreadGateFailureKeepsTheLivePost(t *testing.T) {
	for _, status := range []int{http.StatusForbidden, http.StatusBadGateway, transportFailure} {
		run := blueskyRun(t, platform.PublishRequest{Content: "Hello", Settings: map[string]any{"thread_gate": "nobody"}}, func(call fakeCall) (int, string) {
			if call.path == blueskyPut {
				return status, `{"error":"Forbidden"}`
			}
			return http.StatusOK, `{"uri":"at://did:plc:openpost/app.bsky.feed.post/3kpost","cid":"bafypost"}`
		})
		result, err := run.execute()
		require.NoError(t, err)
		require.Contains(t, result.ExternalID, "at://did:plc:openpost/app.bsky.feed.post/3kpost")
		require.Len(t, run.fake.sent(http.MethodPost, blueskyPut), 1)
		attempt := run.requireAttempt(providerwrite.StatusAccepted, platform.PublishSubmissionAccepted, platform.PublishRetryNever)
		require.Equal(t, result.ExternalID, attempt.ExternalID)

		_, err = run.execute()
		require.NoError(t, err)
		require.Len(t, run.fake.sent(http.MethodPost, blueskyCreate), 1)
	}
}

func TestBlueskyFindsAPostWhoseAnswerWasLost(t *testing.T) {
	for _, status := range []int{http.StatusBadGateway, transportFailure} {
		var key string
		run := blueskyRun(t, platform.PublishRequest{Content: "Hello", Settings: map[string]any{"thread_gate": "nobody"}}, nil)
		run.fake.respond = func(call fakeCall) (int, string) {
			switch call.path {
			case blueskyCreate:
				key = blueskyKey(t, call)
				return status, `{"error":"UpstreamFailure"}`
			case blueskyGet:
				require.Equal(t, "collection=app.bsky.feed.post&repo=did%3Aplc%3Aopenpost&rkey="+key, call.query)
				return http.StatusOK, `{"uri":"at://did:plc:openpost/app.bsky.feed.post/` + key + `","cid":"bafypost","value":{}}`
			}
			return http.StatusOK, `{}`
		}
		_, err := run.execute()
		_, pending := providerwrite.IsPending(err)
		require.True(t, pending)
		require.Regexp(t, `^[234567a-z]{13}$`, key)
		run.makeDue()
		result, err := run.execute()
		require.NoError(t, err)
		require.JSONEq(t, `{"uri":"at://did:plc:openpost/app.bsky.feed.post/`+key+`","cid":"bafypost","_root":null}`, result.ExternalID)
		run.requireAttempt(providerwrite.StatusAccepted, platform.PublishSubmissionAccepted, platform.PublishRetryNever)
		require.Len(t, run.fake.sent(http.MethodPost, blueskyCreate), 1)
		require.Len(t, run.fake.sent(http.MethodPost, blueskyPut), 1, "the gate still has to be set")
	}
}

func TestBlueskyRepeatsALostCreateUnderTheSameKey(t *testing.T) {
	lookup := http.StatusUnauthorized
	run := blueskyRun(t, platform.PublishRequest{Content: "Hello"}, nil)
	run.fake.respond = func(call fakeCall) (int, string) {
		if call.path == blueskyGet {
			if lookup != http.StatusBadRequest {
				return lookup, `{"error":"ExpiredToken"}`
			}
			return lookup, `{"error":"RecordNotFound","message":"Could not locate record"}`
		}
		if len(run.fake.sent(http.MethodPost, blueskyCreate)) == 1 {
			return http.StatusBadGateway, `{"error":"UpstreamFailure"}`
		}
		return http.StatusOK, `{"uri":"at://did:plc:openpost/app.bsky.feed.post/` + blueskyKey(t, call) + `","cid":"bafypost"}`
	}
	_, err := run.execute()
	require.Error(t, err)

	// A failed lookup says nothing, so nothing is sent.
	run.makeDue()
	_, err = run.execute()
	_, pending := providerwrite.IsPending(err)
	require.True(t, pending)
	require.Len(t, run.fake.sent(http.MethodGet, blueskyGet), 1)
	require.Len(t, run.fake.sent(http.MethodPost, blueskyCreate), 1)

	lookup = http.StatusBadRequest
	run.makeDue()
	_, err = run.execute()
	require.NoError(t, err)
	creates := run.fake.sent(http.MethodPost, blueskyCreate)
	require.Len(t, creates, 2)
	require.Equal(t, blueskyKey(t, creates[0]), blueskyKey(t, creates[1]))
}

func TestBlueskyRefusedCreateStaysRetrySafe(t *testing.T) {
	run := blueskyRun(t, platform.PublishRequest{Content: "Hello"}, func(fakeCall) (int, string) {
		return http.StatusBadRequest, `{"error":"InvalidRecord"}`
	})
	_, err := run.execute()
	require.Error(t, err)
	run.requireAttempt(providerwrite.StatusDefiniteFailure, platform.PublishSubmissionRejected, platform.PublishRetrySafe)
}

// Anything that fails before the irreversible call is known not to be sent,
// even when a lookup or a local check is what failed.
func TestPreparationFailureIsNotSent(t *testing.T) {
	community := platform.PublishRequest{Title: "Title", Content: "Body", Settings: map[string]any{"community": "!makers@forum.example"}}
	unavailable := func(fakeCall) (int, string) { return http.StatusBadGateway, `{}` }
	for _, tc := range []struct {
		name     string
		provider string
		adapter  platform.Publisher
		token    string
		request  platform.PublishRequest
		publish  string
	}{
		{"bluesky gate", "bluesky", platform.NewBlueskyAdapter("https://pds.example"), "token", platform.PublishRequest{Content: "Hello", Settings: map[string]any{"reply_gate": "strangers"}}, blueskyCreate},
		{"bluesky mention lookup", "bluesky", platform.NewBlueskyAdapter("https://pds.example"), "token", platform.PublishRequest{Content: "Hi @maker.example"}, blueskyCreate},
		{"linkedin visibility", "linkedin", platform.NewLinkedInAdapter("", "", "", false), "token", platform.PublishRequest{Content: "Hello", Settings: map[string]any{"visibility": "FRIENDS"}}, "/rest/posts"},
		{"x alt text", "x", platform.NewXAdapter("", "", ""), "token", platform.PublishRequest{Content: "Hello", PlatformMediaIDs: []string{"1"}, MediaAltTexts: []string{"A chart"}}, "/2/tweets"},
		{"x post text", "x", platform.NewXAdapter("", "", ""), "token", platform.PublishRequest{Content: "Hello\uFFFF"}, "/2/tweets"},
		{"x old credential", "x", platform.NewXAdapter("", "", ""), "token|", platform.PublishRequest{Content: "Hello"}, "/2/tweets"},
		{"mastodon visibility", "mastodon", platform.NewMastodonAdapter("", "", "", "https://social.example"), "token", platform.PublishRequest{Content: "Hello", Settings: map[string]any{"visibility": "friends"}}, "/api/v1/statuses"},
		{"pixelfed alt text", "pixelfed", platform.NewPixelfedAdapter("", "", "", "https://photos.example"), "token", platform.PublishRequest{Content: "Hello", PlatformMediaIDs: []string{"1"}, MediaAltTexts: []string{"A chart"}}, "/api/v1/statuses"},
		{"lemmy community lookup", "lemmy", platform.NewLemmyAdapter("https://forum.example"), "token", community, "/api/v3/post"},
		{"piefed community lookup", "piefed", platform.NewPieFedAdapter("https://forum.example"), "token", community, "/api/alpha/post"},
		{"discord webhook address", "discord", platform.NewDiscordAdapter(), "https://example.com/api/webhooks/1/token", platform.PublishRequest{Content: "Hello"}, "/api/webhooks/1/token"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			run := newWriteRun(t, tc.provider, tc.adapter, tc.token, "account-1", tc.request, unavailable)
			_, err := run.execute()
			require.Error(t, err)
			require.Empty(t, run.fake.sent(http.MethodPost, tc.publish))
			run.requireAttempt(providerwrite.StatusDefiniteFailure, platform.PublishSubmissionNotSent, platform.PublishRetrySafe)
		})
	}
}

// The provider says an identical post exists. It may be this very write, so
// OpenPost must not offer to send it again.
func TestDuplicateAnswerLeavesTheOutcomeUnknown(t *testing.T) {
	linkedIn := `{"message":"Content is a duplicate of urn:li:share:7200000000000000000","status":422}`
	for _, tc := range []struct {
		name, provider string
		adapter        platform.Publisher
		request        platform.PublishRequest
		status         int
		body           string
	}{
		{"linkedin post", "linkedin", platform.NewLinkedInAdapter("", "", "", false), platform.PublishRequest{Content: "Hello"}, http.StatusUnprocessableEntity, linkedIn},
		{"linkedin thread reply", "linkedin", platform.NewLinkedInAdapter("", "", "", false), platform.PublishRequest{Content: "Hello", ReplyToID: "urn:li:share:1"}, http.StatusUnprocessableEntity, linkedIn},
		{"x post", "x", platform.NewXAdapter("", "", ""), platform.PublishRequest{Content: "Hello"}, http.StatusForbidden, `{"detail":"You are not allowed to create a Tweet with duplicate content.","type":"about:blank","title":"Forbidden","status":403}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			run := newWriteRun(t, tc.provider, tc.adapter, "token", "account-1", tc.request, func(fakeCall) (int, string) { return tc.status, tc.body })
			for range 2 {
				_, err := run.execute()
				require.True(t, providerwrite.IsAmbiguous(err))
				run.requireAttempt(providerwrite.StatusAmbiguous, platform.PublishSubmissionUnknown, platform.PublishRetryNever)
			}
			require.Len(t, run.fake.calls, 1)
		})
	}
}

// Mastodon refuses to edit media that a post already uses. When the first
// answer was lost, that is how the replay learns the post is live.
func TestMastodonReplayFindsThePostThatHoldsItsMedia(t *testing.T) {
	request := platform.PublishRequest{Content: "Hello", PlatformMediaIDs: []string{"media-1"}, MediaAltTexts: []string{"A chart"}}
	for _, tc := range []struct {
		name, statuses string
		lookup         int
		status         string
		retry          platform.PublishRetrySafety
	}{
		{"live post", `[{"id":"8","url":"https://social.example/@me/8","media_attachments":[{"id":"media-0"}]},{"id":"9","url":"https://social.example/@me/9","media_attachments":[{"id":"media-1"}]}]`, http.StatusOK, providerwrite.StatusAccepted, platform.PublishRetryNever},
		{"failed lookup", `{}`, http.StatusUnauthorized, providerwrite.StatusAmbiguous, platform.PublishRetryIdempotent},
	} {
		t.Run(tc.name, func(t *testing.T) {
			run := newWriteRun(t, "mastodon", platform.NewMastodonAdapter("", "", "", "https://social.example"), "token", "account-1", request, nil)
			run.fake.respond = func(call fakeCall) (int, string) {
				switch {
				case call.method == http.MethodPut:
					if len(run.fake.sent(http.MethodPost, "/api/v1/statuses")) > 0 {
						return http.StatusNotFound, `{"error":"Record not found"}`
					}
					return http.StatusOK, `{"id":"media-1"}`
				case call.path == "/api/v1/accounts/account-1/statuses":
					return tc.lookup, tc.statuses
				}
				return http.StatusGatewayTimeout, ``
			}
			_, err := run.execute()
			require.Error(t, err)
			result, _ := run.execute()
			require.Len(t, run.fake.sent(http.MethodGet, "/api/v1/accounts/account-1/statuses"), 1)
			require.Len(t, run.fake.sent(http.MethodPost, "/api/v1/statuses"), 1)
			attempt := run.attempt()
			require.Equal(t, tc.status, attempt.Status)
			require.Equal(t, string(tc.retry), attempt.RetrySafety)
			if tc.status == providerwrite.StatusAccepted {
				require.Equal(t, "9", result.ExternalID)
				require.EqualValues(t, "https://social.example/@me/9", attempt.ExternalURL)
			}
		})
	}
}

// Released Pixelfed servers answer a repeated idempotency key with HTTP 400
// instead of the first post, and older ones ignore the key.
func TestPixelfedNeverReplaysALostAnswer(t *testing.T) {
	run := newWriteRun(t, "pixelfed", platform.NewPixelfedAdapter("", "", "", "https://photos.example"), "token", "account-1",
		platform.PublishRequest{Content: "Hello", PlatformMediaIDs: []string{"1"}}, func(fakeCall) (int, string) { return http.StatusGatewayTimeout, `` })
	for range 2 {
		_, err := run.execute()
		require.True(t, providerwrite.IsAmbiguous(err))
		run.requireAttempt(providerwrite.StatusAmbiguous, platform.PublishSubmissionUnknown, platform.PublishRetryNever)
	}
	posts := run.fake.sent(http.MethodPost, "/api/v1/statuses")
	require.Len(t, posts, 1)
	// Go resends a request that carries this header when a connection drops.
	require.Empty(t, posts[0].header.Get("Idempotency-Key"))
}

func TestCommunityPostWithoutAnIDIsNotRecordedAsLive(t *testing.T) {
	request := platform.PublishRequest{Title: "Title", Content: "Body", Settings: map[string]any{"community": "!makers@forum.example"}}
	for provider, adapter := range map[string]platform.Publisher{
		"lemmy":  platform.NewLemmyAdapter("https://forum.example"),
		"piefed": platform.NewPieFedAdapter("https://forum.example"),
	} {
		t.Run(provider, func(t *testing.T) {
			run := newWriteRun(t, provider, adapter, "token", "account-1", request, func(call fakeCall) (int, string) {
				if call.method == http.MethodPost {
					return http.StatusOK, `{}`
				}
				return http.StatusOK, `{"community":{"community_view":{"community":{"id":7,"name":"makers","title":"Makers","actor_id":"https://forum.example/c/makers","ap_id":"https://forum.example/c/makers"}},"community":{"id":7,"name":"makers","title":"Makers","actor_id":"https://forum.example/c/makers","ap_id":"https://forum.example/c/makers"}}}`
			})
			_, err := run.execute()
			require.Error(t, err)
			require.Len(t, run.fake.calls, 2)
			require.Empty(t, run.requireAttempt(providerwrite.StatusAmbiguous, platform.PublishSubmissionUnknown, platform.PublishRetryNever).ExternalID)
		})
	}
}
