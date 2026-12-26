package medialifecycle

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/stretchr/testify/require"
)

func TestFailedPostWithPendingAutomaticRetryProtectsMedia(t *testing.T) {
	t.Parallel()
	db := newVideoProjectLifecycleTestDB(t)
	ctx := t.Context()
	now := time.Now().UTC()

	_, err := db.NewInsert().Model(&models.SocialAccount{
		ID: "acc-retry", WorkspaceID: "workspace", Slug: "acc-retry", Platform: "youtube",
		AccountID: "ext-retry", AccessTokenEnc: []byte{}, CreatedAt: now,
	}).Exec(ctx)
	require.NoError(t, err)

	old := now.Add(-(TemporaryIdleAge + 24*time.Hour))
	_, err = db.NewInsert().Model(&[]models.MediaAttachment{
		{ID: "retry-video", WorkspaceID: "workspace", FilePath: "retry.mp4", MimeType: "video/mp4", FileHash: "h-rv", AssetKind: "library", RetentionClass: RetentionTemporary, CreatedAt: old, LastUsedAt: old},
		{ID: "retry-cover", WorkspaceID: "workspace", FilePath: "retry-cover.png", MimeType: "image/png", FileHash: "h-rc", AssetKind: "library", RetentionClass: RetentionTemporary, CreatedAt: old, LastUsedAt: old},
		{ID: "job-retry-video", WorkspaceID: "workspace", FilePath: "job-retry.mp4", MimeType: "video/mp4", FileHash: "h-jrv", AssetKind: "library", RetentionClass: RetentionTemporary, CreatedAt: old, LastUsedAt: old},
	}).Exec(ctx)
	require.NoError(t, err)

	_, err = db.NewInsert().Model(&[]models.Publication{
		{ID: "pub-retryable", WorkspaceID: "workspace", CreatedByID: "user", Title: "Retryable", Status: models.PublicationStatusFailed},
		{ID: "pub-pending-job", WorkspaceID: "workspace", CreatedByID: "user", Title: "Pending job", Status: models.PublicationStatusFailed},
	}).Exec(ctx)
	require.NoError(t, err)

	_, err = db.NewInsert().Model(&[]models.Rendition{
		{ID: "rend-retryable", PublicationID: "pub-retryable", SocialAccountID: "acc-retry", TargetKey: "yt:1", Platform: "youtube", Profile: "video", Status: models.RenditionStatusFailed, ErrorRetryable: true, ErrorRetryAt: now.Add(10 * time.Minute), SettingsJSON: `{"cover_media_id":"retry-cover"}`},
		{ID: "rend-pending-job", PublicationID: "pub-pending-job", SocialAccountID: "acc-retry", TargetKey: "yt:1", Platform: "youtube", Profile: "video", Status: models.RenditionStatusFailed, ErrorRetryable: false, SettingsJSON: `{}`},
	}).Exec(ctx)
	require.NoError(t, err)

	_, err = db.NewInsert().Model(&[]models.RenditionMedia{
		{RenditionID: "rend-retryable", MediaID: "retry-video", Role: "attachment", DisplayOrder: 0},
		{RenditionID: "rend-pending-job", MediaID: "job-retry-video", Role: "attachment", DisplayOrder: 0},
	}).Exec(ctx)
	require.NoError(t, err)

	_, err = db.NewInsert().Model(&models.Job{
		ID: "job-retry-1", Type: jobregistry.TypePublishPublication, ScopeID: "pub-pending-job",
		Payload: `{"publication_id":"pub-pending-job","rendition_id":"rend-pending-job"}`,
		Status:  "pending", RunAt: now.Add(5 * time.Minute), MaxAttempts: 3, CreatedAt: now,
	}).Exec(ctx)
	require.NoError(t, err)

	svc := NewService(db, mediastore.NewLocalStorage(t.TempDir(), "/media"))

	// Manual delete and lifecycle sweep must both keep all three files protected while retries can still run.
	for _, id := range []string{"retry-video", "retry-cover", "job-retry-video"} {
		trashed, trashErr := svc.TrashManual(ctx, id, "workspace")
		require.NoError(t, trashErr)
		require.False(t, trashed, "expected %s to stay protected while automatic retry is pending", id)
	}
	require.NoError(t, svc.Sweep(ctx, "workspace", now))
	for _, id := range []string{"retry-video", "retry-cover", "job-retry-video"} {
		var media models.MediaAttachment
		require.NoError(t, db.NewSelect().Model(&media).Where("id = ?", id).Scan(ctx))
		require.True(t, media.TrashedAt.IsZero(), "sweep must not trash %s while automatic retry is pending", id)
	}

	// Once retries are exhausted (terminal failure), cleanup and manual deletion resume.
	_, err = db.NewUpdate().Model((*models.Rendition)(nil)).
		Set("error_retryable = ?", false).Set("error_retry_at = NULL").
		Where("id = ?", "rend-retryable").Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewUpdate().Model((*models.Job)(nil)).
		Set("status = ?", "failed").
		Where("id = ?", "job-retry-1").Exec(ctx)
	require.NoError(t, err)

	require.NoError(t, svc.Sweep(ctx, "workspace", now))
	for _, id := range []string{"retry-video", "retry-cover", "job-retry-video"} {
		var media models.MediaAttachment
		require.NoError(t, db.NewSelect().Model(&media).Where("id = ?", id).Scan(ctx))
		require.False(t, media.TrashedAt.IsZero(), "sweep should trash %s after terminal failure", id)
	}
}
