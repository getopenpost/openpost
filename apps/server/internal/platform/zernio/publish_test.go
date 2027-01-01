package zernio

import (
	"context"
	"io"
	"math/rand/v2"
	"net/http"
	"strings"
	"testing"
	"testing/iotest"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func imageRequest() (*platform.PublishRequest, []platform.UploadMediaRequest) {
	return &platform.PublishRequest{
		Content: "Caption", Profile: "image_post", OutputProfile: "instagram.feed", SettingsJSON: "{}",
		MediaAltTexts: []string{"A sailboat"}, IdempotencyKey: "pw_operation",
	}, []platform.UploadMediaRequest{{Reader: strings.NewReader("jpeg"), MimeType: "image/jpeg", Size: 4}}
}

func uploadSteps(t *testing.T) []exchange {
	return []exchange{
		{request: "POST /v2/media/uploads", status: 201, body: `{"id":"u","uploadUrl":"https://storage.example/u?sig=storage-token","url":"https://media.example/pending"}`, check: func(r *http.Request) {
			require.Equal(t, "upload-pw_operation", r.Header.Get("Idempotency-Key"))
			body, err := io.ReadAll(r.Body)
			require.NoError(t, err)
			require.JSONEq(t, `{"filename":"image.jpeg","contentType":"image/jpeg","size":4}`, string(body))
		}},
		{request: "PUT https://storage.example/u?sig=storage-token", status: 200, check: func(r *http.Request) {
			require.Equal(t, "image/jpeg", r.Header.Get("Content-Type"))
			require.Equal(t, int64(4), r.ContentLength)
			body, err := io.ReadAll(r.Body)
			require.NoError(t, err)
			require.Equal(t, "jpeg", string(body))
		}},
		{request: "POST /v2/media/uploads/u/complete", status: 200, body: `{"id":"u","status":"completed","url":"https://media.example/confirmed"}`},
	}
}

func TestPublishAndReconcile(t *testing.T) {
	var begun bool
	var checkpoint platform.PublishResult
	const done = `{"id":"job_post_42","type":"post_publish","status":"succeeded","result":{"postId":"42"}}`
	steps := append(uploadSteps(t),
		exchange{request: "POST /v2/posts", status: 202, location: "/v2/jobs/job_post_42", body: `{"id":"42","status":"processing"}`, check: func(r *http.Request) {
			require.True(t, begun)
			require.Equal(t, "pw_operation", r.Header.Get("Idempotency-Key"))
			require.Nil(t, r.GetBody)
			body, err := io.ReadAll(r.Body)
			require.NoError(t, err)
			require.JSONEq(t, `{"content":"Caption","publishNow":true,"platforms":[{"platform":"instagram","accountId":"dest"}],"mediaItems":[{"type":"image","url":"https://media.example/confirmed","altText":"A sailboat"}]}`, string(body))
		}},
		exchange{request: "GET /v2/jobs/job_post_42", status: 200, body: `{"id":"job_post_42","type":"post_publish","status":"running"}`},
		exchange{request: "GET /v2/jobs/job_post_42", status: 200, body: done},
		exchange{request: "GET /v2/posts/42", status: 200, body: `{"id":"42","status":"published","platforms":[{"platform":"instagram","accountId":"other","status":"published","platformPostId":"wrong"},{"platform":"facebook","accountId":"dest","status":"published","platformPostId":"wrong"}]}`},
		exchange{request: "GET /v2/jobs/job_post_42", status: 200, body: done},
		exchange{request: "GET /v2/posts/42", status: 200, body: `{"id":"42","platforms":[{"platform":"instagram","accountId":"dest","status":"published","platformPostId":"781","platformPostUrl":"https://www.instagram.com/p/abc/?token=secret"}]}`},
	)
	p := mock(t, steps...).Publisher("secret", "instagram", "dest", nil)
	req, media := imageRequest()
	req.MediaSettings = []map[string]any{{"first_comment": nil}}
	media[0].Settings = req.MediaSettings[0]
	req.SetWriteFence(func(result platform.PublishResult) error {
		require.False(t, begun)
		require.Equal(t, platform.PublishRetryNever, result.RetrySafety)
		begun = true
		return nil
	}, func(result platform.PublishResult) error { checkpoint = result; return nil })
	result, err := p.(platform.DirectMediaPublisher).PublishWithMedia(t.Context(), "native-token", "other", req, media)
	require.NoError(t, err)
	require.Equal(t, result, checkpoint)
	require.Equal(t, platform.PublishSubmissionPending, result.SubmissionState)
	require.Equal(t, platform.PublishRetryReconcileOnly, result.RetrySafety)
	require.NotEmpty(t, result.ProviderReference)
	req.ResumeProviderReference = result.ProviderReference
	again, err := p.Publish(t.Context(), "native-token", "other", req)
	require.NoError(t, err)
	require.Equal(t, result, again)
	reconcile := p.(platform.PublishReconciler)
	missing, err := reconcile.ReconcilePublish(t.Context(), "", "other", result.ProviderReference)
	require.NoError(t, err)
	require.Equal(t, platform.PublishSubmissionPending, missing.SubmissionState)
	require.Empty(t, missing.ExternalID)
	published, err := reconcile.ReconcilePublish(t.Context(), "", "other", result.ProviderReference)
	require.NoError(t, err)
	require.Equal(t, platform.PublishSubmissionAccepted, published.SubmissionState)
	require.Equal(t, "781", published.ExternalID)
	require.EqualValues(t, "https://www.instagram.com/p/abc/", published.ExternalURL)
}

func TestFailedSubmissionIsOnlyReconciled(t *testing.T) {
	const failure = `{"id":"42","platforms":[{"platform":"instagram","accountId":"dest","status":"failed","error":"secret"}]}`
	c := mock(t, append(uploadSteps(t), exchange{request: "POST /v2/posts", status: 201, body: failure}, exchange{request: "GET /v2/posts/42", status: 200, body: failure})...)
	p := c.Publisher("secret", "instagram", "dest", nil)
	req, media := imageRequest()
	first, err := p.(platform.DirectMediaPublisher).PublishWithMedia(t.Context(), "", "", req, media)
	require.NoError(t, err)
	require.Equal(t, platform.PublishSubmissionPending, first.SubmissionState)
	last, err := p.(platform.PublishReconciler).ReconcilePublish(t.Context(), "", "", first.ProviderReference)
	require.Error(t, err)
	require.NotContains(t, err.Error(), "secret")
	require.Equal(t, platform.PublishSubmissionRejected, last.SubmissionState)
	require.Equal(t, platform.PublishRetryNever, last.RetrySafety)
}

func TestUnconfirmedWriteCannotReplay(t *testing.T) {
	for _, test := range []exchange{
		{request: "POST /v2/posts", status: 202, body: `{}`, location: "https://evil.example/v2/jobs/job_post_x?token=secret"},
		{request: "POST /v2/posts", status: 409, body: "secret"},
		{request: "POST /v2/posts", status: 503, body: "secret"},
	} {
		c := mock(t, append(uploadSteps(t), test)...)
		p := c.Publisher("secret", "instagram", "dest", nil)
		req, media := imageRequest()
		result, err := p.(platform.DirectMediaPublisher).PublishWithMedia(t.Context(), "", "", req, media)
		require.Error(t, err)
		require.NotContains(t, err.Error(), "secret")
		require.Equal(t, platform.PublishSubmissionUnknown, result.SubmissionState)
		require.Equal(t, platform.PublishRetryNever, result.RetrySafety)
		require.Empty(t, result.ProviderReference)
		req.ResumeProviderState = result.ProviderState
		_, err = p.(platform.DirectMediaPublisher).PublishWithMedia(t.Context(), "", "", req, media)
		require.Error(t, err)
	}
}

func TestRejectUnsupportedSettingsAndMediaBeforeUpload(t *testing.T) {
	p := mock(t).Publisher("secret", "instagram", "dest", nil).(platform.DirectMediaPublisher)
	for _, mutate := range []func(*platform.PublishRequest, []platform.UploadMediaRequest){
		func(r *platform.PublishRequest, _ []platform.UploadMediaRequest) {
			r.Settings = map[string]any{"first_comment": "text"}
		},
		func(r *platform.PublishRequest, _ []platform.UploadMediaRequest) {
			r.MediaSettings = []map[string]any{{"first_comment": nil, "user_tags": "text"}}
		},
		func(_ *platform.PublishRequest, m []platform.UploadMediaRequest) {
			m[0].Settings = map[string]any{"first_comment": "text"}
		},
		func(r *platform.PublishRequest, _ []platform.UploadMediaRequest) { r.OutputProfile = "instagram.story" },
		func(_ *platform.PublishRequest, m []platform.UploadMediaRequest) { m[0].Size = 8*1024*1024 + 1 },
		func(_ *platform.PublishRequest, m []platform.UploadMediaRequest) { m[0].MimeType = "image/webp" },
	} {
		req, media := imageRequest()
		mutate(req, media)
		_, err := p.PublishWithMedia(t.Context(), "", "", req, media)
		require.Error(t, err)
	}
	req, media := imageRequest()
	_, err := p.PublishWithMedia(t.Context(), "", "", req, append(media, media...))
	require.Error(t, err)
}

func TestTikTokConsentAndUploadAtVideoLimit(t *testing.T) {
	const size = 100 << 20
	req := &platform.PublishRequest{
		Profile: "short_video", OutputProfile: "tiktok.video", Content: "Orchard", IdempotencyKey: "pw_operation",
		Settings: map[string]any{"privacy_level": "SELF_ONLY", "content_preview_confirmed": true, "express_consent_given": true},
	}
	media := []platform.UploadMediaRequest{{
		Reader: io.LimitReader(rand.NewChaCha8([32]byte{}), size), MimeType: "video/mp4",
		Size: size, Width: 1080, Height: 1920, DurationMS: 15000,
	}}
	for _, field := range []string{"express_consent_given", "content_preview_confirmed"} {
		req.Settings[field] = "true"
		p := mock(t).Publisher("secret", "tiktok", "dest", nil).(platform.DirectMediaPublisher)
		_, err := p.PublishWithMedia(t.Context(), "", "", req, media)
		require.ErrorIs(t, err, errUnsupported, field)
		req.Settings[field] = true
	}

	upload := uploadSteps(t)
	upload[0].check = func(r *http.Request) {
		body, err := io.ReadAll(r.Body)
		require.NoError(t, err)
		require.JSONEq(t, `{"filename":"video.mp4","contentType":"video/mp4","size":104857600}`, string(body))
	}
	upload[1].check = func(r *http.Request) {
		require.Equal(t, int64(size), r.ContentLength)
		n, err := io.Copy(io.Discard, r.Body)
		require.NoError(t, err)
		require.Equal(t, int64(size), n)
	}
	limits := exchange{request: "GET /v2/accounts/dest/publishing-limits?mediaType=video", status: 200, body: `{"platform":"tiktok","canPostMore":true,"privacyLevels":[{"value":"SELF_ONLY"}],"postingLimits":{"maxVideoDurationSec":60}}`}
	steps := append([]exchange{limits}, upload...)
	c := mock(t, append(steps, exchange{request: "POST /v2/posts", status: 201, body: `{"id":"42","platforms":[]}`})...)
	result, err := c.Publisher("secret", "tiktok", "dest", nil).(platform.DirectMediaPublisher).PublishWithMedia(t.Context(), "", "", req, media)
	require.NoError(t, err)
	require.Equal(t, platform.PublishSubmissionPending, result.SubmissionState)
}

func TestAuthorizationAndStorageIsolation(t *testing.T) {
	for _, tt := range []struct {
		name        string
		status      int
		code        string
		want        error
		revocations int
	}{
		{"invalid key", 401, "invalid_credentials", ErrUnauthorized, 1},
		{"disconnected account", 401, "reconnect_required", ErrForbidden, 0},
		{"denied", 403, "insufficient_permissions", ErrForbidden, 0},
	} {
		t.Run(tt.name, func(t *testing.T) {
			body := `{"error":{"code":"` + tt.code + `","message":"secret"}}`
			c := mock(t, append(uploadSteps(t),
				exchange{request: "POST /v2/posts", status: tt.status, body: body},
				exchange{request: "GET /v2/posts/42", status: tt.status, body: body})...)
			count := 0
			p := c.Publisher("secret", "instagram", "dest", &testGuard{onReject: func() { count++ }})
			req, media := imageRequest()
			_, err := p.(platform.DirectMediaPublisher).PublishWithMedia(t.Context(), "", "", req, media)
			require.ErrorIs(t, err, tt.want)
			require.Equal(t, tt.revocations, count)
			_, err = p.(platform.PublishReconciler).ReconcilePublish(t.Context(), "", "", "post:42")
			require.ErrorIs(t, err, tt.want)
			require.Equal(t, 2*tt.revocations, count)
		})
	}
	for _, status := range []int{401, 302, 0} {
		steps := uploadSteps(t)[:2]
		if status == 0 {
			steps = steps[:1]
			steps[0].body = strings.Replace(steps[0].body, "storage.example", "localhost", 1)
		} else {
			steps[1].status = status
			steps[1].location = "https://media.example/secret"
		}
		c := mock(t, steps...)
		p := c.Publisher("secret", "instagram", "dest", &testGuard{onReject: func() { t.Fatal("storage failure revoked the key") }})
		req, media := imageRequest()
		_, err := p.(platform.DirectMediaPublisher).PublishWithMedia(t.Context(), "", "", req, media)
		require.Error(t, err)
		require.NotErrorIs(t, err, ErrUnauthorized)
		require.NotContains(t, err.Error(), "secret")
	}
}

func TestPostResponsesCannotReflectCredentials(t *testing.T) {
	for _, body := range []string{
		`{"id":"secret"}`,
		`{"id":"42","platforms":[{"platform":"instagram","accountId":"dest","status":"published","platformPostId":"secret"}]}`,
		`{"id":"42","platforms":[{"platform":"instagram","accountId":"dest","status":"published","platformPostId":"123","platformPostUrl":"https://instagram.com/p/secret/"}]}`,
	} {
		c := mock(t, append(uploadSteps(t), exchange{request: "POST /v2/posts", status: 202, body: body})...)
		req, media := imageRequest()
		req.SetWriteFence(nil, func(result platform.PublishResult) error {
			require.NotContains(t, result.ProviderReference+result.ExternalID+string(result.ExternalURL), "secret")
			return nil
		})
		result, _ := c.Publisher("secret", "instagram", "dest", nil).(platform.DirectMediaPublisher).PublishWithMedia(t.Context(), "", "", req, media)
		require.NotContains(t, result.ProviderReference+result.ExternalID+string(result.ExternalURL), "secret")
	}
}

func TestExplicitRefusalIsDistinctFromIdempotencyConflict(t *testing.T) {
	for _, test := range []struct {
		status   int
		code     string
		rejected bool
	}{
		{409, "account_parked", true}, {422, "account_restricted", true},
		{409, "account_reconnect_required", true},
		{409, "idempotency_conflict", false}, {422, "idempotency_key_reused", false},
	} {
		c := mock(t, append(uploadSteps(t), exchange{request: "POST /v2/posts", status: test.status, body: `{"error":{"code":"` + test.code + `"}}`})...)
		req, media := imageRequest()
		result, err := c.Publisher("secret", "instagram", "dest", nil).(platform.DirectMediaPublisher).PublishWithMedia(t.Context(), "", "", req, media)
		require.Error(t, err)
		require.Equal(t, test.rejected, result.SubmissionState == platform.PublishSubmissionRejected)
	}
}

type testGuard struct {
	stale    bool
	onReject func()
}

func (g *testGuard) CheckCurrent(context.Context) error {
	if g.stale {
		return context.Canceled
	}
	return nil
}
func (g *testGuard) Rejected(context.Context) { g.onReject() }

func TestRemovalDuringUploadStopsBeforePost(t *testing.T) {
	guard := &testGuard{}
	steps := uploadSteps(t)
	steps[2].check = func(_ *http.Request) { guard.stale = true }
	p := mock(t, steps...).Publisher("secret", "instagram", "dest", guard).(platform.DirectMediaPublisher)
	req, media := imageRequest()
	req.SetWriteFence(func(platform.PublishResult) error { t.Fatal("started post after key removal"); return nil }, nil)
	_, err := p.PublishWithMedia(t.Context(), "", "", req, media)
	require.ErrorIs(t, err, context.Canceled)
}

// Reload the write service to simulate a worker restart after the request
// left the process without a response. The mock rejects any extra HTTP call.
func TestAmbiguousPostSurvivesWorkerRecovery(t *testing.T) {
	ctx, db := t.Context(), testdb.New(t)
	for _, row := range []any{
		&models.Organization{ID: "org", Name: "Org"},
		&models.Workspace{ID: "workspace", OrganizationID: "org", Name: "Workspace"},
		&models.SocialAccount{ID: "account", WorkspaceID: "workspace", Platform: "instagram", AccountID: "ig", Slug: "ig", AccessTokenEnc: []byte{}, IsActive: true},
	} {
		_, err := db.NewInsert().Model(row).Exec(ctx)
		require.NoError(t, err)
	}
	steps := uploadSteps(t)
	steps[0].check = nil // The write service assigns the actual idempotency key.
	client := mock(t, append(steps, exchange{request: "POST /v2/posts", status: 0})...)
	fingerprint, err := providerwrite.Fingerprint("instagram.feed", "photo")
	require.NoError(t, err)
	input := providerwrite.Input{OperationID: "post", WorkspaceID: "workspace", SocialAccountID: "account", TargetKey: "feed", Provider: "instagram", Operation: "publish", PayloadFingerprint: fingerprint}
	for range 2 {
		p := client.Publisher("secret", "instagram", "dest", nil)
		_, err := providerwrite.New(db).Execute(ctx, input, func(ctx context.Context, control *providerwrite.Control) (platform.PublishResult, error) {
			req, media := imageRequest()
			control.BindPublishRequest(req)
			return p.(platform.DirectMediaPublisher).PublishWithMedia(ctx, "", "", req, media)
		}, func(ctx context.Context, ref string) (platform.PublishResult, error) {
			return p.(platform.PublishReconciler).ReconcilePublish(ctx, "", "", ref)
		})
		require.True(t, providerwrite.IsAmbiguous(err), "%v", err)
	}
}

func TestPublishKeepsAChangedFileRecognisable(t *testing.T) {
	c := mock(t, uploadSteps(t)[0])
	reserve := c.http.Transport
	c.http.Transport = roundTrip(func(req *http.Request) (*http.Response, error) {
		if req.Method != http.MethodPut {
			return reserve.RoundTrip(req)
		}
		_, err := io.ReadAll(req.Body)
		return nil, err
	})
	req, media := imageRequest()
	media[0].Reader = iotest.ErrReader(mediastore.ErrObjectChanged)
	_, err := c.Publisher("secret", "instagram", "dest", nil).(platform.DirectMediaPublisher).PublishWithMedia(t.Context(), "", "", req, media)
	require.ErrorIs(t, err, mediastore.ErrObjectChanged)
	require.NotContains(t, err.Error(), "storage-token")
}
