package handlers

import (
	"context"
	"testing"
	"time"

	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/services/medialifecycle"
	"github.com/openpost/backend/internal/services/usage"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func TestMediaUsageBlocksDeletionWhileFailedPostAutomaticRetryIsPending(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	ctx := context.WithValue(t.Context(), middleware.UserIDKey, "user-1")
	now := time.Now().UTC()

	_, err := db.ExecContext(ctx, `INSERT INTO users (id, email, created_at) VALUES ('user-1', 'u@example.test', now())`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `INSERT INTO workspaces (id, name, created_at) VALUES ('ws-1', 'WS 1', now())`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at) VALUES ('ws-1', 'user-1', 'admin', 'active', now())`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `INSERT INTO social_accounts (id, workspace_id, slug, platform, account_id, access_token_encrypted, created_at) VALUES ('acc-1', 'ws-1', 'acc-1', 'youtube', 'ext-1', ''::bytea, now())`)
	require.NoError(t, err)

	_, err = db.NewInsert().Model(&[]models.MediaAttachment{
		{ID: "m-retryable", WorkspaceID: "ws-1", FilePath: "r.mp4", FileHash: "h-r", MimeType: "video/mp4", ProcessingStatus: "ready", AssetKind: "library", RetentionClass: medialifecycle.RetentionLibrary, CreatedAt: now},
		{ID: "m-job", WorkspaceID: "ws-1", FilePath: "j.mp4", FileHash: "h-j", MimeType: "video/mp4", ProcessingStatus: "ready", AssetKind: "library", RetentionClass: medialifecycle.RetentionLibrary, CreatedAt: now},
		{ID: "m-terminal", WorkspaceID: "ws-1", FilePath: "t.mp4", FileHash: "h-t", MimeType: "video/mp4", ProcessingStatus: "ready", AssetKind: "library", RetentionClass: medialifecycle.RetentionLibrary, CreatedAt: now},
	}).Exec(ctx)
	require.NoError(t, err)

	_, err = db.NewInsert().Model(&[]models.Publication{
		{ID: "pub-retryable", WorkspaceID: "ws-1", CreatedByID: "user-1", Title: "Retryable", Status: models.PublicationStatusFailed},
		{ID: "pub-job", WorkspaceID: "ws-1", CreatedByID: "user-1", Title: "Pending job", Status: models.PublicationStatusFailed},
		{ID: "pub-terminal", WorkspaceID: "ws-1", CreatedByID: "user-1", Title: "Terminal", Status: models.PublicationStatusFailed},
	}).Exec(ctx)
	require.NoError(t, err)

	_, err = db.NewInsert().Model(&[]models.Rendition{
		{ID: "rend-retryable", PublicationID: "pub-retryable", SocialAccountID: "acc-1", TargetKey: "yt:1", Platform: "youtube", Profile: "video", Status: models.RenditionStatusFailed, ErrorRetryable: true, ErrorRetryAt: now.Add(5 * time.Minute)},
		{ID: "rend-job", PublicationID: "pub-job", SocialAccountID: "acc-1", TargetKey: "yt:1", Platform: "youtube", Profile: "video", Status: models.RenditionStatusFailed, ErrorRetryable: false},
		{ID: "rend-terminal", PublicationID: "pub-terminal", SocialAccountID: "acc-1", TargetKey: "yt:1", Platform: "youtube", Profile: "video", Status: models.RenditionStatusFailed, ErrorRetryable: false},
	}).Exec(ctx)
	require.NoError(t, err)

	_, err = db.NewInsert().Model(&[]models.RenditionMedia{
		{RenditionID: "rend-retryable", MediaID: "m-retryable", Role: "attachment", DisplayOrder: 0},
		{RenditionID: "rend-job", MediaID: "m-job", Role: "attachment", DisplayOrder: 0},
		{RenditionID: "rend-terminal", MediaID: "m-terminal", Role: "attachment", DisplayOrder: 0},
	}).Exec(ctx)
	require.NoError(t, err)

	_, err = db.NewInsert().Model(&models.Job{
		ID: "job-1", Type: jobregistry.TypePublishPublication, ScopeID: "pub-job",
		Payload: `{"publication_id":"pub-job","rendition_id":"rend-job"}`,
		Status:  "pending", RunAt: now.Add(5 * time.Minute), MaxAttempts: 3, CreatedAt: now,
	}).Exec(ctx)
	require.NoError(t, err)

	h := &MediaHandler{db: db, storage: newFakeDirectUploadStorage(), quota: entitlements.NewSelfHostedService(), usage: usage.NewService(db)}
	listed, err := h.listMedia(ctx, &ListMediaInput{WorkspaceID: "ws-1", Limit: 50})
	require.NoError(t, err)
	canDeleteByID := make(map[string]bool, len(listed.Body.Media))
	for _, item := range listed.Body.Media {
		canDeleteByID[item.ID] = item.CanDelete
	}
	require.False(t, canDeleteByID["m-retryable"], "failed post with retryable rendition must report can_delete=false")
	require.False(t, canDeleteByID["m-job"], "failed post with pending publish job must report can_delete=false")
	require.True(t, canDeleteByID["m-terminal"], "terminally failed post must report can_delete=true")
}
