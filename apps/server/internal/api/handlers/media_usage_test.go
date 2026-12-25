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

func TestMediaUsageAndCanDeleteIncludeSettingsMediaReferences(t *testing.T) {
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

	settingIDs := []string{
		"s-rend-cover",
		"s-pseg-thumb",
		"s-rseg-caption",
		"s-rseg-track",
		"s-psm-cover",
		"s-rsm-thumb",
	}
	mediaRows := make([]models.MediaAttachment, 0, 2+len(settingIDs))
	mediaRows = append(mediaRows,
		models.MediaAttachment{ID: "holder-vid", WorkspaceID: "ws-1", FilePath: "holder.mp4", FileHash: "h-holder", MimeType: "video/mp4", ProcessingStatus: "ready", AssetKind: "library", RetentionClass: medialifecycle.RetentionLibrary, CreatedAt: now},
		models.MediaAttachment{ID: "s-pub-cover", WorkspaceID: "ws-1", FilePath: "pub-cover.png", FileHash: "h-pub-cover", MimeType: "image/png", ProcessingStatus: "ready", AssetKind: "library", RetentionClass: medialifecycle.RetentionLibrary, CreatedAt: now},
	)
	for _, id := range settingIDs {
		mediaRows = append(mediaRows, models.MediaAttachment{
			ID: id, WorkspaceID: "ws-1", FilePath: id + ".png", FileHash: "h-" + id,
			MimeType: "image/png", ProcessingStatus: "ready", AssetKind: "library",
			RetentionClass: medialifecycle.RetentionLibrary, CreatedAt: now,
		})
	}
	_, err = db.NewInsert().Model(&mediaRows).Exec(ctx)
	require.NoError(t, err)

	_, err = db.NewInsert().Model(&[]models.Publication{
		{ID: "pub-draft", WorkspaceID: "ws-1", CreatedByID: "user-1", Title: "Draft", SourceText: "Draft text", Status: models.PublicationStatusDraft},
		{ID: "pub-done", WorkspaceID: "ws-1", CreatedByID: "user-1", Title: "Done", SourceText: "Done text", Status: models.PublicationStatusPublished},
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&[]models.PublicationSegment{
		{ID: "pseg-draft", PublicationID: "pub-draft", Position: 0, SettingsJSON: `{"thumbnail_media_id":"s-pseg-thumb"}`},
		{ID: "pseg-done", PublicationID: "pub-done", Position: 0, SettingsJSON: `{}`},
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&[]models.Rendition{
		{ID: "rend-draft", PublicationID: "pub-draft", SocialAccountID: "acc-1", TargetKey: "yt:1", Platform: "youtube", Profile: "video", Status: models.RenditionStatusDraft, SettingsJSON: `{"cover_media_id":"s-rend-cover"}`},
		{ID: "rend-done", PublicationID: "pub-done", SocialAccountID: "acc-1", TargetKey: "yt:1", Platform: "youtube", Profile: "video", Status: models.RenditionStatusPublished, SettingsJSON: `{"cover_media_id":"s-pub-cover"}`},
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.RenditionSegment{
		ID: "rseg-draft", RenditionID: "rend-draft", PublicationSegmentID: "pseg-draft", Position: 0, Status: models.RenditionStatusDraft,
		SettingsJSON: `{"caption_media_id":"s-rseg-caption","caption_tracks":[{"media_id":"s-rseg-track","language_code":"en"}]}`,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.PublicationSegmentMedia{
		SegmentID: "pseg-draft", MediaID: "holder-vid", Role: "attachment", DisplayOrder: 0,
		SettingsJSON: `{"cover_media_id":"s-psm-cover"}`,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.RenditionSegmentMedia{
		RenditionSegmentID: "rseg-draft", MediaID: "holder-vid", Role: "attachment", DisplayOrder: 0,
		SettingsJSON: `{"thumbnail_media_id":"s-rsm-thumb"}`,
	}).Exec(ctx)
	require.NoError(t, err)

	h := &MediaHandler{db: db, storage: newFakeDirectUploadStorage(), quota: entitlements.NewSelfHostedService(), usage: usage.NewService(db)}

	listed, err := h.listMedia(ctx, &ListMediaInput{WorkspaceID: "ws-1", Limit: 50})
	require.NoError(t, err)
	byID := make(map[string]MediaListItem, len(listed.Body.Media))
	for _, item := range listed.Body.Media {
		byID[item.ID] = item
	}

	for _, id := range settingIDs {
		item := byID[id]
		require.Equal(t, 1, item.UsageCount, "expected usage_count=1 for %s", id)
		require.False(t, item.CanDelete, "expected can_delete=false for %s", id)

		detail, usageErr := h.getMediaUsage(ctx, &GetMediaUsageInput{PathID: id})
		require.NoError(t, usageErr)
		require.Equal(t, 1, detail.Body.Count, "expected usage list to include draft post for %s", id)
		require.Equal(t, "pub-draft", detail.Body.Usage[0].PublicationID)

		_, delErr := h.deleteMedia(ctx, &DeleteMediaInput{PathID: id})
		require.Error(t, delErr, "deleting %s must be refused", id)
	}

	usedList, err := h.listMedia(ctx, &ListMediaInput{WorkspaceID: "ws-1", Filter: "used", Limit: 50})
	require.NoError(t, err)
	require.Equal(t, len(mediaRows), usedList.Body.Total, "every settings-referenced file must appear under filter=used")

	unusedList, err := h.listMedia(ctx, &ListMediaInput{WorkspaceID: "ws-1", Filter: "unused", Limit: 50})
	require.NoError(t, err)
	require.Zero(t, unusedList.Body.Total)

	// Published setting reference reports usage=1, can_delete=true, and deletes cleanly.
	pubCover := byID["s-pub-cover"]
	require.Equal(t, 1, pubCover.UsageCount)
	require.True(t, pubCover.CanDelete)
	_, err = h.deleteMedia(ctx, &DeleteMediaInput{PathID: "s-pub-cover"})
	require.NoError(t, err)
}

func TestMediaUsageBlocksDeletionWhileOpenReviewLinkShowsSnapshot(t *testing.T) {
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

	_, err = db.NewInsert().Model(&models.MediaAttachment{
		ID: "snap-img", WorkspaceID: "ws-1", FilePath: "snap.png", FileHash: "h-snap",
		MimeType: "image/png", ProcessingStatus: "ready", AssetKind: "library",
		RetentionClass: medialifecycle.RetentionLibrary, CreatedAt: now,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Publication{
		ID: "pub-1", WorkspaceID: "ws-1", CreatedByID: "user-1", Title: "Launch",
		Status: models.PublicationStatusPublished, ReviewEpoch: 1, ReviewState: "approved",
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `
		INSERT INTO review_links (id, workspace_id, issuer_id, membership_at, token_hash, created_at, expires_at)
		VALUES ('link-1', 'ws-1', 'user-1', ?, 'hash-1', ?, ?)
	`, now, now, now.Add(24*time.Hour))
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.PublicationReview{
		ID: "rev-1", PublicationID: "pub-1", WorkspaceID: "ws-1", RequestedBy: "user-1",
		LinkID: "link-1", Epoch: 1, Decision: "approved", FingerprintsJSON: "[]",
		SnapshotJSON: `{"id":"pub-1","renditions":[{"id":"r-1","segments":[{"id":"s-1","media":[{"id":"snap-img"}]}]}]}`,
		CreatedAt:    now,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewUpdate().Model((*models.Publication)(nil)).Set("review_id = ?", "rev-1").Where("id = ?", "pub-1").Exec(ctx)
	require.NoError(t, err)

	h := &MediaHandler{db: db, storage: newFakeDirectUploadStorage(), quota: entitlements.NewSelfHostedService(), usage: usage.NewService(db)}
	listed, err := h.listMedia(ctx, &ListMediaInput{WorkspaceID: "ws-1", Limit: 50})
	require.NoError(t, err)
	require.Len(t, listed.Body.Media, 1)
	require.False(t, listed.Body.Media[0].CanDelete, "open review link snapshot must block deletion")

	usageOut, err := h.getMediaUsage(ctx, &GetMediaUsageInput{PathID: "snap-img"})
	require.NoError(t, err)
	require.Equal(t, 1, usageOut.Body.Count)
	require.Equal(t, "review", usageOut.Body.Usage[0].Kind)

	_, err = db.ExecContext(ctx, `UPDATE review_links SET completed_at = ? WHERE id = 'link-1'`, now)
	require.NoError(t, err)
	listed, err = h.listMedia(ctx, &ListMediaInput{WorkspaceID: "ws-1", Limit: 50})
	require.NoError(t, err)
	require.True(t, listed.Body.Media[0].CanDelete, "completed review link must allow deletion")
}
