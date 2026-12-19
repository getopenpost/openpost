package queue

import (
	"context"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/lifecycle"
	"github.com/openpost/backend/internal/services/publisher"
	"github.com/stretchr/testify/require"
)

func TestFacebookThumbnailRetrySchedule(t *testing.T) {
	db := createTestDB(t)
	insertDueJob(t, db, "thumbnail", "facebook_thumbnail")
	worker := NewWorker(db, "cover-worker", time.Hour, Services{Storage: stubStorage{}})
	worker.executors["facebook_thumbnail"] = func(context.Context, *models.Job) error { return platform.ErrFacebookVideoProcessing }
	for _, delay := range []time.Duration{time.Minute, 2 * time.Minute, 5 * time.Minute, 10 * time.Minute} {
		now := time.Now()
		require.True(t, worker.processNextJobIfAvailable(t.Context()))
		job := loadJob(t, db, "thumbnail")
		require.Equal(t, "pending", job.Status)
		require.WithinDuration(t, now.Add(delay), job.RunAt, 3*time.Second)
		_, err := db.NewUpdate().Model(&job).Set("run_at = ?", now).WherePK().Exec(t.Context())
		require.NoError(t, err)
	}
	require.True(t, worker.processNextJobIfAvailable(t.Context()))
	require.Equal(t, "failed", loadJob(t, db, "thumbnail").Status)
}

func TestFacebookThumbnailRefusalKeepsPublishedVideo(t *testing.T) {
	db := createTestDB(t)
	ctx := t.Context()
	seedTerminalJobPublication(t, db)
	_, err := db.NewUpdate().Model((*models.Publication)(nil)).Set("status = ?", models.PublicationStatusPublished).Where("id = ?", "publication-terminal").Exec(ctx)
	require.NoError(t, err)
	for _, row := range []any{
		&models.SocialAccount{ID: "page", WorkspaceID: "workspace-10", Platform: "facebook", AccountID: "page-1", Slug: "page", AccessTokenEnc: []byte("ciphertext")},
		&models.Rendition{ID: "reel", Platform: "facebook", PublicationID: "publication-terminal", SocialAccountID: "page", ExternalID: "video", Status: models.RenditionStatusPublished},
	} {
		_, err = db.NewInsert().Model(row).Exec(ctx)
		require.NoError(t, err)
	}
	worker := NewWorker(db, "cover-worker", time.Hour, Services{Publisher: publisher.NewService(db, nil)})
	job := &models.Job{ID: "cover", Type: "facebook_thumbnail", MaxAttempts: 5, Status: jobStatusProcessing, LockedBy: worker.workerID, Payload: `{"workspace_id":"workspace-10","publication_id":"publication-terminal","rendition_id":"reel","video_id":"video"}`}
	_, err = db.NewInsert().Model(job).Exec(ctx)
	require.NoError(t, err)
	worker.finishFailedJob(ctx, job, &platform.HTTPError{StatusCode: 403})
	require.Equal(t, jobStatusFailed, loadJob(t, db, "cover").Status)
	var event models.PublicationLifecycleEvent
	require.NoError(t, db.NewSelect().Model(&event).Where("rendition_id = ?", "reel").Scan(ctx))
	require.Equal(t, lifecycle.EventVideoCoverFailed, event.Type)
	var r models.Rendition
	require.NoError(t, db.NewSelect().Model(&r).Where("id = ?", "reel").Scan(ctx))
	require.Equal(t, models.RenditionStatusPublished, r.Status)
	require.Equal(t, "video", r.ExternalID)
}
