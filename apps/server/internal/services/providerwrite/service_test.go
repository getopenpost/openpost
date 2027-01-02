package providerwrite

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type settlementQueries struct {
	started bool
	count   int
	bounded bool
}

func (q *settlementQueries) BeforeQuery(ctx context.Context, _ *bun.QueryEvent) context.Context {
	if q.started {
		q.count++
		deadline, ok := ctx.Deadline()
		if !ok || time.Until(deadline) > 5*time.Second || ctx.Err() != nil {
			q.bounded = false
		}
	}
	return ctx
}

func (*settlementQueries) AfterQuery(context.Context, *bun.QueryEvent) {}

func TestCancelledSendSettlesAcceptanceWithBoundedQueries(t *testing.T) {
	db := newProviderWriteTestDB(t)
	queries := &settlementQueries{bounded: true}
	db.AddQueryHook(queries)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	input := providerWriteTestInput(t, "cancelled-after-send")
	result, err := New(db).Execute(ctx, input, func(_ context.Context, control *Control) (platform.PublishResult, error) {
		require.NoError(t, control.Begin(platform.PublishResult{ProviderState: "create_post", RetrySafety: platform.PublishRetryNever}))
		cancel()
		queries.started = true
		return platform.AcceptedPublishResult("accepted"), nil
	}, nil)
	queries.started = false
	require.NoError(t, err)
	require.Equal(t, "accepted", result.ExternalID)
	require.Equal(t, StatusAccepted, latestProviderWriteAttempt(t, db, input.OperationID).Status)
	require.Positive(t, queries.count)
	require.True(t, queries.bounded, "every settlement query needs a live, bounded context")
}

func TestAcceptedCheckpointPreventsReplayAfterLocalFailure(t *testing.T) {
	db := newProviderWriteTestDB(t)
	service := New(db)
	input := providerWriteTestInput(t, "accepted-once")
	var calls atomic.Int32

	result, err := service.Execute(t.Context(), input, func(_ context.Context, control *Control) (platform.PublishResult, error) {
		calls.Add(1)
		require.NoError(t, control.Begin(platform.PublishResult{ProviderState: "create_post", RetrySafety: platform.PublishRetryNever}))
		accepted := platform.AcceptedPublishResult("external-1")
		require.NoError(t, control.Checkpoint(accepted))
		return accepted, fmt.Errorf("local status update failed after provider acceptance")
	}, nil)
	require.NoError(t, err)
	require.Equal(t, "external-1", result.ExternalID)

	result, err = service.Execute(t.Context(), input, func(context.Context, *Control) (platform.PublishResult, error) {
		calls.Add(1)
		return platform.PublishResult{}, nil
	}, nil)
	require.NoError(t, err)
	require.Equal(t, "external-1", result.ExternalID)
	require.Equal(t, int32(1), calls.Load(), "an accepted external write must never be replayed")
}

func TestAmbiguousWriteIsTerminalWithoutReconciliation(t *testing.T) {
	db := newProviderWriteTestDB(t)
	service := New(db)
	input := providerWriteTestInput(t, "ambiguous")
	var calls atomic.Int32
	send := func(_ context.Context, control *Control) (platform.PublishResult, error) {
		calls.Add(1)
		require.NoError(t, control.Begin(platform.PublishResult{ProviderState: "create_post", RetrySafety: platform.PublishRetryNever}))
		return platform.PublishResult{}, context.DeadlineExceeded
	}

	_, err := service.Execute(t.Context(), input, send, nil)
	require.Error(t, err)
	require.True(t, IsAmbiguous(err))
	_, err = service.Execute(t.Context(), input, send, nil)
	require.Error(t, err)
	require.True(t, IsAmbiguous(err))
	require.Equal(t, int32(1), calls.Load())

	attempt := latestProviderWriteAttempt(t, db, input.OperationID)
	require.Equal(t, StatusAmbiguous, attempt.Status)
	require.Equal(t, string(platform.PublishRetryNever), attempt.RetrySafety)
	require.Empty(t, attempt.SafeErrorCode)
}

