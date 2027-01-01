package publisher

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/publicationauth"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type pendingPublisherAdapter struct {
	*fakePublisherAdapter
	checks    int
	published bool
}

func (p *pendingPublisherAdapter) Publish(_ context.Context, _, _ string, req *platform.PublishRequest) (platform.PublishResult, error) {
	p.publishCalls++
	result := stillProcessing("processing", time.Minute)
	return result, req.BeginWrite(result)
}

func (p *pendingPublisherAdapter) ReconcilePublish(context.Context, string, string, string) (platform.PublishResult, error) {
	p.checks++
	if p.published {
		return platform.AcceptedPublishResult("external-1"), nil
	}
	return stillProcessing("processing", time.Minute), nil
}

func stillProcessing(state string, checkAfter time.Duration) platform.PublishResult {
	return platform.PublishResult{SubmissionState: platform.PublishSubmissionPending, ProviderState: state, ProviderReference: "receipt-1", RetrySafety: platform.PublishRetryReconcileOnly, ReconcileAfter: checkAfter}
}

// destinationNetwork answers each account in its own way and counts what each
// one was asked to do. An account without an answer publishes at once.
type destinationNetwork struct {
	*fakePublisherAdapter
	mu      sync.Mutex
	answers map[string]func() (platform.PublishResult, error)
	done    map[string]bool
	sent    map[string]int
}

func newDestinationNetwork() *destinationNetwork {
	return &destinationNetwork{
		fakePublisherAdapter: &fakePublisherAdapter{},
		answers:              map[string]func() (platform.PublishResult, error){}, done: map[string]bool{}, sent: map[string]int{},
	}
}

func (n *destinationNetwork) Publish(_ context.Context, _, accountID string, req *platform.PublishRequest) (platform.PublishResult, error) {
	n.mu.Lock()
	n.sent[accountID]++
	answer := n.answers[accountID]
	n.mu.Unlock()
	if answer == nil {
		answer = func() (platform.PublishResult, error) {
			return platform.AcceptedPublishResult("external-" + accountID), nil
		}
	}
	if err := req.BeginWrite(platform.PublishResult{ProviderState: "sending", RetrySafety: platform.PublishRetryNever}); err != nil {
		return platform.PublishResult{}, err
	}
	result, err := answer()
	if err != nil {
		return result, err
	}
	return result, req.Checkpoint(result)
}

func (n *destinationNetwork) ReconcilePublish(_ context.Context, _, accountID, _ string) (platform.PublishResult, error) {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.done[accountID] {
		return platform.AcceptedPublishResult("external-" + accountID), nil
	}
	return n.answers[accountID]()
}

// newDestinationServer prepares one post for accounts x-account, account-2 and
// so on. The destinations are rendition-1, rendition-2 and so on.
func newDestinationServer(t *testing.T, network *destinationNetwork, destinations int) *publisherLifecycleTestServer {
	t.Helper()
	srv := newPublisherLifecycleTestServer(t, network)
	ctx := t.Context()
	var account models.SocialAccount
	require.NoError(t, srv.db.NewSelect().Model(&account).Where("id = ?", "account-1").Scan(ctx))
	for index := 2; index <= destinations; index++ {
		id := fmt.Sprintf("account-%d", index)
		account.ID, account.AccountID, account.Slug = id, id, id
		_, err := srv.db.NewInsert().Model(&account).Exec(ctx)
		require.NoError(t, err)
		_, err = srv.db.NewInsert().Model(&models.Rendition{
			ID: fmt.Sprintf("rendition-%d", index), PublicationID: "publication-1", SocialAccountID: id, Position: index,
			Platform: "x", Profile: models.ContentProfileShortText, Body: "Launch update",
		}).Exec(ctx)
		require.NoError(t, err)
	}
	_, err := srv.db.NewUpdate().Model((*models.Rendition)(nil)).Set("status = ?", models.RenditionStatusScheduled).Where("1 = 1").Exec(ctx)
	require.NoError(t, err)
	_, err = srv.db.NewUpdate().Model((*models.Publication)(nil)).Set("status = ?", models.PublicationStatusScheduled).Where("1 = 1").Exec(ctx)
	require.NoError(t, err)
	return srv
}

