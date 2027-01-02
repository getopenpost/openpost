package queue

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/openpost/backend/internal/diagnostics"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/billing"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/publicationbuilder"
	"github.com/openpost/backend/internal/services/publisher"
	"github.com/openpost/backend/internal/telemetry"
	"github.com/stretchr/testify/require"
)

type diagnosticsSink struct {
	mu      sync.Mutex
	reports []diagnostics.Report
	server  *httptest.Server
}

func newDiagnosticsSink(t *testing.T) *diagnosticsSink {
	t.Helper()
	sink := &diagnosticsSink{}
	sink.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var report diagnostics.Report
		if err := json.NewDecoder(r.Body).Decode(&report); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		sink.mu.Lock()
		sink.reports = append(sink.reports, report)
		sink.mu.Unlock()
		w.WriteHeader(http.StatusOK)
	}))
	t.Cleanup(sink.server.Close)
	return sink
}

func (s *diagnosticsSink) reporter(t *testing.T) *diagnostics.Reporter {
	t.Helper()
	reporter := diagnostics.NewReporter(diagnostics.Config{
		Enabled:            true,
		ReceiverURL:        s.server.URL,
		InstallationIDFile: filepath.Join(t.TempDir(), "diagnostics-id"),
		Version:            "test",
		SendsPerHour:       100,
	})
	t.Cleanup(func() { _ = reporter.Close() })
	return reporter
}

func (s *diagnosticsSink) all() []diagnostics.Report {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]diagnostics.Report(nil), s.reports...)
}

func TestWorkerDiagnosticsReportedWhenPersistenceFails(t *testing.T) {
	t.Parallel()

	db := createTestDB(t)
	job := &models.Job{
		ID: "job-diag-persist", Type: jobregistry.TypePublishPost, ScopeID: "post-diag", Payload: `{}`,
		Status: jobStatusProcessing, RunAt: time.Now().UTC().Add(-time.Minute),
		MaxAttempts: 1, LockedAt: time.Now().UTC(), LockedBy: "worker-diag",
	}
	_, err := db.NewInsert().Model(job).Exec(t.Context())
	require.NoError(t, err)

	sink := newDiagnosticsSink(t)
	reporter := sink.reporter(t)
	recorder := &telemetry.MemoryRecorder{}
	worker := NewWorker(db, "worker-diag", time.Second, Services{Telemetry: recorder, Diagnostics: reporter, Storage: stubStorage{}})

	// Break persistence: the job row is deleted before finalization, so the
	// terminal-state update affects zero rows and returns early.
	_, err = db.NewDelete().Model((*models.Job)(nil)).Where("id = ?", job.ID).Exec(t.Context())
	require.NoError(t, err)
	worker.finishFailedJob(t.Context(), job, errors.New("nil pointer dereference in publish renderer"))

	require.Empty(t, recorder.Exceptions, "terminal telemetry belongs to the worker that commits the failure")
	reporter.Flush()
	reports := sink.all()
	require.Len(t, reports, 1)
	require.Equal(t, diagnostics.CodePublishFailed, reports[0].ErrorCode)
	require.Equal(t, diagnostics.SurfaceWorker, reports[0].Surface)
	require.Equal(t, jobregistry.TypePublishPost, reports[0].Operation)
	require.NotEmpty(t, reports[0].InstallationID)
	require.NotContains(t, reports[0].Operation, "exploded")
}

func TestWorkerNotificationFailureDoesNotReportPublishingFailure(t *testing.T) {
	db := createTestDB(t)
	sink := newDiagnosticsSink(t)
	reporter := sink.reporter(t)
	worker := NewWorker(db, "worker-diag-notification", time.Second, Services{Diagnostics: reporter, Storage: stubStorage{}})
	worker.reportWorkerDiagnostic(&models.Job{ID: "notification", Type: jobregistry.TypeNotificationEmail}, errors.New("email delivery refused"))
	reporter.Flush()
	reports := sink.all()
	require.Len(t, reports, 1)
	require.Equal(t, diagnostics.CodeWorkerFailed, reports[0].ErrorCode)
	require.Equal(t, jobregistry.TypeNotificationEmail, reports[0].Operation)
}