func TestAmbiguousThreadsPublishReplaysDiagnosticsWithoutResending(t *testing.T) {
	db := newProviderWriteTestDB(t)
	input := providerWriteTestInput(t, "ambiguous-threads-publish")
	input.Provider, input.TargetKey = "threads", "threads"
	input.PublicationID, input.RenditionID, input.AuthorizationID = "post", "variant", "auth"
	sendCalls := 0
	send := func(_ context.Context, control *Control) (platform.PublishResult, error) {
		sendCalls++
		prepared := platform.PublishResult{ProviderState: platform.MediaItemPublishContainer, RetrySafety: platform.PublishRetryNever}
		require.NoError(t, control.Begin(prepared))
		failure := &platform.MediaItemError{Operation: platform.MediaItemPublishContainer, Err: &platform.HTTPError{
			StatusCode: http.StatusBadGateway, Code: "meta:transient:1", Subcode: "2207052", TraceID: "trace-1",
		}}
		return prepared, fmt.Errorf("threads_publish?access_token=secret: %w", failure)
	}

	_, err := New(db).Execute(t.Context(), input, send, nil)
	require.True(t, IsAmbiguous(err))
	attempt := latestProviderWriteAttempt(t, db, input.OperationID)
	require.Equal(t, StatusAmbiguous, attempt.Status)
	require.Equal(t, &models.ProviderMediaFailure{Operation: "publish_container", TraceID: "trace-1"}, attempt.MediaFailure)

	// The worker stopped after committing the attempt, before recording the publication failure.
	_, err = New(db).Execute(t.Context(), input, send, nil)
	require.Equal(t, 1, sendCalls)
	require.True(t, IsAmbiguous(err))
	require.ErrorIs(t, err, ErrOutcomeAmbiguous)
	_, retryable := IsRetryable(err)
	require.False(t, retryable)
	require.NotContains(t, err.Error(), "secret")
	require.Equal(t, attempt.MediaFailure, MediaFailure(err))
	require.Equal(t, "operation=publish_container subcode=2207052 trace_id=trace-1", platform.ProviderErrorDiagnostic(err))
	var provider *platform.HTTPError
	require.ErrorAs(t, err, &provider)
	require.Equal(t, http.StatusBadGateway, provider.StatusCode)
	require.Equal(t, "meta:transient:1", provider.Code)
}

func TestClassifiedRejectionOverridesPendingCheckpoint(t *testing.T) {
	db := newProviderWriteTestDB(t)
	service := New(db)
	input := providerWriteTestInput(t, "rejected-after-checkpoint")
	pending := platform.PublishResult{
		SubmissionState:   platform.PublishSubmissionPending,
		ProviderState:     "instagram:v1:story_container_create_started",
		ProviderReference: "ig1:u:0:-:-",
		RetrySafety:       platform.PublishRetryReconcileOnly,
		ReconcileAfter:    time.Minute,
	}
	_, err := service.Execute(t.Context(), input, func(_ context.Context, control *Control) (platform.PublishResult, error) {
		require.NoError(t, control.Begin(pending))
		require.NoError(t, control.Checkpoint(pending))
		rejected := pending
		rejected.SubmissionState = platform.PublishSubmissionRejected
		rejected.RetrySafety = platform.PublishRetryNever
		return rejected, &platform.HTTPError{StatusCode: http.StatusBadRequest, Code: "100"}
	}, nil)
	require.Error(t, err)

	attempt := latestProviderWriteAttempt(t, db, input.OperationID)
	require.Equal(t, StatusDefiniteFailure, attempt.Status)
	require.Equal(t, string(platform.PublishSubmissionRejected), attempt.SubmissionState)
	require.Equal(t, "provider_rejected", attempt.SafeErrorClass)
	require.Equal(t, "100", attempt.SafeErrorCode)
	require.Equal(t, http.StatusBadRequest, attempt.ErrorHTTPStatus)
}

func TestTikTokLimitsReceiptRetainsOnlyKnownReasons(t *testing.T) {
	class, code, status := safeError(fmt.Errorf("private provider details: %w", platform.TikTokAudienceUnavailable))
	require.Equal(t, "validation", class)
	require.Equal(t, "tiktok_audience_unavailable", code)
	require.Zero(t, status)
	replayed := storedAttemptError(&models.ProviderWriteAttempt{
		Status: StatusDefiniteFailure, SafeErrorClass: class, SafeErrorCode: code,
	})
	require.ErrorIs(t, replayed, platform.TikTokAudienceUnavailable)

	_, code, _ = safeError(platform.TikTokPublishError("private provider details"))
	require.Empty(t, code)
}