// queue stores one due job per target under one authorization and returns the
// job IDs. The target "" is the whole post, the way older releases queued it.
func (s *publisherLifecycleTestServer) queue(t *testing.T, renditionIDs ...string) []string {
	t.Helper()
	ctx, batchID, runAt := t.Context(), uuid.NewString(), time.Now().UTC().Add(-time.Second).Truncate(time.Microsecond)
	jobIDs := make([]string, 0, len(renditionIDs))
	targets := make([]publicationauth.JobTarget, 0, len(renditionIDs))
	for _, renditionID := range renditionIDs {
		payload := map[string]string{
			"publication_id": "publication-1", "authorization_batch_id": batchID,
			"authorization_scheduled_at": runAt.Format(time.RFC3339Nano), "readiness_intent": "production",
		}
		if renditionID != "" {
			payload["rendition_id"] = renditionID
		}
		encoded, err := json.Marshal(payload)
		require.NoError(t, err)
		job := models.Job{ID: uuid.NewString(), Type: "publish_publication", ScopeID: "publication-1", DedupeKey: batchID + renditionID, Payload: string(encoded), RunAt: runAt, Status: "pending", MaxAttempts: 3}
		_, err = s.db.NewInsert().Model(&job).Exec(ctx)
		require.NoError(t, err)
		jobIDs = append(jobIDs, job.ID)
		targets = append(targets, publicationauth.JobTarget{JobID: job.ID, RenditionID: renditionID, RunAt: runAt})
	}
	_, _, err := publicationauth.CreateBatch(ctx, s.db, publicationauth.BatchInput{
		BatchID: batchID, PublicationID: "publication-1", Actor: workspaceaccess.ActorFacts{Origin: publicationauth.OriginLegacy, UserID: "user-1"},
		Action: publicationauth.ActionPublish, PolicyMode: publicationauth.PolicyScheduled, ConfirmedAt: runAt, Targets: targets,
	})
	require.NoError(t, err)
	return jobIDs
}

// run executes a job once and stores its end the way a worker does.
func (s *publisherLifecycleTestServer) run(t *testing.T, jobID string) error {
	t.Helper()
	ctx, payload := s.claimJob(t, jobID)
	return s.finish(t, jobID, payload, s.service.HandlePublishPublicationJob(ctx, payload))
}

func (s *publisherLifecycleTestServer) finish(t *testing.T, jobID, payload string, result error) error {
	t.Helper()
	var again *RetryableError
	switch {
	case errors.As(result, &again):
		s.store(t, jobID, "pending", time.Now().UTC().Add(again.Failure.RetryAfter))
	case result != nil:
		s.giveUp(t, jobID, payload, result)
	default:
		s.store(t, jobID, "completed", time.Now().UTC())
	}
	return result
}

// giveUp ends a job that will not run again.
func (s *publisherLifecycleTestServer) giveUp(t *testing.T, jobID, payload string, cause error) {
	t.Helper()
	s.store(t, jobID, "failed", time.Now().UTC())
	require.NoError(t, s.db.RunInTx(t.Context(), nil, func(ctx context.Context, tx bun.Tx) error {
		return s.service.SettleEndedJob(ctx, tx, jobID, "publish_publication", payload, cause)
	}))
}

func (s *publisherLifecycleTestServer) store(t *testing.T, jobID, status string, runAt time.Time) {
	t.Helper()
	_, err := s.db.NewUpdate().Model((*models.Job)(nil)).Set("status = ?, run_at = ?", status, runAt).Where("id = ?", jobID).Exec(t.Context())
	require.NoError(t, err)
}

func (s *publisherLifecycleTestServer) pendingJobs(t *testing.T) []models.Job {
	t.Helper()
	var jobs []models.Job
	require.NoError(t, s.db.NewSelect().Model(&jobs).Where("type = 'publish_publication' AND status = 'pending'").OrderExpr("payload ->> 'rendition_id' ASC NULLS LAST").Scan(t.Context()))
	return jobs
}

