package publisher

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"testing"
	"time"

	"github.com/openpost/backend/internal/deliveryfailure"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/services/publicationauth"
	"github.com/openpost/backend/internal/services/usage"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/stretchr/testify/require"
)

const (
	replyJobID = "reply-job"
	replyRunID = "follow-up-run"
)

// answeringAdapter counts what really goes out and answers it.
type answeringAdapter struct {
	fakePublisherAdapter
	safety platform.PublishResult
	answer func(sent int) (platform.PublishResult, error)
	sent   int
}

func (a *answeringAdapter) Publish(_ context.Context, _, _ string, req *platform.PublishRequest) (platform.PublishResult, error) {
	if err := req.BeginWrite(a.safety); err != nil {
		return platform.PublishResult{}, err
	}
	a.sent++
	return a.answer(a.sent)
}

// queueReply stores a follow-up under the published post the way the API does.
func (s *publisherLifecycleTestServer) queueReply(t *testing.T, runID string) {
	t.Helper()
	ctx := t.Context()
	runAt := time.Now().UTC().Truncate(time.Microsecond)
	_, err := s.db.NewUpdate().Model((*models.Rendition)(nil)).
		Set("status = ?", models.RenditionStatusPublished).Set("external_id = 'live-post'").
		Where("id = ?", "rendition-1").Exec(ctx)
	require.NoError(t, err)
	payload := map[string]any{
		"publication_id": "publication-1", "rendition_id": "rendition-1", "action": publicationauth.ActionReply, "body": "More detail",
		"authorization_batch_id": "reply-batch", "authorization_scheduled_at": runAt.Format(time.RFC3339Nano),
	}
	if runID != "" {
		payload["workflow_run_id"] = runID
		_, err = s.db.NewRaw(`INSERT INTO workflow_runs(id,workflow_id,workspace_id,workflow_name,workflow_revision,mode,state,definition_json,authority_json,source_json,remaining_json,created_at,updated_at)
			VALUES(?,'follow-up','ws-1','Follow up',1,'live','waiting','{}','{}','{}','[]',now(),now())`, runID).Exec(ctx)
		require.NoError(t, err)
	}
	raw, err := json.Marshal(payload)
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.Job{ID: replyJobID, Type: "publish_publication", ScopeID: "publication-1", Payload: string(raw), RunAt: runAt, Status: "pending"}).Exec(ctx)
	require.NoError(t, err)
	_, _, err = publicationauth.CreateExplicit(ctx, s.db, publicationauth.ExplicitInput{
		BatchInput: publicationauth.BatchInput{
			BatchID: "reply-batch", PublicationID: "publication-1", Action: publicationauth.ActionReply,
			Actor:      workspaceaccess.ActorFacts{Origin: publicationauth.OriginWorker, UserID: "user-1"},
			PolicyMode: publicationauth.PolicyReplyImmediate, ConfirmedAt: runAt,
		},
		RenditionID: "rendition-1", JobID: replyJobID, RunAt: runAt, Content: "More detail",
		Settings: map[string]any{"parent_id": "", "settings": map[string]any(nil)},
	})
	require.NoError(t, err)
}

func (s *publisherLifecycleTestServer) sendReply(t *testing.T) error {
	t.Helper()
	ctx, payload := s.claimJob(t, replyJobID)
	return s.service.HandlePublishPublicationJob(ctx, payload)
}

func (s *publisherLifecycleTestServer) endRun(t *testing.T, state string) {
	t.Helper()
	_, err := s.db.NewRaw(`UPDATE workflow_runs SET state = ? WHERE id = ?`, state, replyRunID).Exec(t.Context())
	require.NoError(t, err)
}