func TestStoredMetaFailureReconstructsCodeAndSubcodeForReplay(t *testing.T) {
	db := newProviderWriteTestDB(t)
	service := New(db)
	input := providerWriteTestInput(t, "stored-meta-subcode")
	input.PublicationID, input.RenditionID, input.AuthorizationID = "post", "variant", "auth"
	input.Provider = "threads"
	pending := platform.PublishResult{
		SubmissionState:   platform.PublishSubmissionPending,
		ProviderState:     "publish",
		ProviderReference: "meta-write-1",
		RetrySafety:       platform.PublishRetryReconcileOnly,
	}
	sendCalls := 0
	send := func(_ context.Context, control *Control) (platform.PublishResult, error) {
		sendCalls++
		require.NoError(t, control.Begin(pending))
		require.NoError(t, control.Checkpoint(pending))
		return pending, nil
	}
	_, err := service.Execute(t.Context(), input, send, nil)
	require.Error(t, err)

	metaFailure := &platform.MediaItemError{Index: 7, Operation: platform.MediaItemCreateContainer, Err: &platform.HTTPError{
		StatusCode: http.StatusBadRequest,
		Code:       "meta:nonexistent:100:33",
		Subcode:    "33",
		TraceID:    "fb-7",
	}}
	_, err = service.Execute(t.Context(), input, send, func(context.Context, string) (platform.PublishResult, error) {
		return platform.ReportedFailureResult(platform.PublishResult{}), metaFailure
	})
	require.Error(t, err)
	attempt := latestProviderWriteAttempt(t, db, input.OperationID)
	require.Equal(t, StatusDefiniteFailure, attempt.Status)
	require.Equal(t, "meta:nonexistent:100:33:subcode:33", attempt.SafeErrorCode)
	var delivery models.ProviderDelivery
	require.NoError(t, db.NewSelect().Model(&delivery).Where("rendition_id = ?", input.RenditionID).Scan(t.Context()))
	require.Equal(t, &models.ProviderMediaFailure{Item: 7, Operation: "create_container", TraceID: "fb-7"}, delivery.MediaFailure)

	_, err = service.Execute(t.Context(), input, func(context.Context, *Control) (platform.PublishResult, error) {
		sendCalls++
		return platform.PublishResult{}, nil
	}, nil)
	var replayed *platform.HTTPError
	require.ErrorAs(t, err, &replayed)
	require.Equal(t, "meta:nonexistent:100:33", replayed.Code)
	require.Equal(t, "33", replayed.Subcode)
	require.Equal(t, "media_item=7 operation=create_container subcode=33 trace_id=fb-7", platform.ProviderErrorDiagnostic(err))
	require.Equal(t, http.StatusBadRequest, replayed.StatusCode)
	require.Equal(t, 1, sendCalls, "a never-retry Meta rejection must not be sent again")
}

func TestSplitStoredProviderErrorCodeLeavesUnboundedOrAmbiguousLegacyValuesOpaque(t *testing.T) {
	for _, value := range []string{
		"legacy:provider:code",
		"meta:subcode:old:subcode:33",
		strings.Repeat("x", 97) + ":subcode:33",
		"meta:nonexistent:100:33:subcode:bad value",
	} {
		code, subcode := splitStoredProviderErrorCode(value)
		require.Equal(t, value, code)
		require.Empty(t, subcode)
	}
}

func TestAcceptedCheckpointSurvivesLaterMeta10033ErrorWithoutReplay(t *testing.T) {
	db := newProviderWriteTestDB(t)
	service := New(db)
	input := providerWriteTestInput(t, "accepted-meta-error")
	var calls atomic.Int32
	result, err := service.Execute(t.Context(), input, func(_ context.Context, control *Control) (platform.PublishResult, error) {
		calls.Add(1)
		require.NoError(t, control.Begin(platform.PublishResult{ProviderState: "publish", RetrySafety: platform.PublishRetryNever}))
		accepted := platform.AcceptedPublishResult("external-accepted")
		require.NoError(t, control.Checkpoint(accepted))
		return accepted, &platform.HTTPError{StatusCode: http.StatusBadRequest, Code: "meta:nonexistent:100:33", Subcode: "33"}
	}, nil)
	require.NoError(t, err)
	require.Equal(t, "external-accepted", result.ExternalID)

	result, err = service.Execute(t.Context(), input, func(context.Context, *Control) (platform.PublishResult, error) {
		calls.Add(1)
		return platform.PublishResult{}, nil
	}, nil)
	require.NoError(t, err)
	require.Equal(t, "external-accepted", result.ExternalID)
	require.Equal(t, int32(1), calls.Load())
	require.Equal(t, StatusAccepted, latestProviderWriteAttempt(t, db, input.OperationID).Status)
}

