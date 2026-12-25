package handlers

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/medialifecycle"
	"github.com/stretchr/testify/require"
)

func TestCreateAndUpdatePublicationRejectManuallyTrashedMediaButKeepRestorableTemporaryMedia(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)
	ctx := t.Context()
	app := srv.handler.publicationHandler().publicationApplication()
	now := time.Now().UTC()

	media := []models.MediaAttachment{
		{ID: "active-img", WorkspaceID: "ws-1", FilePath: "active.jpg", FileHash: "h-active", MimeType: "image/jpeg", Size: 100, Width: 100, Height: 100, RetentionClass: medialifecycle.RetentionLibrary},
		{ID: "trashed-lib", WorkspaceID: "ws-1", FilePath: "trashed-lib.jpg", FileHash: "h-tlib", MimeType: "image/jpeg", Size: 100, Width: 100, Height: 100, RetentionClass: medialifecycle.RetentionLibrary, TrashedAt: now.Add(-time.Hour), PurgeAfter: now.Add(time.Hour), TrashReason: medialifecycle.TrashReasonManual},
		{ID: "trashed-temp-manual", WorkspaceID: "ws-1", FilePath: "trashed-temp-manual.jpg", FileHash: "h-ttm", MimeType: "image/jpeg", Size: 100, Width: 100, Height: 100, RetentionClass: medialifecycle.RetentionTemporary, TrashedAt: now.Add(-time.Hour), PurgeAfter: now.Add(time.Hour), TrashReason: medialifecycle.TrashReasonManual},
		{ID: "trashed-temp-expired", WorkspaceID: "ws-1", FilePath: "trashed-temp-expired.jpg", FileHash: "h-tte", MimeType: "image/jpeg", Size: 100, Width: 100, Height: 100, RetentionClass: medialifecycle.RetentionTemporary, TrashedAt: now.Add(-time.Hour), PurgeAfter: now.Add(time.Hour), TrashReason: medialifecycle.TrashReasonExpired},
		{ID: "trashed-temp-cover", WorkspaceID: "ws-1", FilePath: "trashed-temp-cover.jpg", FileHash: "h-ttc", MimeType: "image/jpeg", Size: 100, Width: 100, Height: 100, RetentionClass: medialifecycle.RetentionTemporary, TrashedAt: now.Add(-time.Hour), PurgeAfter: now.Add(time.Hour), TrashReason: medialifecycle.TrashReasonPublished},
	}
	_, err := srv.db.NewInsert().Model(&media).Exec(ctx)
	require.NoError(t, err)

	// Attaching a manually trashed library or temporary file must be rejected on create.
	for _, trashedID := range []string{"trashed-lib", "trashed-temp-manual"} {
		_, err := app.Create(ctx, "user-1", CreatePublicationBody{
			WorkspaceID: "ws-1", ContentProfile: models.ContentProfileImagePost, SourceText: "Hi",
			Media: []PublicationMediaInput{{MediaID: trashedID}}, SocialAccountIDs: []string{"account-1"},
		})
		require.Error(t, err, "creating a post with %s in Trash must fail", trashedID)
	}

	// Attaching an auto-trashed temporary file succeeds and KeepPublicationMedia restores it.
	created, err := app.Create(ctx, "user-1", CreatePublicationBody{
		WorkspaceID: "ws-1", ContentProfile: models.ContentProfileImagePost, SourceText: "Restored temp",
		Segments: []PublicationSegmentInput{{
			Body:     "Restored temp",
			Media:    []PublicationMediaInput{{MediaID: "trashed-temp-expired"}},
			Settings: map[string]any{"cover_media_id": "trashed-temp-cover"},
		}},
		SocialAccountIDs: []string{"account-1"},
	})
	require.NoError(t, err)

	for _, restoredID := range []string{"trashed-temp-expired", "trashed-temp-cover"} {
		var stored models.MediaAttachment
		require.NoError(t, srv.db.NewSelect().Model(&stored).Where("id = ?", restoredID).Scan(ctx))
		require.True(t, stored.TrashedAt.IsZero(), "%s should be restored by KeepPublicationMedia", restoredID)
	}

	// Updating an existing post to attach a manually trashed file must also fail.
	err = app.Update(ctx, "user-1", created.ID, PublicationUpdateBody{
		ExpectedRevision: created.Revision,
		Segments: []PublicationSegmentInput{{
			Body:  "Trying trashed",
			Media: []PublicationMediaInput{{MediaID: "trashed-lib"}},
		}},
	})
	require.Error(t, err, "updating a post to attach a trashed library file must fail")

	// Attaching an active library file succeeds.
	err = app.Update(ctx, "user-1", created.ID, PublicationUpdateBody{
		ExpectedRevision: created.Revision,
		Segments: []PublicationSegmentInput{{
			Body:  "Active file",
			Media: []PublicationMediaInput{{MediaID: "active-img"}},
		}},
	})
	require.NoError(t, err)
}