func (s *publisherLifecycleTestServer) requirePostStatus(t *testing.T, want string) {
	t.Helper()
	var status string
	require.NoError(t, s.db.NewSelect().Model((*models.Publication)(nil)).Column("status").Where("id = ?", "publication-1").Scan(t.Context(), &status))
	require.Equal(t, want, status)
}

// waitOver moves every stored check and retry of the post into the past.
func (s *publisherLifecycleTestServer) waitOver(t *testing.T) {
	t.Helper()
	past := time.Now().UTC().Add(-time.Second)
	_, err := s.db.NewUpdate().Model((*models.ProviderWriteAttempt)(nil)).Set("reconcile_after = ?", past).Where("reconcile_after IS NOT NULL").Exec(t.Context())
	require.NoError(t, err)
	_, err = s.db.NewUpdate().Model((*models.Rendition)(nil)).Set("error_retry_at = ?", past).Where("error_retry_at IS NOT NULL").Exec(t.Context())
	require.NoError(t, err)
}

func (s *publisherLifecycleTestServer) notices(t *testing.T) []models.UserNotification {
	t.Helper()
	var rows []models.UserNotification
	require.NoError(t, s.db.NewSelect().Model(&rows).Where("user_id = ?", "user-1").Order("created_at ASC").Scan(t.Context()))
	return rows
}

func TestSharedJobFromAnOlderReleaseGivesEachDestinationItsOwnJob(t *testing.T) {
	t.Parallel()
	network := newDestinationNetwork()
	srv := newDestinationServer(t, network, 3)
	shared := srv.queue(t, "")[0]

	ctx, payload := srv.claimJob(t, shared)
	_, err := srv.service.splitSharedJob(ctx, publishPayload(t, payload))
	require.NoError(t, err)
	require.Len(t, srv.pendingJobs(t), 2)

	// The worker stopped right after the split. Whatever runs the job next,
	// this release or an older one, finds a job for a single destination.
	_, payload = srv.claimJob(t, shared)
	require.Equal(t, "rendition-1", publishPayload(t, payload).RenditionID)
	require.NoError(t, srv.run(t, shared))
	require.Equal(t, map[string]int{"x-account": 1}, network.sent)
	jobs := srv.pendingJobs(t)
	require.Len(t, jobs, 2, "a destination is handed out once")

	for _, job := range jobs {
		srv.requirePostStatus(t, models.PublicationStatusPublishing)
		require.NoError(t, srv.run(t, job.ID))
	}
	require.Equal(t, map[string]int{"x-account": 1, "account-2": 1, "account-3": 1}, network.sent)
	srv.requirePostStatus(t, models.PublicationStatusPublished)
}

func publishPayload(t *testing.T, encoded string) publishJobPayload {
	t.Helper()
	var payload publishJobPayload
	require.NoError(t, json.Unmarshal([]byte(encoded), &payload))
	return payload
}

func TestSharedJobKeepsTheDestinationsTheirProvidersHold(t *testing.T) {
	t.Parallel()
	for _, held := range []int{1, 2} {
		t.Run(fmt.Sprintf("%d held", held), func(t *testing.T) {
			t.Parallel()
			network := newDestinationNetwork()
			srv := newDestinationServer(t, network, 3)
			shared := srv.queue(t, "")[0]
			// The older release sent these destinations before the update.
			accounts := []string{"account-2", "account-3"}[:held]
			ctx, encoded := srv.claimJob(t, shared)
			for index, account := range accounts {
				wait := time.Duration(index+1) * time.Minute
				network.answers[account] = func() (platform.PublishResult, error) { return stillProcessing("processing", wait), nil }
				payload := publishPayload(t, encoded)
				payload.RenditionID = fmt.Sprintf("rendition-%d", index+2)
				require.Error(t, srv.service.publishDestination(ctx, payload))
			}

			var again *RetryableError
			require.ErrorAs(t, srv.run(t, shared), &again)
			require.True(t, again.Failure.AwaitsProvider(), "a check must not use up the job's attempts")
			require.InDelta(t, time.Minute, again.Failure.RetryAfter, float64(10*time.Second), "the job wakes for its earliest destination")
			for _, job := range srv.pendingJobs(t) {
				if job.ID != shared {
					require.NoError(t, srv.run(t, job.ID), "an unsent destination no longer waits")
				}
			}

			for _, account := range accounts {
				network.done[account] = true
				srv.waitOver(t)
				err := srv.run(t, shared)
				require.Equal(t, account != accounts[held-1], err != nil)
			}
			require.Equal(t, map[string]int{"x-account": 1, "account-2": 1, "account-3": 1}, network.sent, "nothing is sent twice")
			srv.requirePostStatus(t, models.PublicationStatusPublished)
		})
	}
}