func TestAcceptedWriteWithoutNativeIDFailsAmbiguousForManualResolution(t *testing.T) {
	db := newProviderWriteTestDB(t)
	service := New(db)
	input := providerWriteTestInput(t, "accepted-without-id")

	var calls atomic.Int32
	send := func(_ context.Context, control *Control) (platform.PublishResult, error) {
		calls.Add(1)
		require.NoError(t, control.Begin(platform.PublishResult{ProviderState: "create_post", RetrySafety: platform.PublishRetryNever}))
		accepted := platform.AcceptedPublishResult("")
		require.NoError(t, control.Checkpoint(accepted))
		return accepted, nil
	}
	_, err := service.Execute(t.Context(), input, send, nil)
	require.Error(t, err)
	require.True(t, IsAmbiguous(err), "expected a terminal ambiguous error, got %v", err)
	require.Equal(t, int32(1), calls.Load())

	attempt := latestProviderWriteAttempt(t, db, input.OperationID)
	require.Equal(t, StatusAmbiguous, attempt.Status)
	require.Equal(t, string(platform.PublishRetryNever), attempt.RetrySafety)
	require.Equal(t, DeliveryManualResolution, deliveryState(attempt))
	require.Equal(t, RecoveryManualResolution, DeliveryRecoveryAction(models.ProviderDelivery{
		State: DeliveryManualResolution, RetrySafety: attempt.RetrySafety,
	}))

	_, err = service.Execute(t.Context(), input, send, nil)
	require.Error(t, err)
	require.True(t, IsAmbiguous(err), "an id-less acceptance must never be replayed, got %v", err)
	require.Equal(t, int32(1), calls.Load(), "an id-less acceptance must never be replayed")
}

func TestAcceptedWriteWithoutIDButWithReferenceStaysAccepted(t *testing.T) {
	db := newProviderWriteTestDB(t)
	service := New(db)
	input := providerWriteTestInput(t, "accepted-with-reference")

	result, err := service.Execute(t.Context(), input, func(_ context.Context, control *Control) (platform.PublishResult, error) {
		require.NoError(t, control.Begin(platform.PublishResult{ProviderState: "publish", RetrySafety: platform.PublishRetryNever}))
		accepted := platform.AcceptedPublishResult("")
		accepted.ProviderReference = "instagram:container-1"
		require.NoError(t, control.Checkpoint(accepted))
		return accepted, nil
	}, nil)
	require.NoError(t, err)
	require.Equal(t, platform.PublishSubmissionAccepted, result.SubmissionState)

	attempt := latestProviderWriteAttempt(t, db, input.OperationID)
	require.Equal(t, StatusAccepted, attempt.Status)
}

func TestOperationFingerprintCannotChangeAfterAnAttemptExists(t *testing.T) {
	db := newProviderWriteTestDB(t)
	service := New(db)
	input := providerWriteTestInput(t, "immutable-fingerprint")
	_, err := service.Execute(t.Context(), input, func(_ context.Context, control *Control) (platform.PublishResult, error) {
		require.NoError(t, control.Begin(platform.PublishResult{ProviderState: "create_post", RetrySafety: platform.PublishRetryNever}))
		return platform.AcceptedPublishResult("external-1"), nil
	}, nil)
	require.NoError(t, err)

	changed := input
	changed.PayloadFingerprint = "sha256:changed"
	_, err = service.Execute(t.Context(), changed, func(context.Context, *Control) (platform.PublishResult, error) {
		t.Fatal("a changed operation must not reach the provider")
		return platform.PublishResult{}, nil
	}, nil)
	require.ErrorIs(t, err, ErrOperationChanged)
}

func TestConcurrentExecutionEntersTheFenceOnce(t *testing.T) {
	db := newProviderWriteTestDB(t)
	service := New(db)
	input := providerWriteTestInput(t, "concurrent")
	started := make(chan struct{})
	release := make(chan struct{})
	firstDone := make(chan error, 1)
	var calls atomic.Int32

	go func() {
		_, err := service.Execute(context.Background(), input, func(_ context.Context, control *Control) (platform.PublishResult, error) {
			calls.Add(1)
			if err := control.Begin(platform.PublishResult{ProviderState: "create_post", RetrySafety: platform.PublishRetryNever}); err != nil {
				return platform.PublishResult{}, err
			}
			close(started)
			<-release
			return platform.AcceptedPublishResult("external-1"), nil
		}, nil)
		firstDone <- err
	}()
	<-started

	_, err := service.Execute(t.Context(), input, func(context.Context, *Control) (platform.PublishResult, error) {
		calls.Add(1)
		return platform.PublishResult{}, nil
	}, nil)
	require.Error(t, err)
	require.True(t, IsAmbiguous(err))
	close(release)
	require.NoError(t, <-firstDone)
	require.Equal(t, int32(1), calls.Load())
}