func TestWorkerDiagnosticsExpectedFailuresUseStructuredCodes(t *testing.T) {
	t.Parallel()

	db := createTestDB(t)
	sink := newDiagnosticsSink(t)
	reporter := sink.reporter(t)
	worker := NewWorker(db, "worker-diag-expected", time.Second, Services{Diagnostics: reporter, Storage: stubStorage{}})

	rateLimited := &publisher.RetryableError{
		Provider: "mastodon",
		Failure:  publisher.Failure{Kind: publisher.FailureRateLimited, Code: "rate_limited", Retryable: true},
	}
	code, expected := classifyWorkerDiagnostic(rateLimited, jobregistry.TypePublishPost)
	require.Equal(t, diagnostics.CodeProviderRateLimited, code)
	require.True(t, expected)

	worker.reportWorkerDiagnostic(&models.Job{ID: "j1", Type: jobregistry.TypePublishPost}, rateLimited)
	reporter.Flush()
	reports := sink.all()
	require.Len(t, reports, 1)
	require.Equal(t, diagnostics.CodeProviderRateLimited, reports[0].ErrorCode)
	require.Equal(t, "mastodon", reports[0].Provider)
	require.Empty(t, reports[0].Frames, "expected failures aggregate as counts without stacks")
}

func TestWorkerDiagnosticsIgnoresValidationAndCancellation(t *testing.T) {
	t.Parallel()

	for _, err := range []error{
		&publisher.RetryableError{Failure: publisher.Failure{Kind: publisher.FailureValidation}},
		errors.New("validation failed: missing caption"),
		errors.New("account not found (404)"),
		context.Canceled,
	} {
		code, _ := classifyWorkerDiagnostic(err, jobregistry.TypePublishPost)
		require.Empty(t, code, "error %v must not produce a diagnostic report", err)
	}

	db := createTestDB(t)
	sink := newDiagnosticsSink(t)
	reporter := sink.reporter(t)
	worker := NewWorker(db, "worker-diag-ignore", time.Second, Services{Diagnostics: reporter, Storage: stubStorage{}})
	worker.reportWorkerDiagnostic(&models.Job{ID: "j2", Type: jobregistry.TypePublishPost}, context.Canceled)
	reporter.Flush()
	require.Empty(t, sink.all())
}

func TestWorkerPanicGuardReportsOriginalStack(t *testing.T) {
	t.Parallel()

	db := createTestDB(t)
	job := models.Job{
		ID: "job-panic", Type: jobregistry.TypeRefreshToken, Payload: `{}`,
		Status: jobStatusPending, RunAt: time.Now().UTC().Add(-time.Minute), MaxAttempts: 1,
	}
	_, err := db.NewInsert().Model(&job).Exec(t.Context())
	require.NoError(t, err)

	sink := newDiagnosticsSink(t)
	reporter := sink.reporter(t)
	worker := NewWorker(db, "worker-diag-panic", time.Hour, Services{Diagnostics: reporter, Storage: stubStorage{}})
	// The fake executor records the call site of its own panic statement. The
	// worker calls it synchronously, so the capture is local and race-free.
	panicFile, panicLine := "", 0
	worker.executors[jobregistry.ExecuteRefreshToken] = func(context.Context, *models.Job) error {
		_, panicFile, panicLine, _ = runtime.Caller(0)
		panic("simulated executor panic")
	}

	require.True(t, worker.processNextJobIfAvailable(t.Context()))

	var stored models.Job
	require.NoError(t, db.NewSelect().Model(&stored).Where("id = ?", job.ID).Scan(t.Context()))
	require.Equal(t, jobStatusFailed, stored.Status)
	require.Contains(t, stored.LastError, "Token refresh failed")

	reporter.Flush()
	reports := sink.all()
	require.Len(t, reports, 1)
	require.Equal(t, diagnostics.CodeWorkerPanic, reports[0].ErrorCode)
	require.NotEmpty(t, reports[0].Frames, "panics must preserve the original failure location")
	require.NotContains(t, reports[0].Frames[0].Module, "simulated")

	// The reported stack must locate the panicking executor itself, not a stack
	// taken later at the failure handler, which also contains this test.
	require.NotZero(t, panicLine, "the fake executor must capture its panic call site")
	require.NotEmpty(t, panicFile)
	panickingFrame := false
	for _, frame := range reports[0].Frames {
		if frame.Line == panicLine+1 && strings.HasSuffix(frame.Module, filepath.Base(panicFile)) &&
			strings.Contains(frame.Function, "TestWorkerPanicGuardReportsOriginalStack") {
			panickingFrame = true
			break
		}
	}
	require.True(t, panickingFrame, "expected a frame at the panicking executor's source line %d in %s, got %+v", panicLine+1, filepath.Base(panicFile), reports[0].Frames)
}

type reviewRejection struct{}

func (reviewRejection) Error() string       { return "generation did not pass review" }
func (reviewRejection) FailureCode() string { return "review_rejected" }