// A reply that is being sent cannot be taken back. If the network does not take
// it then, the next attempt comes after the run has ended and sends nothing.
func TestAnEndedRunSendsNoReply(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		runID, state string
		sent         int
	}{
		"cancelled":             {replyRunID, "cancelled", 1},
		"failed":                {replyRunID, "failed", 1},
		"still waiting":         {replyRunID, "waiting", 2},
		"not from a workflow":   {"", "", 2},
		"its workflow is going": {replyRunID, "running", 2},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			adapter := &answeringAdapter{}
			srv := newPublisherLifecycleTestServer(t, adapter)
			srv.queueReply(t, tc.runID)
			adapter.answer = func(sent int) (platform.PublishResult, error) {
				if sent > 1 {
					return platform.AcceptedPublishResult("reply-1"), nil
				}
				if tc.runID != "" {
					srv.endRun(t, tc.state)
				}
				return platform.PublishResult{}, &platform.HTTPError{StatusCode: http.StatusTooManyRequests}
			}
			require.True(t, deliveryfailure.Classify(srv.sendReply(t)).Retryable)

			err := srv.sendReply(t)
			require.Equal(t, tc.sent, adapter.sent)
			if tc.sent == 2 {
				require.NoError(t, err)
				return
			}
			failure := deliveryfailure.Classify(err)
			require.Equal(t, "workflow_run_ended", failure.Code)
			require.False(t, failure.Retryable, "the job ends here")
			require.Equal(t, "The workflow run ended before this reply was sent.", failure.Message)
		})
	}
}

// Repeating a write with its key is safe for the network, but it could still be
// the one that goes out.
func TestAnEndedRunDoesNotRepeatAnUnconfirmedReply(t *testing.T) {
	t.Parallel()
	adapter := &answeringAdapter{safety: platform.PublishResult{RetrySafety: platform.PublishRetryIdempotent, IdempotencyTTL: time.Hour}}
	srv := newPublisherLifecycleTestServer(t, adapter)
	srv.queueReply(t, replyRunID)
	adapter.answer = func(int) (platform.PublishResult, error) {
		srv.endRun(t, "cancelled")
		return platform.PublishResult{}, errors.New("connection reset")
	}
	require.True(t, deliveryfailure.Classify(srv.sendReply(t)).Retryable)

	require.False(t, deliveryfailure.Classify(srv.sendReply(t)).Retryable)
	require.Equal(t, 1, adapter.sent)
	var statuses []string
	require.NoError(t, srv.db.NewSelect().Model((*models.ProviderWriteAttempt)(nil)).Column("status").Where("job_id = ?", replyJobID).Scan(t.Context(), &statuses))
	require.Contains(t, statuses, providerwrite.StatusAmbiguous, "the first one may still be live")
}

func TestAReplyThatIsNotSentCostsNothing(t *testing.T) {
	t.Parallel()
	adapter := &answeringAdapter{}
	srv := newPublisherLifecycleTestServer(t, adapter)
	require.NoError(t, srv.service.usage.SetProviderCostPolicy(usage.NewXProviderCostPolicy(1_000_000, 15_000, 200_000)))
	srv.queueReply(t, replyRunID)
	srv.endRun(t, "cancelled")

	require.Equal(t, "workflow_run_ended", deliveryfailure.Classify(srv.sendReply(t)).Code)
	require.Zero(t, adapter.sent)
	reserved, err := srv.db.NewSelect().Model((*models.ProviderUsageReservation)(nil)).Count(t.Context())
	require.NoError(t, err)
	require.Zero(t, reserved, "nothing was sent, so nothing stays reserved for the month")
}

// continuingAdapter prepares a reply first and sends it in a later call, also in
// a later run of its job.
type continuingAdapter struct{ *answeringAdapter }

func (a *continuingAdapter) ResumePublish(_ context.Context, _, _ string, req *platform.PublishRequest, reference string) (platform.PublishResult, error) {
	pending, err := req.MaySend(preparedReply(reference))
	if err != nil {
		return pending, err
	}
	a.sent++
	return a.answer(a.sent)
}

func preparedReply(reference string) platform.PublishResult {
	return platform.PublishResult{SubmissionState: platform.PublishSubmissionPending, ProviderReference: reference, RetrySafety: platform.PublishRetryReconcileOnly}
}