func TestDestinationsFinishingTogetherReportThePostOnce(t *testing.T) {
	t.Parallel()
	network := newDestinationNetwork()
	network.answers["x-account"] = func() (platform.PublishResult, error) {
		return platform.PublishResult{}, &platform.HTTPError{StatusCode: 400, Code: "meta:100"}
	}
	const destinations = 5
	srv := newDestinationServer(t, network, destinations)
	srv.service.SetNotificationService(notifications.NewService(srv.db))
	jobIDs := srv.queue(t, "rendition-1", "rendition-2", "rendition-3", "rendition-4", "rendition-5")
	contexts, payloads := make([]context.Context, destinations), make([]string, destinations)
	for index, jobID := range jobIDs {
		contexts[index], payloads[index] = srv.claimJob(t, jobID)
	}
	results := make([]error, destinations)
	var group sync.WaitGroup
	for index := range jobIDs {
		group.Go(func() { results[index] = srv.service.HandlePublishPublicationJob(contexts[index], payloads[index]) })
	}
	group.Wait()
	for _, err := range results {
		require.NoError(t, err)
	}
	srv.requirePostStatus(t, models.PublicationStatusFailed)
	notices := srv.notices(t)
	require.Len(t, notices, 1, "the author hears about the post once")
	require.Contains(t, notices[0].PayloadJSON, "account-5", "the notice covers the whole post")
}

func TestFailureNoticeWaitsForTheRestOfThePost(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, state string
		waits       bool
	}{
		{"provider still processing", "processing", true},
		// The author may take weeks to finish a TikTok post by hand.
		{"waiting in the TikTok inbox", "inbox_delivered", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			network := newDestinationNetwork()
			network.answers["x-account"] = func() (platform.PublishResult, error) {
				return platform.PublishResult{}, &platform.HTTPError{StatusCode: 400, Code: "meta:100"}
			}
			network.answers["account-2"] = func() (platform.PublishResult, error) { return stillProcessing(tc.state, time.Minute), nil }
			srv := newDestinationServer(t, network, 3)
			srv.service.SetNotificationService(notifications.NewService(srv.db))
			jobIDs := srv.queue(t, "rendition-1", "rendition-2", "rendition-3")

			require.NoError(t, srv.run(t, jobIDs[0]))
			srv.requirePostStatus(t, models.PublicationStatusPublishing)
			require.Error(t, srv.run(t, jobIDs[1]))
			require.Empty(t, srv.notices(t), "another destination is about to be sent")
			require.NoError(t, srv.run(t, jobIDs[2]))
			require.Equal(t, tc.waits, len(srv.notices(t)) == 0)

			network.done["account-2"] = true
			srv.waitOver(t)
			require.NoError(t, srv.run(t, jobIDs[1]))
			srv.requirePostStatus(t, models.PublicationStatusFailed)
			require.Len(t, srv.notices(t), 1, "one failure is announced once")
		})
	}
}