func TestRejectedDraftStaysInBuildHistory(t *testing.T) {
	sink := newDiagnosticsSink(t)
	reporter := sink.reporter(t)
	worker := &BackgroundWorker{services: Services{Diagnostics: reporter}}
	job := &models.Job{Type: jobregistry.TypePublicationBuild, MaxAttempts: 2}
	worker.reportWorkerDiagnostic(job, reviewRejection{})
	reporter.Flush()
	require.Empty(t, sink.all())
	job.Attempts = 1
	worker.reportWorkerDiagnostic(job, reviewRejection{})
	reporter.Flush()
	require.Empty(t, sink.all())
	require.False(t, worker.classifyJobFailure(t.Context(), job, reviewRejection{}).retryable)
}

func TestBuildWaitingForLeaseIsNotAFailure(t *testing.T) {
	db := createTestDB(t)
	sink := newDiagnosticsSink(t)
	reporter := sink.reporter(t)
	worker := NewWorker(db, "worker-wait", time.Hour, Services{Diagnostics: reporter, Storage: stubStorage{}})
	job := models.Job{ID: "waiting", Type: jobregistry.TypePublicationBuild, Payload: "{}", Status: jobStatusPending, RunAt: time.Now().UTC().Add(-time.Minute), MaxAttempts: 2}
	_, err := db.NewInsert().Model(&job).Exec(t.Context())
	require.NoError(t, err)
	worker.executors[jobregistry.ExecutePublicationBuild] = func(context.Context, *models.Job) error { return publicationbuilder.ErrBuildLeaseActive }
	require.True(t, worker.processNextJobIfAvailable(t.Context()))
	reporter.Flush()
	require.Empty(t, sink.all())
}

func TestWorkerFailureReports(t *testing.T) {
	for _, test := range []struct {
		kind   string
		err    error
		report string
	}{
		{jobregistry.TypeRefreshToken, &platform.HTTPError{StatusCode: 401, Code: "invalid_grant"}, ""},
		{jobregistry.TypePublishPublication, &platform.HTTPError{StatusCode: 400, Code: "meta:media_not_ready:9004:2207052"}, ""},
		{jobregistry.TypePublishPublication, &platform.HTTPError{StatusCode: 403}, ""},
		{jobregistry.TypePublishPublication, &platform.HTTPError{StatusCode: 413}, ""},
		{jobregistry.TypeAnalyticsSweep, errors.Join(&platform.HTTPError{StatusCode: 401}, errors.New("database unavailable")), diagnostics.CodeWorkerFailed},
		{jobregistry.TypeEngagementAccountSync, context.DeadlineExceeded, ""},
		{jobregistry.TypePublicationBuild, reviewRejection{}, ""},
		{jobregistry.TypeNotificationEmail, notifications.ErrEmailDelivery, ""},
		{jobregistry.TypeNotificationEmail, errors.New("database write failed"), diagnostics.CodeWorkerFailed},
		{jobregistry.TypePublishPublication, errors.New("publication state write failed"), diagnostics.CodePublishFailed},
	} {
		t.Run(test.kind, func(t *testing.T) {
			sink := newDiagnosticsSink(t)
			reporter := sink.reporter(t)
			recorder := &telemetry.MemoryRecorder{}
			worker := &BackgroundWorker{services: Services{Diagnostics: reporter, Telemetry: recorder}}
			job := &models.Job{Type: test.kind, MaxAttempts: 1}
			worker.reportWorkerDiagnostic(job, test.err)
			job.Attempts++
			worker.recordTerminalFailure(t.Context(), job, test.err, classifiedJobFailure{})
			reporter.Flush()
			if test.report == "" {
				require.Empty(t, sink.all())
				require.Empty(t, recorder.Exceptions)
			} else {
				require.Len(t, sink.all(), 1)
				require.Equal(t, test.report, sink.all()[0].ErrorCode)
				require.Len(t, recorder.Exceptions, 1)
			}
		})
	}
}

func TestBillingWebhookRetryPolicy(t *testing.T) {
	worker := &BackgroundWorker{}
	job := &models.Job{Type: jobregistry.TypeBillingWebhook}
	missingKey := billing.NewService(nil, "").HandleJob(t.Context(), job.Type, "{}")
	require.True(t, billing.IsConfigurationError(missingKey))
	require.False(t, worker.classifyJobFailure(t.Context(), job, missingKey).retryable)
	pending := worker.classifyJobFailure(t.Context(), job, billing.ErrSubscriptionPending)
	require.True(t, pending.retryable)
	require.GreaterOrEqual(t, pending.retryAfter, time.Minute)
	require.False(t, pending.preserveAttempts, "a missing subscription must not wait forever")
	code, _ := classifyWorkerDiagnostic(billing.ErrSubscriptionPending, job.Type)
	require.Empty(t, code)
	code, _ = classifyWorkerDiagnostic(missingKey, job.Type)
	require.NotEmpty(t, code, "a payment the server cannot process is reported")
}
