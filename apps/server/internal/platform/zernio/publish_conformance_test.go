package zernio

import (
	"context"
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

// Publishing through Zernio follows the same rule as every native network, see
// TestEveryPublisherFollowsTheWriteOutcomeRule in the platform package: a write
// is recorded as failed only with proof that nothing went live, and a write
// whose outcome is unknown is never sent a second time.

// fakeZernio is a whole Zernio workspace instead of a fixed list of exchanges,
// because a broken write may be followed by any number of lookups.
type fakeZernio struct {
	t     *testing.T
	sends int
	// answer replaces the answer to the next POST /v2/posts. A zero status drops
	// the connection after the request was received.
	answer *exchange
	// broken answers every lookup of the job or the post.
	broken *exchange
	looks  int
}

func (f *fakeZernio) RoundTrip(req *http.Request) (*http.Response, error) {
	if req.Body != nil {
		if _, err := io.Copy(io.Discard, req.Body); err != nil {
			return nil, err
		}
	}
	answer := exchange{status: http.StatusTeapot}
	switch target := req.Method + " " + req.URL.Host + req.URL.Path; target {
	case "POST api.zernio.com/v2/media/uploads":
		answer = exchange{status: 201, body: `{"id":"u","uploadUrl":"https://storage.example/u?sig=token"}`}
	case "PUT storage.example/u":
		answer = exchange{status: 200}
	case "POST api.zernio.com/v2/media/uploads/u/complete":
		answer = exchange{status: 200, body: `{"id":"u","status":"completed","url":"https://media.example/confirmed"}`}
	case "POST api.zernio.com/v2/posts":
		f.sends++
		answer = exchange{status: 202, location: "/v2/jobs/job_post_42", body: `{"id":"42","status":"processing"}`}
		if f.answer != nil {
			answer, f.answer = *f.answer, nil
		}
	case "GET api.zernio.com/v2/jobs/job_post_42":
		answer = f.look(`{"id":"job_post_42","type":"post_publish","status":"succeeded","result":{"postId":"42"}}`)
	case "GET api.zernio.com/v2/posts/42":
		answer = f.look(`{"id":"42","platforms":[{"platform":"instagram","accountId":"dest","status":"published","platformPostId":"781"},{"platform":"bluesky","accountId":"dest","status":"published","platformPostId":"781"}]}`)
	default:
		f.t.Errorf("unexpected request %s", target)
	}
	if answer.status == 0 {
		return nil, io.ErrUnexpectedEOF
	}
	header := http.Header{}
	if answer.location != "" {
		header.Set("Location", answer.location)
	}
	return &http.Response{StatusCode: answer.status, Header: header, Body: io.NopCloser(strings.NewReader(answer.body)), Request: req}, nil
}

func (f *fakeZernio) look(body string) exchange {
	f.looks++
	if f.broken != nil {
		return *f.broken
	}
	return exchange{status: 200, body: body}
}

type zernioRun struct {
	t      *testing.T
	db     *bun.DB
	fake   *fakeZernio
	input  providerwrite.Input
	format string
	target platform.Publisher
	err    error
}

var zernioFormats = []string{"text", "image", "thread"}

func startZernio(t *testing.T, db *bun.DB, format string) *zernioRun {
	t.Helper()
	network := "bluesky"
	if format == "image" {
		network = "instagram"
	}
	fake := &fakeZernio{t: t}
	client := New()
	client.policy.Resolver = resolver{}
	client.http.Transport = fake
	fingerprint, err := providerwrite.Fingerprint("zernio-conformance", format)
	require.NoError(t, err)
	return &zernioRun{
		t: t, db: db, fake: fake, format: format, target: client.Publisher("secret", network, "dest", nil),
		input: providerwrite.Input{
			OperationID: t.Name(), WorkspaceID: "workspace-1", SocialAccountID: "account-1", TargetKey: "zernio",
			Provider: network, Operation: "publish", PayloadFingerprint: fingerprint,
		},
	}
}

func (run *zernioRun) send(ctx context.Context, control *providerwrite.Control) (platform.PublishResult, error) {
	switch run.format {
	case "text":
		req := &platform.PublishRequest{Content: "Launch update", Profile: models.ContentProfileShortText, OutputProfile: "bluesky.post"}
		control.BindPublishRequest(req)
		return run.target.Publish(ctx, "", "", req)
	case "thread":
		req, posts := threadRequest("bluesky.thread")
		control.BindPublishRequest(req)
		return run.target.(platform.ThreadPublisher).PublishThread(ctx, "", "", req, posts)
	}
	req, media := imageRequest()
	control.BindPublishRequest(req)
	return run.target.(platform.DirectMediaPublisher).PublishWithMedia(ctx, "", "", req, media)
}

// execute runs the operation once more, after making any scheduled look due.
func (run *zernioRun) execute() models.ProviderWriteAttempt {
	run.t.Helper()
	_, err := run.db.NewUpdate().Model((*models.ProviderWriteAttempt)(nil)).
		Set("reconcile_after = ?", time.Now().UTC().Add(-time.Minute)).
		Where("operation_id = ?", run.input.OperationID).Exec(run.t.Context())
	require.NoError(run.t, err)
	_, run.err = providerwrite.New(run.db).Execute(run.t.Context(), run.input, run.send,
		func(ctx context.Context, reference string) (platform.PublishResult, error) {
			return run.target.(platform.PublishReconciler).ReconcilePublish(ctx, "", "", reference)
		})
	var attempt models.ProviderWriteAttempt
	require.NoError(run.t, run.db.NewSelect().Model(&attempt).
		Where("operation_id = ?", run.input.OperationID).Order("attempt_number DESC").Limit(1).Scan(run.t.Context()))
	return attempt
}

func (run *zernioRun) settle() {
	run.t.Helper()
	var attempt models.ProviderWriteAttempt
	for range 3 {
		attempt = run.execute()
	}
	require.Equal(run.t, providerwrite.StatusAccepted, attempt.Status, "%v", run.err)
	require.Equal(run.t, "781", attempt.ExternalID)
}

func TestZernioFollowsTheWriteOutcomeRule(t *testing.T) {
	db := testdb.NewNoFK(t) // Only the write attempt matters here, not the post that owns it.
	for _, format := range zernioFormats {
		t.Run(format, func(t *testing.T) {
			if !t.Run("accepted", func(t *testing.T) {
				run := startZernio(t, db, format)
				run.settle()
				require.Equal(t, 1, run.fake.sends)
			}) {
				return
			}
			for name, answer := range map[string]exchange{
				"500":                    {status: 500, body: `{"error":{"code":"internal"}}`},
				"503":                    {status: 503, body: `upstream connect error`},
				"408":                    {status: 408},
				"dropped":                {},
				"garbage":                {status: 200, body: `<html>gateway</html>`},
				"garbage with reference": {status: 202, location: "/v2/jobs/job_post_42", body: `<html>gateway</html>`},
				"no id":                  {status: 202, body: `{}`},
				// Zernio answers 422 and 409 about an earlier request too, so
				// only the refusals it documents prove that nothing went live.
				"422 without a code": {status: 422, body: `{"note":"this request cannot be processed"}`},
				"422 key reused":     {status: 422, body: `{"error":{"code":"idempotency_key_reused"}}`},
				"409 in flight":      {status: 409, body: `{"error":{"code":"idempotency_conflict"}}`},
				"409 duplicate":      {status: 409, body: `{"error":{"code":"duplicate_content"}}`},
			} {
				t.Run(name, func(t *testing.T) {
					run := startZernio(t, db, format)
					run.fake.answer = &answer
					for range 4 {
						attempt := run.execute()
						require.NotEqual(t, providerwrite.StatusDefiniteFailure, attempt.Status, "recorded a failure without proof: %v", run.err)
						require.Equal(t, 1, run.fake.sends)
					}
				})
			}
			t.Run("422", func(t *testing.T) {
				run := startZernio(t, db, format)
				run.fake.answer = &exchange{status: 422, body: `{"error":{"code":"invalid_field_value"}}`}
				attempt := run.execute()
				require.Error(t, run.err)
				require.Equal(t, 1, run.fake.sends)
				require.Equal(t, providerwrite.StatusDefiniteFailure, attempt.Status, "a plain refusal proves nothing went live: %v", run.err)
				require.Equal(t, string(platform.PublishSubmissionRejected), attempt.SubmissionState)
			})
			t.Run("429", func(t *testing.T) {
				run := startZernio(t, db, format)
				run.fake.answer = &exchange{status: 429, body: `{"error":{"code":"rate_limited"}}`}
				attempt := run.execute()
				require.Equal(t, providerwrite.StatusDefiniteFailure, attempt.Status, "a rate limit proves nothing went live: %v", run.err)
				require.Equal(t, string(platform.PublishRetrySafe), attempt.RetrySafety)
				run.settle()
				require.Equal(t, 2, run.fake.sends)
			})
			for name, broken := range map[string]exchange{
				"401": {status: 401, body: `{"error":{"code":"invalid_credentials"}}`}, "403": {status: 403}, "500": {status: 500}, "dropped": {},
			} {
				t.Run("later lookup "+name, func(t *testing.T) {
					run := startZernio(t, db, format)
					run.fake.broken = &broken
					for range 3 {
						attempt := run.execute()
						require.NotEqual(t, providerwrite.StatusDefiniteFailure, attempt.Status, "the post is live: %v", run.err)
						require.Equal(t, "job_post_42", attempt.ProviderReference)
					}
					require.NotZero(t, run.fake.looks)
					run.fake.broken = nil
					run.settle()
					require.Equal(t, 1, run.fake.sends)
				})
			}
		})
	}
}
