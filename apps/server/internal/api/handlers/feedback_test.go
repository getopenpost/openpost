package handlers

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/google/uuid"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/feedback"
	"github.com/openpost/backend/internal/services/ratelimit"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

type feedbackTestDestination struct{}

func (feedbackTestDestination) Deliver(context.Context, feedback.Report) error {
	return nil
}

func TestFeedbackHandlerQueuesOptionalReportAndRateLimits(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	_, err := db.NewInsert().Model(&models.User{
		ID: "user-1", Email: "user@example.com", PasswordHash: "test",
	}).Exec(context.Background())
	require.NoError(t, err)
	service := feedback.NewService(db, feedback.Config{
		Enabled:    true,
		Recipient:  "OpenPost team",
		AppVersion: "1.2.3",
	}, feedbackTestDestination{})
	e := echo.New()
	middleware.UseTrustedProxies(e, nil)
	group := e.Group("/api/v1")
	api := humaecho.NewV4WithGroup(e, group, huma.DefaultConfig("Test", "1.0.0"))
	NewFeedbackHandler(service, testAuthenticator{}).RegisterRoutes(api)

	stale := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/v1/feedback",
		bytes.NewBufferString(`{"category":"bug","message":"Private report","recipient":"Previous operator"}`))
	stale.Header.Set("Authorization", "Bearer web-token")
	stale.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, stale)
	require.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())

	for attempt := 0; attempt < feedbackRateLimit; attempt++ {
		submit := httptest.NewRequestWithContext(
			context.Background(),
			http.MethodPost,
			"/api/v1/feedback",
			bytes.NewBufferString(`{"category":"idea","message":"Show destination status sooner."}`),
		)
		submit.Header.Set("Authorization", "Bearer web-token")
		submit.Header.Set("Content-Type", "application/json")
		submitRec := httptest.NewRecorder()
		e.ServeHTTP(submitRec, submit)
		require.Equal(t, http.StatusOK, submitRec.Code, submitRec.Body.String())
		require.Contains(t, submitRec.Body.String(), `"recipient":"OpenPost team"`)
	}

	limited := httptest.NewRequestWithContext(
		context.Background(),
		http.MethodPost,
		"/api/v1/feedback",
		bytes.NewBufferString(`{"category":"bug","message":"One too many."}`),
	)
	limited.Header.Set("Authorization", "Bearer web-token")
	limited.Header.Set("Content-Type", "application/json")
	limitedRec := httptest.NewRecorder()
	e.ServeHTTP(limitedRec, limited)
	require.Equal(t, http.StatusTooManyRequests, limitedRec.Code, limitedRec.Body.String())
	allowedAfterRestart, err := feedback.NewService(db, feedback.Config{
		Enabled: true, Recipient: "OpenPost team", AppVersion: "1.2.3",
	}, feedbackTestDestination{}).AllowSubmission(context.Background(), "user-1", feedbackRateLimit, time.Minute)
	require.NoError(t, err)
	require.False(t, allowedAfterRestart)

	var jobs []models.Job
	require.NoError(t, db.NewSelect().Model(&jobs).Order("run_at ASC").Scan(context.Background()))
	require.Len(t, jobs, feedbackRateLimit)
	for _, job := range jobs {
		require.Equal(t, feedback.JobType, job.Type)
		require.NotContains(t, job.Payload, "authorization")
		require.NotContains(t, job.Payload, "screenshot")
		require.NotContains(t, job.Payload, "diagnostics")
	}
}

type feedbackTransport func(*http.Request) (*http.Response, error)

