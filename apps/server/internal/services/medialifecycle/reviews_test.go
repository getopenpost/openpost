package medialifecycle

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/stretchr/testify/require"
)

func TestOpenReviewSnapshotProtectsMediaUntilReviewEnds(t *testing.T) {
	t.Parallel()
	db := newVideoProjectLifecycleTestDB(t)
	ctx := t.Context()
	now := time.Now().UTC()

	// Seed an expired-trash video and an active cover that only appear inside a
	// stored review snapshot of a published post on a still-open review link.
	_, err := db.NewInsert().Model(&[]models.MediaAttachment{
		{
			ID: "review-snap-video", WorkspaceID: "workspace", FilePath: "snap.mp4",
			MimeType: "video/mp4", FileHash: "h-rsv", AssetKind: "library",
			RetentionClass: RetentionTemporary,
			TrashedAt:      now.Add(-(TrashRetentionAge + time.Hour)),
			PurgeAfter:     now.Add(-time.Hour),
			TrashReason:    TrashReasonPublished,
		},
		{
			ID: "review-snap-cover", WorkspaceID: "workspace", FilePath: "snap-cover.png",
			MimeType: "image/png", FileHash: "h-rsc", AssetKind: "library",
			RetentionClass: RetentionLibrary,
		},
	}).Exec(ctx)
	require.NoError(t, err)

	_, err = db.NewInsert().Model(&models.Publication{
		ID: "pub-reviewed", WorkspaceID: "workspace", CreatedByID: "user",
		Title: "Reviewed", Status: models.PublicationStatusPublished,
		ReviewEpoch: 1, ReviewState: "approved",
	}).Exec(ctx)
	require.NoError(t, err)

	_, err = db.ExecContext(ctx, `
		INSERT INTO review_links (id, workspace_id, issuer_id, membership_at, token_hash, created_at, expires_at)
		VALUES ('link-open', 'workspace', 'user', ?, 'token-hash-1', ?, ?)
	`, now, now, now.Add(7*24*time.Hour))
	require.NoError(t, err)

	snapshotJSON := `{"id":"pub-reviewed","renditions":[{"id":"r-1","settings":{"cover_media_id":"review-snap-cover"},"segments":[{"id":"s-1","media":[{"id":"review-snap-video"}]}]}]}`
	_, err = db.NewInsert().Model(&models.PublicationReview{
		ID: "rev-1", PublicationID: "pub-reviewed", WorkspaceID: "workspace",
		RequestedBy: "user", LinkID: "link-open", Epoch: 1,
		SnapshotJSON: snapshotJSON, FingerprintsJSON: "[]",
		Decision: "approved", CreatedAt: now,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewUpdate().Model((*models.Publication)(nil)).
		Set("review_id = ?", "rev-1").
		Where("id = ?", "pub-reviewed").
		Exec(ctx)
	require.NoError(t, err)

	svc := NewService(db, mediastore.NewLocalStorage(t.TempDir(), "/media"))

	// While the review link is still open, Sweep must not purge review-snap-video
	// and TrashManual must not trash review-snap-cover.
	require.NoError(t, svc.Sweep(ctx, "workspace", now))
	require.True(t, rowExists(t, db, (*models.MediaAttachment)(nil), "id = ?", "review-snap-video"), "open review link must block purge of snapshot media")

	trashed, err := svc.TrashManual(ctx, "review-snap-cover", "workspace")
	require.NoError(t, err)
	require.False(t, trashed, "open review link must block manual deletion of snapshot cover media")

	// Once the review link expires (or is revoked/completed), protection ends.
	afterExpiry := now.Add(8 * 24 * time.Hour)
	require.NoError(t, svc.Sweep(ctx, "workspace", afterExpiry))
	require.False(t, rowExists(t, db, (*models.MediaAttachment)(nil), "id = ?", "review-snap-video"), "expired review link must no longer block purge")

	// Also verify revoking an open link releases manual-trash protection immediately.
	_, err = db.ExecContext(ctx, `UPDATE review_links SET revoked_at = ? WHERE id = 'link-open'`, now)
	require.NoError(t, err)
	trashed, err = svc.TrashManual(ctx, "review-snap-cover", "workspace")
	require.NoError(t, err)
	require.True(t, trashed, "revoked review link must allow manual deletion")

	// Named-reviewer pending review also protects media in its snapshot until decided.
	_, err = db.NewInsert().Model(&models.MediaAttachment{
		ID: "named-review-img", WorkspaceID: "workspace", FilePath: "named.png",
		MimeType: "image/png", FileHash: "h-nri", AssetKind: "library",
		RetentionClass: RetentionLibrary,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Publication{
		ID: "pub-named", WorkspaceID: "workspace", CreatedByID: "user",
		Title: "Named", Status: models.PublicationStatusDraft,
		ReviewEpoch: 1, ReviewState: "pending",
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.PublicationReview{
		ID: "rev-named", PublicationID: "pub-named", WorkspaceID: "workspace",
		RequestedBy: "user", ReviewerID: "user", Epoch: 1,
		SnapshotJSON:     `{"id":"pub-named","media":[{"id":"named-review-img"}]}`,
		FingerprintsJSON: "[]", Decision: "", CreatedAt: now,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewUpdate().Model((*models.Publication)(nil)).
		Set("review_id = ?", "rev-named").Where("id = ?", "pub-named").Exec(ctx)
	require.NoError(t, err)

	trashed, err = svc.TrashManual(ctx, "named-review-img", "workspace")
	require.NoError(t, err)
	require.False(t, trashed, "pending named review must block manual deletion of snapshot media")

	_, err = db.NewUpdate().Model((*models.PublicationReview)(nil)).
		Set("decision = ?", "approved").Where("id = ?", "rev-named").Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewUpdate().Model((*models.Publication)(nil)).
		Set("review_state = ?", "approved").Set("status = ?", models.PublicationStatusPublished).
		Where("id = ?", "pub-named").Exec(ctx)
	require.NoError(t, err)
	trashed, err = svc.TrashManual(ctx, "named-review-img", "workspace")
	require.NoError(t, err)
	require.True(t, trashed, "decided named review on published post must release snapshot protection")
}
