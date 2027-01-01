package queue

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/publicationauth"
	"github.com/openpost/backend/internal/services/publisher"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func seedCrashedPublishingJob(t *testing.T, db *bun.DB, attempts int) string {
	t.Helper()
	ctx := t.Context()
	now := time.Now().UTC().Truncate(time.Second)
	_, err := db.NewInsert().Model(&models.SocialAccount{
		ID: "account-crash", WorkspaceID: "workspace-1", Platform: "x", AccountID: "x-crash",
		AccessTokenEnc: []byte("ciphertext"), IsActive: true,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Publication{
		ID: "publication-crash", WorkspaceID: "workspace-1", CreatedByID: "user-1",
		SourceText: "Launch", SourceContent: "Launch", Status: models.PublicationStatusPublishing,
		ScheduledAt: now, CreatedAt: now, UpdatedAt: now,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Rendition{
		ID: "rendition-crash", PublicationID: "publication-crash", SocialAccountID: "account-crash",
		Platform: "x", TargetKey: "x", Profile: models.ContentProfileShortText, Body: "Launch",
		Status: models.RenditionStatusPublishing, CreatedAt: now, UpdatedAt: now,
	}).Exec(ctx)
	require.NoError(t, err)
	batchID, receipts, err := publicationauth.CreateBatch(ctx, db, publicationauth.BatchInput{
		PublicationID: "publication-crash", Actor: workspaceaccess.ActorFacts{Origin: publicationauth.OriginLegacy, UserID: "user-1"},
		Action: publicationauth.ActionPublish, PolicyMode: publicationauth.PolicyImmediate, ConfirmedAt: now,
		Targets: []publicationauth.JobTarget{{JobID: "job-crash", RunAt: now}},
	})
	require.NoError(t, err)
	payload, err := json.Marshal(map[string]string{
		"publication_id": "publication-crash", "authorization_batch_id": batchID,
		"authorization_scheduled_at": now.Format(time.RFC3339Nano),
	})
	require.NoError(t, err)
	// The worker died one heartbeat after the stale window began.
	_, err = db.NewInsert().Model(&models.Job{
		ID: "job-crash", Type: jobregistry.TypePublishPublication, ScopeID: "publication-crash",
		Payload: string(payload), Status: jobStatusProcessing, RunAt: now, Attempts: attempts, MaxAttempts: 3,
		LockedAt: time.Now().UTC().Add(-jobregistry.StaleProcessingAge - time.Minute), LockedBy: "dead-worker", LeaseGeneration: 1,
	}).Exec(ctx)
	require.NoError(t, err)
	require.Len(t, receipts, 1)
	return receipts[0].ID
}

func TestMaintenanceRecoversCrashedPublishingJob(t *testing.T) {
	t.Parallel()
	db := createTestDB(t)
	seedCrashedPublishingJob(t, db, 0)
	ctx := t.Context()
	job := loadJob(t, db, "job-crash")
	_, err := db.NewInsert().Model(&models.Job{
		ID: "job-live", Type: jobregistry.TypePublishPublication, ScopeID: "publication-crash",
		Payload: job.Payload, Status: jobStatusProcessing, RunAt: job.RunAt, MaxAttempts: 3,
		LockedAt: time.Now().UTC().Add(-jobregistry.StaleProcessingAge + time.Minute), LockedBy: "live-worker", LeaseGeneration: 1,
	}).Exec(ctx)
	require.NoError(t, err)

	NewWorker(db, "maintenance", time.Hour, Services{Storage: stubStorage{}}).recoverStaleJobs(ctx)

	crashed := loadJob(t, db, "job-crash")
	require.Equal(t, jobStatusPending, crashed.Status)
	require.Empty(t, crashed.LockedBy)
	require.Equal(t, 1, crashed.Attempts)
	require.Contains(t, crashed.LastError, "worker stopped")
	var rendition models.Rendition
	require.NoError(t, db.NewSelect().Model(&rendition).Where("id = ?", "rendition-crash").Scan(ctx))
	require.Equal(t, models.RenditionStatusScheduled, rendition.Status, "the interrupted destination is scheduled again")
	live := loadJob(t, db, "job-live")
	require.Equal(t, jobStatusProcessing, live.Status, "a lease renewed inside the window stays with its owner")
	require.Equal(t, "live-worker", live.LockedBy)
	require.Zero(t, live.Attempts)
}

func TestLostWorkersSettleInterruptedPublishWithoutResending(t *testing.T) {
	t.Parallel()
	db := createTestDB(t)
	ctx := t.Context()
	authorization := seedCrashedPublishingJob(t, db, 2)
	_, err := db.NewInsert().Model(&models.WorkspaceMember{
		WorkspaceID: "workspace-1", UserID: "user-1", Role: models.WorkspaceRoleAdmin,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.ProviderWriteAttempt{
		ID: "attempt", JobID: "job-crash", AuthorizationID: authorization,
		OperationID: "authorization:" + authorization + ":publish", AttemptNumber: 1,
		PublicationID: "publication-crash", RenditionID: "rendition-crash",
		WorkspaceID: "workspace-1", SocialAccountID: "account-crash", TargetKey: "x", Provider: "x", Operation: "publish",
		PayloadFingerprint: "sha256:payload", Status: "sending", SubmissionState: "unknown", RetrySafety: "never",
	}).Exec(ctx)
	require.NoError(t, err)
	service := publisher.NewService(db, nil)
	service.SetNotificationService(notifications.NewService(db))
	w := NewWorker(db, "publish", time.Hour, Services{Publisher: service, Storage: stubStorage{}})
	w.executors[jobregistry.ExecutePublishPublication] = func(context.Context, *models.Job) error {
		t.Error("exhausted publish ran again")
		return nil
	}
	w.recoverStaleJobs(ctx)
	var writes []models.ProviderWriteAttempt
	require.NoError(t, db.NewSelect().Model(&writes).Scan(ctx))
	require.Len(t, writes, 1)
	require.Equal(t, "ambiguous", writes[0].Status)
	require.True(t, w.processNextJobIfAvailable(ctx))
	job := loadJob(t, db, "job-crash")
	require.Equal(t, jobStatusFailed, job.Status)
	require.Equal(t, 3, job.Attempts)
	require.Contains(t, job.LastError, "worker stopped")
	var rendition models.Rendition
	require.NoError(t, db.NewSelect().Model(&rendition).Where("id = ?", "rendition-crash").Scan(ctx))
	require.Equal(t, "ambiguous_provider_write", rendition.ErrorCode)
	require.Contains(t, rendition.ErrorMessage, "may already be live")
	require.False(t, rendition.ErrorRetryable)
	var notices []models.UserNotification
	require.NoError(t, db.NewSelect().Model(&notices).Scan(ctx))
	require.Len(t, notices, 1)
	require.Equal(t, "user-1", notices[0].UserID)
	require.Equal(t, "Check your post on X", notices[0].Title, "it may be live, so nothing calls it failed")
	require.Contains(t, notices[0].Body, "may already be live")
	require.Contains(t, notices[0].PayloadJSON, "publication-crash")
}

// A worker can die in a job whose destinations already belong to newer jobs,
// or in one that was never authorized. Neither may fail what another job is
// still going to deliver.
func TestRecoveryLeavesDestinationsOfOtherJobsAlone(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct{ name, payload, status string }{
		{"superseded", "", jobStatusCompleted},
		{"never authorized", `{"publication_id":"publication-crash","authorization_batch_id":"missing","authorization_scheduled_at":"2026-01-01T00:00:00Z"}`, jobStatusFailed},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			db := createTestDB(t)
			ctx := t.Context()
			now := time.Now().UTC().Truncate(time.Second)
			insert := func(model any) {
				t.Helper()
				_, err := db.NewInsert().Model(model).Exec(ctx)
				require.NoError(t, err)
			}
			insert(&models.SocialAccount{ID: "account-crash", WorkspaceID: "workspace-1", Platform: "x", AccountID: "x-crash", AccessTokenEnc: []byte("ciphertext"), IsActive: true})
			insert(&models.Publication{ID: "publication-crash", WorkspaceID: "workspace-1", CreatedByID: "user-1", SourceText: "Launch", SourceContent: "Launch", Status: models.PublicationStatusScheduled, ScheduledAt: now})
			insert(&models.Rendition{ID: "rendition-crash", PublicationID: "publication-crash", SocialAccountID: "account-crash", Platform: "x", Profile: models.ContentProfileShortText, Body: "Launch", Status: models.RenditionStatusScheduled})
			authorize := func(jobID string, at time.Time) string {
				t.Helper()
				batchID, _, err := publicationauth.CreateBatch(ctx, db, publicationauth.BatchInput{
					PublicationID: "publication-crash", Actor: workspaceaccess.ActorFacts{Origin: publicationauth.OriginLegacy, UserID: "user-1"},
					Action: publicationauth.ActionPublish, PolicyMode: publicationauth.PolicyImmediate, ConfirmedAt: at,
					Targets: []publicationauth.JobTarget{{JobID: jobID, RenditionID: "rendition-crash", RunAt: now}},
				})
				require.NoError(t, err)
				encoded, err := json.Marshal(map[string]string{
					"publication_id": "publication-crash", "authorization_batch_id": batchID, "authorization_scheduled_at": now.Format(time.RFC3339Nano),
				})
				require.NoError(t, err)
				return string(encoded)
			}
			payload := tc.payload
			if payload == "" {
				payload = authorize("job-crash", now.Add(-time.Minute))
			}
			insert(&models.Job{
				ID: "job-crash", Type: jobregistry.TypePublishPublication, ScopeID: "publication-crash", Payload: payload,
				Status: jobStatusProcessing, RunAt: now, MaxAttempts: 3,
				LockedAt: time.Now().UTC().Add(-jobregistry.StaleProcessingAge - time.Minute), LockedBy: "dead-worker", LeaseGeneration: 1,
			})
			insert(&models.Job{
				ID: "job-owner", Type: jobregistry.TypePublishPublication, ScopeID: "publication-crash", Payload: authorize("job-owner", now),
				Status: jobStatusPending, RunAt: now.Add(time.Hour), MaxAttempts: 3,
			})

			NewWorker(db, "maintenance", time.Hour, Services{Storage: stubStorage{}}).recoverStaleJobs(ctx)

			require.Equal(t, tc.status, loadJob(t, db, "job-crash").Status)
			var rendition models.Rendition
			require.NoError(t, db.NewSelect().Model(&rendition).Where("id = ?", "rendition-crash").Scan(ctx))
			require.Equal(t, models.RenditionStatusScheduled, rendition.Status)
			require.Equal(t, jobStatusPending, loadJob(t, db, "job-owner").Status)
		})
	}
}