func TestStaleWorkerAttemptBecomesAmbiguousBeforeJobRecovery(t *testing.T) {
	db := newProviderWriteTestDB(t)
	service := New(db)
	now := time.Now().UTC()
	require.NoError(t, func() error {
		_, err := db.NewInsert().Model(&models.Job{
			ID: "job-stale", Type: "publish_publication", Status: "processing",
			Payload: `{}`, LockedAt: now.Add(-20 * time.Minute), RunAt: now,
		}).Exec(t.Context())
		return err
	}())
	input := providerWriteTestInput(t, "stale")
	input.JobID = "job-stale"
	input.PublicationID, input.RenditionID, input.AuthorizationID = "post", "variant", "auth"
	sends := 0
	send := func(ctx context.Context, control *Control) (platform.PublishResult, error) {
		sends++
		require.NoError(t, control.Begin(platform.PublishResult{ProviderState: "create_post", RetrySafety: platform.PublishRetryNever}))
		count, err := service.MarkStaleJobAttempts(ctx, now.Add(-15*time.Minute))
		require.NoError(t, err)
		require.Equal(t, int64(1), count)
		// The response is lost after recovery has marked the in-flight write.
		return platform.PublishResult{}, context.DeadlineExceeded
	}
	_, err := service.Execute(t.Context(), input, send, nil)
	require.ErrorIs(t, err, ErrOutcomeAmbiguous)
	require.ErrorIs(t, err, context.DeadlineExceeded)
	_, err = New(db).Execute(t.Context(), input, send, nil)
	require.ErrorIs(t, err, ErrOutcomeAmbiguous)
	require.Equal(t, 1, sends)
	stored := latestProviderWriteAttempt(t, db, input.OperationID)
	require.Equal(t, StatusAmbiguous, stored.Status)
	require.Equal(t, "worker_interrupted", stored.SafeErrorClass)
	var delivery models.ProviderDelivery
	require.NoError(t, db.NewSelect().Model(&delivery).Where("rendition_id = ?", input.RenditionID).Scan(t.Context()))
	require.Equal(t, stored.ID, delivery.CurrentAttemptID)
	require.Equal(t, DeliveryManualResolution, delivery.State)
}

func newProviderWriteTestDB(t *testing.T) *bun.DB {
	t.Helper()
	return testdb.NewNoFK(t)
}

func providerWriteTestInput(t *testing.T, operationID string) Input {
	t.Helper()
	fingerprint, err := Fingerprint("test", map[string]string{"content": "never persisted"})
	require.NoError(t, err)
	return Input{
		OperationID: operationID, WorkspaceID: "workspace-1",
		SocialAccountID: "account-1", TargetKey: "x", Provider: "x",
		Operation: "publish", PayloadFingerprint: fingerprint,
	}
}

func latestProviderWriteAttempt(t *testing.T, db *bun.DB, operationID string) models.ProviderWriteAttempt {
	t.Helper()
	var attempt models.ProviderWriteAttempt
	require.NoError(t, db.NewSelect().Model(&attempt).
		Where("operation_id = ?", operationID).
		Order("attempt_number DESC").Limit(1).Scan(t.Context()))
	return attempt
}

func TestTikTokInboxReceiptRetainsUserActionAcrossReconciliation(t *testing.T) {
	service := New(newProviderWriteTestDB(t))
	input := providerWriteTestInput(t, "tiktok-inbox")
	input.Provider = "tiktok"
	pending := platform.PublishResult{SubmissionState: platform.PublishSubmissionPending, ProviderState: "inbox_delivered", ProviderReference: "receipt-1", RetrySafety: platform.PublishRetryReconcileOnly, ReconcileAfter: 15 * time.Minute}
	_, err := service.Execute(t.Context(), input, func(_ context.Context, control *Control) (platform.PublishResult, error) {
		require.NoError(t, control.Begin(pending))
		return pending, nil
	}, nil)
	var outcome *OutcomeError
	require.ErrorAs(t, err, &outcome)
	require.Equal(t, "inbox_delivered", outcome.ProviderState)
	attempt := latestProviderWriteAttempt(t, service.db, input.OperationID)
	require.Equal(t, DeliveryAwaitingUser, deliveryState(attempt))
	_, updateErr := service.db.NewUpdate().Model((*models.ProviderWriteAttempt)(nil)).Set("reconcile_after = ?", time.Now().UTC().Add(-time.Minute)).Where("operation_id = ?", input.OperationID).Exec(t.Context())
	require.NoError(t, updateErr)
	result, err := service.Execute(t.Context(), input, func(context.Context, *Control) (platform.PublishResult, error) {
		t.Fatal("inbox upload must not be repeated")
		return platform.PublishResult{}, nil
	}, func(_ context.Context, reference string) (platform.PublishResult, error) {
		require.Equal(t, "receipt-1", reference)
		return platform.AcceptedPublishResult("741234"), nil
	})
	require.NoError(t, err)
	require.Equal(t, "741234", result.ExternalID)
	require.Equal(t, DeliveryLive, deliveryState(latestProviderWriteAttempt(t, service.db, input.OperationID)))
}