func TestUnsendableDestinationFailsWhileItsSiblingPublishes(t *testing.T) {
	t.Parallel()
	network := newDestinationNetwork()
	network.answers["x-account"] = func() (platform.PublishResult, error) { return stillProcessing("processing", time.Minute), nil }
	srv := newDestinationServer(t, network, 2)
	jobIDs := srv.queue(t, "rendition-1", "rendition-2")
	require.Error(t, srv.run(t, jobIDs[0]))
	_, err := srv.db.NewUpdate().Model((*models.Rendition)(nil)).Set("body = ?", "changed after confirmation").Where("id = ?", "rendition-2").Exec(t.Context())
	require.NoError(t, err)

	require.ErrorIs(t, srv.run(t, jobIDs[1]), publicationauth.ErrReceiptMismatch)

	var renditions []models.Rendition
	require.NoError(t, srv.db.NewSelect().Model(&renditions).Order("id").Scan(t.Context()))
	require.Equal(t, models.RenditionStatusPublishing, renditions[0].Status)
	require.Equal(t, models.RenditionStatusFailed, renditions[1].Status, "it must not stay scheduled without a job")
	srv.requirePostStatus(t, models.PublicationStatusPublishing)
	require.Zero(t, network.sent["account-2"])
}

func TestAuthorHearsAboutAFailureWhenNoAttemptFollows(t *testing.T) {
	t.Parallel()
	network := newDestinationNetwork()
	network.answers["x-account"] = func() (platform.PublishResult, error) {
		return platform.PublishResult{}, &platform.HTTPError{StatusCode: 429, RetryAfter: time.Minute}
	}
	srv := newDestinationServer(t, network, 2)
	srv.service.SetNotificationService(notifications.NewService(srv.db))
	jobIDs := srv.queue(t, "rendition-1", "rendition-2")

	require.Error(t, srv.run(t, jobIDs[0]))
	require.NoError(t, srv.run(t, jobIDs[1]))
	require.Empty(t, srv.notices(t), "OpenPost still tries the first destination again")

	giveUp := func(jobID string) {
		ctx, payload := srv.claimJob(t, jobID)
		srv.giveUp(t, jobID, payload, srv.service.HandlePublishPublicationJob(ctx, payload))
	}
	giveUp(jobIDs[0])
	require.Len(t, srv.notices(t), 1)
	srv.requirePostStatus(t, models.PublicationStatusFailed)

	// The author sends it again and it fails again.
	giveUp(srv.queue(t, "rendition-1")[0])
	require.Len(t, srv.notices(t), 2, "a new send has its own result")
}

func TestCancelledDeliveryKeepsItsOutcome(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name    string
		sent    bool
		retries bool
	}{
		{"before the send", false, true},
		{"during the send", true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			network := newDestinationNetwork()
			srv := newDestinationServer(t, network, 1)
			jobID := srv.queue(t, "rendition-1")[0]
			ctx, payload := srv.claimJob(t, jobID)
			ctx, cancel := context.WithCancel(ctx)
			defer cancel()
			network.answers["x-account"] = func() (platform.PublishResult, error) {
				cancel()
				return platform.PublishResult{}, ctx.Err()
			}
			if !tc.sent {
				_, err := srv.service.preflightPublicationAuthorization(ctx, publishPayload(t, payload))
				require.NoError(t, err)
				cancel()
				var publication models.Publication
				var rendition models.Rendition
				require.NoError(t, srv.db.NewSelect().Model(&publication).Where("id = ?", "publication-1").Scan(t.Context()))
				require.NoError(t, srv.db.NewSelect().Model(&rendition).Where("id = ?", "rendition-1").Scan(t.Context()))
				var receipt models.PublicationAuthorization
				require.NoError(t, srv.db.NewSelect().Model(&receipt).Where("job_id = ?", jobID).Scan(t.Context()))
				require.Error(t, srv.service.deliverRendition(ctx, &publication, &rendition, &receipt))
			} else {
				require.Error(t, srv.service.HandlePublishPublicationJob(ctx, payload))
			}

			var rendition models.Rendition
			require.NoError(t, srv.db.NewSelect().Model(&rendition).Where("id = ?", "rendition-1").Scan(t.Context()))
			require.Equal(t, models.RenditionStatusFailed, rendition.Status, "it must not stay publishing without a job")
			require.Equal(t, tc.retries, rendition.ErrorRetryable, rendition.ErrorMessage)
		})
	}
}

