package queue

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/publicationauth"
	"github.com/stretchr/testify/require"
)

func TestMaintenanceRecoversCrashedPublishingJob(t *testing.T) {
	t.Parallel()
	db := createTestDB(t)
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
		Platform: "x", Profile: models.ContentProfileShortText, Body: "Launch",
		Status: models.RenditionStatusPublishing, CreatedAt: now, UpdatedAt: now,
	}).Exec(ctx)
	require.NoError(t, err)
	batchID, _, err := publicationauth.CreateBatch(ctx, db, publicationauth.BatchInput{
		PublicationID: "publication-crash", Actor: publicationauth.Actor{Origin: publicationauth.OriginLegacy, UserID: "user-1"},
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
		Payload: string(payload), Status: jobStatusProcessing, RunAt: now, MaxAttempts: 3,
		LockedAt: time.Now().UTC().Add(-jobregistry.StaleProcessingAge - time.Minute), LockedBy: "dead-worker", LeaseGeneration: 1,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Job{
		ID: "job-live", Type: jobregistry.TypePublishPublication, ScopeID: "publication-crash",
		Payload: string(payload), Status: jobStatusProcessing, RunAt: now, MaxAttempts: 3,
		LockedAt: time.Now().UTC().Add(-jobregistry.StaleProcessingAge + time.Minute), LockedBy: "live-worker", LeaseGeneration: 1,
	}).Exec(ctx)
	require.NoError(t, err)

	NewWorker(db, "maintenance", time.Hour, Services{Storage: stubStorage{}}).recoverStaleJobs(ctx)

	crashed := loadJob(t, db, "job-crash")
	require.Equal(t, jobStatusPending, crashed.Status)
	require.Empty(t, crashed.LockedBy)
	require.Equal(t, 0, crashed.Attempts, "recovery does not spend a retry")
	var rendition models.Rendition
	require.NoError(t, db.NewSelect().Model(&rendition).Where("id = ?", "rendition-crash").Scan(ctx))
	require.Equal(t, models.RenditionStatusScheduled, rendition.Status, "the interrupted destination is scheduled again")
	live := loadJob(t, db, "job-live")
	require.Equal(t, jobStatusProcessing, live.Status, "a lease renewed inside the window stays with its owner")
	require.Equal(t, "live-worker", live.LockedBy)
}