func TestProviderWriteFenceAcceptsHeartbeatButRejectsAReclaimedLease(t *testing.T) {
	for _, reclaimed := range []bool{false, true} {
		t.Run(fmt.Sprint(reclaimed), func(t *testing.T) {
			db := newProviderWriteTestDB(t)
			input := providerWriteTestInput(t, "lease")
			input.JobID = "lease-job"
			started := time.Now().UTC().Add(-6 * time.Minute)
			_, err := db.NewInsert().Model(&models.Job{ID: input.JobID, Type: "publish_publication", Status: "processing", LockedAt: started, LockedBy: "worker", LeaseGeneration: 1}).Exec(t.Context())
			require.NoError(t, err)
			ctx := WithJobExecution(t.Context(), input.JobID, 0, started, 1)
			generation := 1
			if reclaimed {
				generation = 2
			}
			_, err = db.NewUpdate().Model((*models.Job)(nil)).Set("locked_at=?", time.Now().UTC()).Set("lease_generation=?", generation).Where("id=?", input.JobID).Exec(t.Context())
			require.NoError(t, err)
			calls := 0
			_, err = New(db).Execute(ctx, input, func(_ context.Context, control *Control) (platform.PublishResult, error) {
				if err := control.Begin(platform.PublishResult{RetrySafety: platform.PublishRetryNever}); err != nil {
					return platform.PublishResult{}, err
				}
				calls++
				return platform.AcceptedPublishResult("native-id"), nil
			}, nil)
			if reclaimed {
				require.Error(t, err)
				require.Zero(t, calls)
			} else {
				require.NoError(t, err)
				require.Equal(t, 1, calls)
			}
		})
	}
}

// A worker can be paused while it waits for the network, for so long that another
// one takes over its job. Its old answer must not replace what that one saved,
// unless the post is live.
func TestAWorkerThatLostItsJobRecordsOnlyALivePost(t *testing.T) {
	older := platform.PublishResult{SubmissionState: platform.PublishSubmissionPending, ProviderReference: "older", RetrySafety: platform.PublishRetryReconcileOnly}
	refusal := &platform.HTTPError{StatusCode: http.StatusBadRequest}
	const (
		takenOver = `UPDATE jobs SET lease_generation = 2; UPDATE provider_write_attempts SET provider_reference = 'newer'`
		gone      = `DELETE FROM jobs`
	)
	for name, tc := range map[string]struct {
		meanwhile         string
		answer            func(*Control) (platform.PublishResult, error)
		status, reference string
	}{
		"refused": {takenOver, func(*Control) (platform.PublishResult, error) {
			return platform.RefusedResult(older), refusal
		}, StatusSending, "newer"},
		"never sent": {takenOver, func(*Control) (platform.PublishResult, error) {
			return platform.NotSentResult(older), platform.NotSent(errors.New("the run has ended"))
		}, StatusSending, "newer"},
		"still pending": {takenOver, func(*Control) (platform.PublishResult, error) {
			return older, nil
		}, StatusSending, "newer"},
		"one step further": {takenOver, func(control *Control) (platform.PublishResult, error) {
			return older, control.Checkpoint(older)
		}, StatusSending, "newer"},
		"no answer": {takenOver, func(*Control) (platform.PublishResult, error) {
			return platform.PublishResult{}, errors.New("connection reset")
		}, StatusSending, "newer"},
		"live": {takenOver, func(*Control) (platform.PublishResult, error) {
			return platform.AcceptedPublishResult("live-post"), nil
		}, StatusAccepted, "newer"},
		"refused, and nobody took over": {"", func(*Control) (platform.PublishResult, error) {
			return platform.RefusedResult(older), refusal
		}, StatusDefiniteFailure, ""},
		"refused, and its job is gone": {gone, func(*Control) (platform.PublishResult, error) {
			return platform.RefusedResult(older), refusal
		}, StatusDefiniteFailure, ""},
	} {
		t.Run(name, func(t *testing.T) {
			db := newProviderWriteTestDB(t)
			input := providerWriteTestInput(t, "taken-over")
			input.JobID = "paused-job"
			started := time.Now().UTC().Add(-16 * time.Minute)
			_, err := db.NewInsert().Model(&models.Job{ID: input.JobID, Type: "publish_publication", Status: "processing", LockedAt: started, LockedBy: "worker", LeaseGeneration: 1}).Exec(t.Context())
			require.NoError(t, err)

			_, err = New(db).Execute(WithJobExecution(t.Context(), input.JobID, 0, started, 1), input, func(_ context.Context, control *Control) (platform.PublishResult, error) {
				require.NoError(t, control.Begin(platform.PublishResult{RetrySafety: platform.PublishRetryNever}))
				if tc.meanwhile != "" {
					_, err := db.NewRaw(tc.meanwhile).Exec(t.Context())
					require.NoError(t, err)
				}
				return tc.answer(control)
			}, nil)
			attempt := latestProviderWriteAttempt(t, db, input.OperationID)
			require.Equal(t, tc.status, attempt.Status)
			require.Equal(t, tc.reference, attempt.ProviderReference)
			if tc.status == StatusAccepted {
				require.NoError(t, err)
				require.Equal(t, "live-post", attempt.ExternalID)
				return
			}
			require.Error(t, err)
			require.Equal(t, tc.status == StatusSending, errors.Is(err, ErrSuperseded))
		})
	}
}