// The last word on a destination decides whether its author sends it again.
func TestEndedJobSaysWhatMayBeLive(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, code, submission string
		mayBeLive              bool
	}{
		{"nothing was sent", "", "", false},
		{"the provider never confirmed", "", "pending", true},
		{"the confirmation was never saved", codeFinalizationPending, "accepted", true},
		{"the rest of a thread was refused", "", "accepted", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			network := newDestinationNetwork()
			network.answers["x-account"] = func() (platform.PublishResult, error) { return stillProcessing("processing", time.Minute), nil }
			srv := newDestinationServer(t, network, 1)
			jobID := srv.queue(t, "rendition-1")[0]
			ctx, payload := srv.claimJob(t, jobID)
			if tc.submission != "" {
				require.Error(t, srv.service.HandlePublishPublicationJob(ctx, payload))
				if tc.submission == "accepted" {
					_, err := srv.db.NewUpdate().Model((*models.ProviderWriteAttempt)(nil)).Set("status = 'accepted', submission_state = 'accepted'").Where("job_id = ?", jobID).Exec(ctx)
					require.NoError(t, err)
				}
			}
			_, err := srv.db.NewUpdate().Model((*models.Rendition)(nil)).
				Set("status = 'failed', error_retryable = TRUE, error_kind = ?, error_code = ?", FailureRateLimited, tc.code).Where("id = ?", "rendition-1").Exec(ctx)
			require.NoError(t, err)

			srv.giveUp(t, jobID, payload, errors.New("ended"))

			var rendition models.Rendition
			require.NoError(t, srv.db.NewSelect().Model(&rendition).Where("id = ?", "rendition-1").Scan(t.Context()))
			require.Equal(t, models.RenditionStatusFailed, rendition.Status)
			require.False(t, rendition.ErrorRetryable)
			if tc.mayBeLive {
				require.Contains(t, rendition.ErrorMessage, "may already be live")
			} else {
				require.Contains(t, rendition.ErrorMessage, "kept limiting")
			}
		})
	}
}

// Request handlers lock the organization before a post. A worker that did it
// the other way around would deadlock with them.
func TestPostWritesLockTheOrganizationFirst(t *testing.T) {
	t.Parallel()
	network := newDestinationNetwork()
	srv := newDestinationServer(t, network, 1)
	srv.service.SetNotificationService(notifications.NewService(srv.db))
	jobID := srv.queue(t, "rendition-1")[0]
	ctx, payload := srv.claimJob(t, jobID)
	for name, write := range map[string]func() error{
		"finalize": func() error {
			return srv.service.finalizePublication(ctx, &models.Publication{ID: "publication-1", WorkspaceID: "ws-1", CreatedByID: "user-1"})
		},
		"settle": func() error {
			return srv.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
				if err := srv.service.LockEndedJob(ctx, tx, "publish_publication", payload); err != nil {
					return err
				}
				return srv.service.SettleEndedJob(ctx, tx, jobID, "publish_publication", payload, errors.New("ended"))
			})
		},
	} {
		handler, err := srv.db.BeginTx(t.Context(), nil)
		require.NoError(t, err)
		require.NoError(t, organizationguard.LockWorkspace(t.Context(), handler, "ws-1"))
		done := make(chan error, 1)
		go func() { done <- write() }()
		require.Never(t, func() bool { return len(done) > 0 }, 200*time.Millisecond, 20*time.Millisecond, name)
		_, err = handler.ExecContext(t.Context(), "SELECT id FROM publications WHERE id = 'publication-1' FOR UPDATE NOWAIT")
		require.NoError(t, err, "%s holds the post while it waits for the organization", name)
		require.NoError(t, handler.Commit())
		require.NoError(t, <-done, name)
	}
}