func (f feedbackTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestFeedbackSelfHostedDelivery(t *testing.T) {
	// Intercept both HTTPS hops. Keep this test serial while replacing the
	// default transport so no real report can leave the test process.
	db := testdb.New(t)
	sender, err := feedback.NewConfiguredService(db, feedback.Config{Enabled: true, AppVersion: "9.18.0"}, "")
	require.NoError(t, err)
	require.True(t, sender.PublicConfig().Enabled)
	require.Equal(t, "the OpenPost team on Discord", sender.PublicConfig().Recipient)
	require.False(t, sender.PublicConfig().IncludesSender)
	require.False(t, sender.ReceivesFeedback())

	const hook = "https://discord.test/api/webhooks/test"
	hosted, err := feedback.NewConfiguredService(db, feedback.Config{Enabled: true, Hosted: true, Recipient: "OpenPost team", AppVersion: "other"}, hook)
	require.NoError(t, err)
	e := echo.New()
	middleware.UseTrustedProxies(e, nil)
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	RegisterFeedbackReceiver(api, hosted, ratelimit.NewShared(db))
	original := http.DefaultTransport
	t.Cleanup(func() { http.DefaultTransport = original })
	var deliveries []string
	status := http.StatusServiceUnavailable
	http.DefaultTransport = feedbackTransport(func(req *http.Request) (*http.Response, error) {
		require.Equal(t, http.MethodPost, req.Method)
		body, err := io.ReadAll(req.Body)
		require.NoError(t, err)
		require.NotContains(t, string(body), "private-user")
		require.NotContains(t, string(body), "private-token")
		rec := httptest.NewRecorder()
		switch req.URL.String() {
		case "https://app.openpo.st/api/v1/feedback/ingest":
			require.Empty(t, req.Header.Get("Authorization"))
			in := httptest.NewRequestWithContext(req.Context(), req.Method, req.URL.Path, bytes.NewReader(body))
			in.Header = req.Header
			e.ServeHTTP(rec, in)
		case hook:
			deliveries = append(deliveries, string(body))
			rec.WriteHeader(status)
		default:
			t.Fatalf("unexpected destination %s", req.URL.Host)
		}
		return rec.Result(), nil
	})

	id, err := sender.Enqueue(t.Context(), feedback.Report{
		UserID: "private-user", WorkspaceID: "private-user-workspace", Category: "bug", Message: "Please fix this",
		Diagnostics: &feedback.Diagnostics{RoutePath: "/posts?access_token=private-token"},
		Screenshot:  &feedback.Screenshot{MIMEType: "image/png", Data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a41cAAAAASUVORK5CYII="},
	})
	require.NoError(t, err)
	var job models.Job
	require.NoError(t, db.NewSelect().Model(&job).Where("id = ?", id).Scan(t.Context()))
	require.ErrorContains(t, sender.HandleDeliveryJob(t.Context(), job.Payload), "503")
	status = http.StatusNoContent
	require.NoError(t, sender.HandleDeliveryJob(t.Context(), job.Payload))
	require.Len(t, deliveries, 2)
	require.Contains(t, deliveries[1], "Self-hosted")
	require.Contains(t, deliveries[1], "9.18.0")
	require.Contains(t, deliveries[1], "Please fix this")
	require.Contains(t, deliveries[1], "/posts")
	require.Contains(t, deliveries[1], "openpost-feedback.png")

	// Never redirect an existing operator's pending jobs to the maintainer.
	require.ErrorContains(t, sender.HandleDeliveryJob(t.Context(), `{"message":"private","category":"bug"}`), "destination changed")
	require.ErrorContains(t, hosted.HandleDeliveryJob(t.Context(), job.Payload), "destination changed")
	require.Len(t, deliveries, 2)
}

func TestFeedbackReceiverLimitsUntrustedReports(t *testing.T) {
	t.Parallel()
	e := echo.New()
	middleware.UseTrustedProxies(e, nil)
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	svc := feedback.NewService(nil, feedback.Config{Hosted: true, Enabled: true, Recipient: "Team"}, feedbackTestDestination{})
	RegisterFeedbackReceiver(api, svc, ratelimit.New())
	send := func(body string) int {
		req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/v1/feedback/ingest", bytes.NewBufferString(body))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, req)
		return rec.Code
	}
	require.Equal(t, http.StatusBadRequest, send(`{"app_version":"dev","category":"idea","message":"  "}`))
	require.Equal(t, http.StatusUnprocessableEntity, send(`{"app_version":"dev","category":"idea","message":"Hi","user_id":"forged"}`))
	const valid = `{"app_version":"dev","category":"idea","message":"Hi"}`
	for range 8 {
		require.Equal(t, http.StatusNoContent, send(valid))
	}
	require.Equal(t, http.StatusTooManyRequests, send(valid))
}

func TestFounderChatRequiresAccountAndConfirmedRecipient(t *testing.T) {
	db := testdb.New(t)
	_, err := db.ExecContext(t.Context(), `INSERT INTO users(id,email,username) VALUES ('user-1','a@example.test','ana')`)
	require.NoError(t, err)
	service := feedback.NewService(db, feedback.Config{Hosted: true}, nil)
	e := echo.New()
	middleware.UseTrustedProxies(e, nil)
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1"))
	NewFeedbackHandler(service, testAuthenticator{}).RegisterRoutes(api)
	call := func(token, body string, status int) string {
		t.Helper()
		method := "GET"
		if body != "" {
			method = "POST"
		}
		r := httptest.NewRequestWithContext(t.Context(), method, "/api/v1/feedback/conversation", bytes.NewBufferString(body))
		r.Header.Set("Authorization", "Bearer "+token)
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Idempotency-Key", uuid.NewString())
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, r)
		require.Equal(t, status, rec.Code, rec.Body.String())
		return rec.Body.String()
	}
	const message = `{"message":"Hello","category":"question","recipient":"Rodrigo on Discord"}`
	call("web-token", message, 503)
	service.ConfigureChat("test", "10", "20")
	call("other-workspace-token", "", 403)
	call("invalid", "", 401)
	call("web-token", `{"message":"Hello","category":"question","recipient":"wrong"}`, 409)
	call("web-token", message, 204)
	require.Contains(t, call("web-token", "", 200), `"text":"Hello"`)
}