// The newer worker may have found nothing at the network and called the write
// off, right before the call of the late one arrived there.
func TestALivePostReplacesARefusalOfItsWrite(t *testing.T) {
	const calledOff = `UPDATE provider_write_attempts SET status = 'definite_failure', submission_state = 'not_sent', retry_safety = 'safe', completed_at = now()`
	prepared := platform.PublishResult{SubmissionState: platform.PublishSubmissionPending, ProviderReference: "container-1", RetrySafety: platform.PublishRetryReconcileOnly}
	for _, continued := range []bool{false, true} {
		for _, saved := range []bool{false, true} {
			t.Run(fmt.Sprintf("continued %t, saved at once %t", continued, saved), func(t *testing.T) {
				db := newProviderWriteTestDB(t)
				input := providerWriteTestInput(t, "called-off")
				late := func(control *Control) platform.PublishResult {
					_, err := db.NewRaw(calledOff).Exec(t.Context())
					require.NoError(t, err)
					if saved {
						require.NoError(t, control.Checkpoint(platform.AcceptedPublishResult("live-post")))
					}
					return platform.AcceptedPublishResult("live-post")
				}
				send := func(_ context.Context, control *Control) (platform.PublishResult, error) {
					require.NoError(t, control.Begin(prepared))
					if continued {
						return prepared, nil
					}
					return late(control), nil
				}
				result, err := New(db).Execute(t.Context(), input, send, nil)
				if continued {
					_, pending := IsPending(err)
					require.True(t, pending)
					result, err = New(db).Execute(t.Context(), input, send, nil, func(_ context.Context, control *Control, _ string) (platform.PublishResult, error) {
						return late(control), nil
					})
				}
				require.NoError(t, err)
				require.Equal(t, "live-post", result.ExternalID)
				attempt := latestProviderWriteAttempt(t, db, input.OperationID)
				require.Equal(t, StatusAccepted, attempt.Status)
				require.Equal(t, "live-post", attempt.ExternalID)
				require.Equal(t, 1, attempt.AttemptNumber)
			})
		}
	}
}

func TestGuardedWriteRejectsNativeCancellationBeforeDispatch(t *testing.T) {
	db := newProviderWriteTestDB(t)
	input := providerWriteTestInput(t, "native-cancelled")
	calls := 0
	_, err := New(db).Execute(t.Context(), input, func(_ context.Context, control *Control) (platform.PublishResult, error) {
		err := control.BeginGuarded(platform.PublishResult{RetrySafety: platform.PublishRetryNever}, func(_ context.Context, _ bun.Tx) error {
			// The owning service checks current native state within the write fence.
			return fmt.Errorf("automatic reply stopped before sending")
		})
		if err != nil {
			return platform.PublishResult{}, err
		}
		calls++
		return platform.AcceptedPublishResult("should-not-send"), nil
	}, nil)
	require.ErrorContains(t, err, "stopped before sending")
	require.Zero(t, calls)
	require.NotEqual(t, StatusSending, latestProviderWriteAttempt(t, db, input.OperationID).Status)
}