func TestAnEndedRunLeavesAPreparedReplyUnsent(t *testing.T) {
	t.Parallel()
	for state, sent := range map[string]int{"cancelled": 1, "failed": 1, "waiting": 2} {
		t.Run(state, func(t *testing.T) {
			t.Parallel()
			adapter := &continuingAdapter{&answeringAdapter{}}
			srv := newPublisherLifecycleTestServer(t, adapter)
			srv.queueReply(t, replyRunID)
			adapter.answer = func(sent int) (platform.PublishResult, error) {
				if sent > 1 {
					return platform.AcceptedPublishResult("reply-1"), nil
				}
				srv.endRun(t, state)
				return preparedReply("container-1"), nil
			}
			_, pending := providerwrite.IsPending(srv.sendReply(t))
			require.True(t, pending)
			srv.makeReplyDue(t)

			err := srv.sendReply(t)
			require.Equal(t, sent, adapter.sent)
			var attempt models.ProviderWriteAttempt
			require.NoError(t, srv.db.NewSelect().Model(&attempt).Where("job_id = ?", replyJobID).Scan(t.Context()))
			if sent == 2 {
				require.NoError(t, err)
				require.Equal(t, providerwrite.StatusAccepted, attempt.Status)
				return
			}
			failure := deliveryfailure.Classify(err)
			require.Equal(t, "workflow_run_ended", failure.Code)
			require.False(t, failure.Retryable, "the job ends here")
			require.Equal(t, providerwrite.StatusDefiniteFailure, attempt.Status, "a retry of the run may send its own")
		})
	}
}

// makeReplyDue lets the next look happen now instead of after its delay.
func (s *publisherLifecycleTestServer) makeReplyDue(t *testing.T) {
	t.Helper()
	_, err := s.db.NewUpdate().Model((*models.ProviderWriteAttempt)(nil)).Set("reconcile_after = NULL").Where("job_id = ?", replyJobID).Exec(t.Context())
	require.NoError(t, err)
}

type lookedUpAdapter struct {
	*answeringAdapter
	lookedUp int
}

func (a *lookedUpAdapter) ReconcilePublish(context.Context, string, string, string) (platform.PublishResult, error) {
	a.lookedUp++
	return platform.AcceptedPublishResult("reply-1"), nil
}

func TestAnEndedRunStillLearnsWhatBecameOfItsReply(t *testing.T) {
	t.Parallel()
	adapter := &lookedUpAdapter{answeringAdapter: &answeringAdapter{}}
	srv := newPublisherLifecycleTestServer(t, adapter)
	srv.queueReply(t, replyRunID)
	adapter.answer = func(int) (platform.PublishResult, error) {
		srv.endRun(t, "cancelled")
		return preparedReply("upload-1"), nil
	}
	_, pending := providerwrite.IsPending(srv.sendReply(t))
	require.True(t, pending)
	srv.makeReplyDue(t)

	require.NoError(t, srv.sendReply(t))
	require.Equal(t, 1, adapter.lookedUp)
	require.Equal(t, 1, adapter.sent)
}

// The delivery of a destination is about its post. A reply in its place would
// make a live post look refused, and open the reply instead of the post.
func TestAReplyNeverTakesThePlaceOfItsPost(t *testing.T) {
	t.Parallel()
	for name, reply := range map[string]func() (platform.PublishResult, error){
		"sent": func() (platform.PublishResult, error) { return platform.AcceptedPublishResult("reply-1"), nil },
		"refused": func() (platform.PublishResult, error) {
			return platform.PublishResult{}, &platform.HTTPError{StatusCode: http.StatusBadRequest}
		},
		"unconfirmed": func() (platform.PublishResult, error) {
			return platform.PublishResult{}, errors.New("connection reset")
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			adapter := &answeringAdapter{answer: func(sent int) (platform.PublishResult, error) {
				if sent == 1 {
					return platform.AcceptedPublishResult("live-post"), nil
				}
				return reply()
			}}
			srv := newPublisherLifecycleTestServer(t, adapter)
			require.NoError(t, srv.publishPublication(t))
			delivery := func() models.ProviderDelivery {
				var stored models.ProviderDelivery
				require.NoError(t, srv.db.NewSelect().Model(&stored).Where("rendition_id = ?", "rendition-1").Scan(t.Context()))
				return stored
			}
			post := delivery()
			require.Equal(t, providerwrite.DeliveryLive, post.State)
			require.Equal(t, "live-post", post.ExternalID)

			srv.queueReply(t, "")
			_ = srv.sendReply(t)
			require.Equal(t, 2, adapter.sent)
			require.Equal(t, post, delivery())
		})
	}
}