func TestConfirmedSendSurvivesConcurrentStaleRecoveryMarker(t *testing.T) {
	db := newProviderWriteTestDB(t)
	service := New(db)
	now := time.Now().UTC()
	_, err := db.NewInsert().Model(&models.Job{
		ID: "job-slow", Type: "publish_publication", Status: "processing",
		Payload: `{}`, LockedAt: now.Add(-20 * time.Minute), RunAt: now,
	}).Exec(t.Context())
	require.NoError(t, err)
	input := providerWriteTestInput(t, "slow-send")
	input.JobID = "job-slow"

	result, err := service.Execute(t.Context(), input, func(_ context.Context, control *Control) (platform.PublishResult, error) {
		require.NoError(t, control.Begin(platform.PublishResult{ProviderState: "create_post", RetrySafety: platform.PublishRetryNever}))
		// Stale recovery runs while the provider request is still in flight.
		marked, markErr := service.MarkStaleJobAttempts(t.Context(), now.Add(-15*time.Minute))
		require.NoError(t, markErr)
		require.Equal(t, int64(1), marked)
		return platform.AcceptedPublishResult("live-post-1"), nil
	}, nil)
	require.NoError(t, err)
	require.Equal(t, "live-post-1", result.ExternalID)
	stored := latestProviderWriteAttempt(t, db, input.OperationID)
	require.Equal(t, StatusAccepted, stored.Status)
	require.Equal(t, "live-post-1", stored.ExternalID)
}

func TestFenceLoserLeavesTheOwnersInFlightAttemptUntouched(t *testing.T) {
	db := newProviderWriteTestDB(t)
	service := New(db)
	input := providerWriteTestInput(t, "fence-loser")
	_, err := service.Execute(t.Context(), input, func(_ context.Context, control *Control) (platform.PublishResult, error) {
		// Another caller holding the same prepared attempt enters the fence first.
		owner := &Control{service: service, attempt: &models.ProviderWriteAttempt{ID: control.attempt.ID, JobID: control.attempt.JobID}, ctx: t.Context()}
		require.NoError(t, owner.Begin(platform.PublishResult{ProviderState: "create_post", RetrySafety: platform.PublishRetryNever}))
		if beginErr := control.Begin(platform.PublishResult{ProviderState: "create_post", RetrySafety: platform.PublishRetryNever}); beginErr != nil {
			return platform.PublishResult{}, beginErr
		}
		return platform.AcceptedPublishResult("duplicate"), nil
	}, nil)
	require.ErrorIs(t, err, ErrWriteInProgress)
	stored := latestProviderWriteAttempt(t, db, input.OperationID)
	require.Equal(t, StatusSending, stored.Status, "the owner's send must stay in flight")
	require.Equal(t, string(platform.PublishSubmissionUnknown), stored.SubmissionState)
}

func TestCreateNextAttemptReportsNonConflictInsertFailure(t *testing.T) {
	db := newProviderWriteTestDB(t)
	service := New(db)
	input := providerWriteTestInput(t, "insert-failure")
	_, err := service.Execute(t.Context(), input, func(context.Context, *Control) (platform.PublishResult, error) {
		return platform.PublishResult{}, fmt.Errorf("adapter failed before sending")
	}, nil)
	require.Error(t, err)
	require.Equal(t, StatusDefiniteFailure, latestProviderWriteAttempt(t, db, input.OperationID).Status)

	// A check violation is an insert failure that is not a concurrent claim
	// of the same attempt number.
	invalid := input
	invalid.PayloadFingerprint = "not-a-fingerprint"
	next, err := service.createNextAttempt(t.Context(), invalid, 2, time.Time{})
	require.ErrorContains(t, err, "provider_write_attempts_payload_fingerprint_check")
	require.Nil(t, next)
	require.Equal(t, 1, latestProviderWriteAttempt(t, db, input.OperationID).AttemptNumber)
}

func TestPreSendFailureWithoutFenceLeavesOwnersInFlightAttemptUntouched(t *testing.T) {
	db := newProviderWriteTestDB(t)
	service := New(db)
	input := providerWriteTestInput(t, "pre-send-failure-owner-sending")
	_, err := service.Execute(t.Context(), input, func(_ context.Context, control *Control) (platform.PublishResult, error) {
		owner := &Control{service: service, attempt: &models.ProviderWriteAttempt{ID: control.attempt.ID, JobID: control.attempt.JobID}, ctx: t.Context()}
		require.NoError(t, owner.Begin(platform.PublishResult{ProviderState: "create_post", RetrySafety: platform.PublishRetrySafe}))
		// Non-owner fails readiness before calling Begin.
		return platform.PublishResult{}, fmt.Errorf("account readiness check failed")
	}, nil)
	require.ErrorContains(t, err, "account readiness check failed")
	stored := latestProviderWriteAttempt(t, db, input.OperationID)
	require.Equal(t, StatusSending, stored.Status, "non-owner pre-send failure must not overwrite owner's sending attempt")
	require.Equal(t, string(platform.PublishRetrySafe), stored.RetrySafety)
}
