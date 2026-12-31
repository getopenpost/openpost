package medialifecycle

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
	"github.com/uptrace/bun/dialect/pgdialect"
)

func TestSettingsMediaRefsProtectionRewriteAndKeep(t *testing.T) {
	t.Parallel()
	db := newVideoProjectLifecycleTestDB(t)
	ctx := t.Context()
	now := time.Now().UTC()

	_, err := db.NewInsert().Model(&models.SocialAccount{
		ID: "acc-1", WorkspaceID: "workspace", Slug: "acc-1", Platform: "youtube",
		AccountID: "ext-1", AccessTokenEnc: []byte{}, CreatedAt: now,
	}).Exec(ctx)
	require.NoError(t, err)

	mediaRows := []models.MediaAttachment{
		{ID: "rend-cover", WorkspaceID: "workspace", FilePath: "rend-cover.png", FileHash: "h1", AssetKind: "library"},
		{ID: "pseg-thumb", WorkspaceID: "workspace", FilePath: "pseg-thumb.png", FileHash: "h2", AssetKind: "library"},
		{ID: "rseg-caption", WorkspaceID: "workspace", FilePath: "rseg-caption.vtt", FileHash: "h3", AssetKind: "library"},
		{ID: "rseg-track", WorkspaceID: "workspace", FilePath: "rseg-track.vtt", FileHash: "h4", AssetKind: "library"},
		{ID: "psm-nested", WorkspaceID: "workspace", FilePath: "psm-nested.png", FileHash: "h5", AssetKind: "library"},
		{ID: "rsm-nested", WorkspaceID: "workspace", FilePath: "rsm-nested.png", FileHash: "h6", AssetKind: "library"},
		{ID: "attach-holder", WorkspaceID: "workspace", FilePath: "attach-holder.mp4", FileHash: "h7", AssetKind: "library"},
		{ID: "unrelated-note", WorkspaceID: "workspace", FilePath: "unrelated-note.png", FileHash: "h8", AssetKind: "library"},
		{ID: "hist-cover", WorkspaceID: "workspace", FilePath: "hist-cover.png", FileHash: "h9", AssetKind: "library"},
		{ID: "hist-track", WorkspaceID: "workspace", FilePath: "hist-track.vtt", FileHash: "h10", AssetKind: "library"},
		{ID: "failed-queued-cover", WorkspaceID: "workspace", FilePath: "failed-queued.png", FileHash: "h11", AssetKind: "library"},
		{ID: "keep-temp-nested", WorkspaceID: "workspace", FilePath: "keep-temp.png", FileHash: "h12", AssetKind: "library", RetentionClass: RetentionTemporary, TrashedAt: now.Add(-time.Hour), PurgeAfter: now.Add(time.Hour), TrashReason: TrashReasonPublished},
		{ID: "text-card-hist", WorkspaceID: "workspace", FilePath: "text-card-hist.jpg", FileHash: "h13", Source: "text_card", AssetKind: "library", RetentionClass: RetentionTemporary},
	}
	_, err = db.NewInsert().Model(&mediaRows).Exec(ctx)
	require.NoError(t, err)

	pubs := []models.Publication{
		{ID: "pub-sched", WorkspaceID: "workspace", CreatedByID: "user", Title: "Scheduled", Status: models.PublicationStatusScheduled},
		{ID: "pub-done", WorkspaceID: "workspace", CreatedByID: "user", Title: "Published", Status: models.PublicationStatusPublished},
		{ID: "pub-partfail", WorkspaceID: "workspace", CreatedByID: "user", Title: "PartFail", Status: models.PublicationStatusFailed},
	}
	_, err = db.NewInsert().Model(&pubs).Exec(ctx)
	require.NoError(t, err)

	psegs := []models.PublicationSegment{
		{ID: "pseg-sched", PublicationID: "pub-sched", Position: 0, SettingsJSON: `{"nested":{"thumbnail_media_id":"  pseg-thumb  "},"note":"unrelated-note","cover_media_id":"https://cdn.example/not-local.png"}`},
		{ID: "pseg-done", PublicationID: "pub-done", Position: 0, SettingsJSON: `{}`},
		{ID: "pseg-partfail", PublicationID: "pub-partfail", Position: 0, SettingsJSON: `{}`},
	}
	_, err = db.NewInsert().Model(&psegs).Exec(ctx)
	require.NoError(t, err)

	rends := []models.Rendition{
		{ID: "rend-sched", PublicationID: "pub-sched", SocialAccountID: "acc-1", TargetKey: "yt:1", Platform: "youtube", Profile: "video", Status: models.PublicationStatusScheduled, SettingsJSON: `{"cover_media_id":"rend-cover","nested":{"items":[{"cover_media_id":"keep-temp-nested"}]}}`},
		{ID: "rend-done", PublicationID: "pub-done", SocialAccountID: "acc-1", TargetKey: "yt:1", Platform: "youtube", Profile: "video", Status: models.PublicationStatusPublished, SettingsJSON: `{"cover_media_id":"hist-cover","thumbnail_media_id":"text-card-hist","caption_tracks":[{"media_id":"hist-track","language_code":"en"},{"media_id":"https://cdn.example/cap.vtt","language_code":"fr"}]}`},
		{ID: "rend-partfail", PublicationID: "pub-partfail", SocialAccountID: "acc-1", TargetKey: "yt:1", Platform: "youtube", Profile: "video", Status: models.PublicationStatusScheduled, SettingsJSON: `{"cover_media_id":"failed-queued-cover"}`},
	}
	_, err = db.NewInsert().Model(&rends).Exec(ctx)
	require.NoError(t, err)

	rsegs := []models.RenditionSegment{
		{ID: "rseg-sched", RenditionID: "rend-sched", PublicationSegmentID: "pseg-sched", Position: 0, Status: models.PublicationStatusScheduled, SettingsJSON: `{"caption_media_id":"rseg-caption","deep":{"caption_tracks":[{"media_id":" rseg-track ","language_code":"en"}]}}`},
		{ID: "rseg-done", RenditionID: "rend-done", PublicationSegmentID: "pseg-done", Position: 0, Status: models.PublicationStatusPublished, SettingsJSON: `{}`},
	}
	_, err = db.NewInsert().Model(&rsegs).Exec(ctx)
	require.NoError(t, err)

	_, err = db.NewInsert().Model(&models.PublicationSegmentMedia{
		SegmentID: "pseg-sched", MediaID: "attach-holder", Role: "attachment", DisplayOrder: 0,
		SettingsJSON: `{"items":[{"cover_media_id":"psm-nested"}]}`,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.RenditionSegmentMedia{
		RenditionSegmentID: "rseg-sched", MediaID: "attach-holder", Role: "attachment", DisplayOrder: 0,
		SettingsJSON: `{"thumbnail_media_id":"rsm-nested"}`,
	}).Exec(ctx)
	require.NoError(t, err)

	svc := NewService(db, mediastore.NewLocalStorage(t.TempDir(), "/media"))

	// Every protected JSON setting reference across all 5 tables must block manual trash.
	for _, protectedID := range []string{
		"rend-cover", "pseg-thumb", "rseg-caption", "rseg-track",
		"psm-nested", "rsm-nested", "failed-queued-cover",
	} {
		trashed, err := svc.TrashManual(ctx, protectedID, "workspace")
		require.NoError(t, err)
		require.False(t, trashed, "expected %s to remain protected", protectedID)
	}

	// An ID mentioned only in an unrelated JSON string key must NOT block trash.
	trashed, err := svc.TrashManual(ctx, "unrelated-note", "workspace")
	require.NoError(t, err)
	require.True(t, trashed)

	// Historical published JSON references do not block TrashManual, and Sweep purges
	// them while rewriting the historical settings_json to drop those IDs.
	for _, histID := range []string{"hist-cover", "hist-track"} {
		trashed, err := svc.TrashManual(ctx, histID, "workspace")
		require.NoError(t, err)
		require.True(t, trashed, "expected historical %s to be trashable", histID)
	}
	require.NoError(t, svc.Sweep(ctx, "workspace", now.Add(TrashRetentionAge+time.Hour)))
	require.False(t, rowExists(t, db, (*models.MediaAttachment)(nil), "id IN ('hist-cover', 'hist-track')"))

	var rewritten string
	require.NoError(t, db.NewSelect().Model((*models.Rendition)(nil)).Column("settings_json").Where("id = ?", "rend-done").Scan(ctx, &rewritten))
	require.NotContains(t, rewritten, "hist-cover")
	require.NotContains(t, rewritten, "hist-track")
	require.Contains(t, rewritten, "text-card-hist")

	// RetireTextCards preserves historical JSON-only references.
	require.NoError(t, db.RunInTx(ctx, nil, func(txCtx context.Context, tx bun.Tx) error {
		return RetireTextCards(txCtx, tx, "workspace", []string{"text-card-hist"})
	}))
	require.True(t, rowExists(t, db, (*models.MediaAttachment)(nil), "id = ?", "text-card-hist"))

	// KeepPublicationMedia restores temporary media referenced in nested settings_json.
	require.NoError(t, db.RunInTx(ctx, nil, func(txCtx context.Context, tx bun.Tx) error {
		return KeepPublicationMedia(txCtx, tx, &pubs[0])
	}))
	var kept models.MediaAttachment
	require.NoError(t, db.NewSelect().Model(&kept).Where("id = ?", "keep-temp-nested").Scan(ctx))
	require.True(t, kept.TrashedAt.IsZero(), "nested cover_media_id should be restored by KeepPublicationMedia")
}

func TestTrashManualBatchInTxOutcomes(t *testing.T) {
	t.Parallel()
	db := newVideoProjectLifecycleTestDB(t)
	ctx := t.Context()
	now := time.Now().UTC()

	_, err := db.NewInsert().Model(&[]models.MediaAttachment{
		{ID: "free-1", WorkspaceID: "workspace", FilePath: "f1.png", FileHash: "h1", AssetKind: "library"},
		{ID: "free-2", WorkspaceID: "workspace", FilePath: "f2.png", FileHash: "h2", AssetKind: "library"},
		{ID: "already", WorkspaceID: "workspace", FilePath: "a.png", FileHash: "h3", AssetKind: "library", TrashedAt: now.Add(-time.Hour), PurgeAfter: now.Add(time.Hour), TrashReason: TrashReasonManual},
		{ID: "in-project", WorkspaceID: "workspace", FilePath: "p.mp4", FileHash: "h4", AssetKind: "library"},
	}).Exec(ctx)
	require.NoError(t, err)

	_, err = db.NewInsert().Model(&models.VideoProject{
		ID: "vp-1", WorkspaceID: "workspace", Name: "P", HeadRevision: 1, DocumentJSON: `{}`,
		SyncStatus: models.VideoProjectSyncSynced, CreatedByUserID: "user", UpdatedByUserID: "user",
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.ProjectAsset{
		ID: "pa-1", ProjectID: "vp-1", WorkspaceID: "workspace", MediaID: "in-project",
		StableMediaID: "sm-1", OriginalFilename: "p.mp4", MimeType: "video/mp4", Size: 10,
		Status: models.ProjectAssetStatusReady, UploadedByUserID: "user",
	}).Exec(ctx)
	require.NoError(t, err)

	var res TrashManualBatchResult
	require.NoError(t, RunSerializable(ctx, db, func(txCtx context.Context, tx bun.Tx) error {
		var err error
		res, err = TrashManualBatchInTx(txCtx, tx, "workspace", []string{"free-1", "free-2", "already", "in-project", "missing"})
		return err
	}))
	require.Contains(t, res.Trashed, "free-1")
	require.Contains(t, res.Trashed, "free-2")
	require.Len(t, res.Trashed, 2)
	require.Contains(t, res.AlreadyTrashed, "already")
	require.Contains(t, res.Protected, "in-project")
}

func TestSettingsMediaRefsGINIndexesUsedInExplain(t *testing.T) {
	t.Parallel()
	db := newVideoProjectLifecycleTestDB(t)
	ctx := t.Context()

	_, err := db.ExecContext(ctx, `INSERT INTO social_accounts (id, workspace_id, slug, platform, account_id, access_token_encrypted, created_at) VALUES ('acc-1', 'workspace', 'acc-1', 'x', 'ext-1', ''::bytea, now())`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `
		INSERT INTO media_attachments (id, workspace_id, file_path, file_hash, asset_kind)
		SELECT 'm-' || g, 'workspace', 'm-' || g || '.png', 'h-' || g, 'library' FROM generate_series(1, 10) g
	`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `
		INSERT INTO publications (id, workspace_id, created_by, title, source_text, source_content, status)
		SELECT 'pub-' || g, 'workspace', 'user', 't', 'b', 'b', 'published' FROM generate_series(1, 200) g
	`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `
		INSERT INTO publication_segments (id, publication_id, position, body, settings_json)
		SELECT 'pseg-' || g, 'pub-' || g, 0, 'b', jsonb_build_object('cover_media_id', 'm-' || ((g % 10) + 1)) FROM generate_series(1, 200) g
	`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `
		INSERT INTO renditions (id, publication_id, social_account_id, target_key, platform, profile, settings_json, status)
		SELECT 'rend-' || g, 'pub-' || g, 'acc-1', 'x:1', 'x', 'short_text', jsonb_build_object('thumbnail_media_id', 'm-' || ((g % 10) + 1)), 'published' FROM generate_series(1, 200) g
	`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `
		INSERT INTO rendition_segments (id, rendition_id, publication_segment_id, position, body, settings_json, status)
		SELECT 'rseg-' || g, 'rend-' || g, 'pseg-' || g, 0, 'b', jsonb_build_object('caption_media_id', 'm-' || ((g % 10) + 1)), 'published' FROM generate_series(1, 200) g
	`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `
		INSERT INTO publication_segment_media (segment_id, media_id, role, display_order, settings_json)
		SELECT 'pseg-' || g, 'm-1', 'attachment', 0, jsonb_build_object('cover_media_id', 'm-' || ((g % 10) + 1)) FROM generate_series(1, 200) g
	`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `
		INSERT INTO rendition_segment_media (rendition_segment_id, media_id, role, display_order, settings_json)
		SELECT 'rseg-' || g, 'm-1', 'attachment', 0, jsonb_build_object('cover_media_id', 'm-' || ((g % 10) + 1)) FROM generate_series(1, 200) g
	`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `ANALYZE`)
	require.NoError(t, err)

	checks := []struct {
		table     string
		indexName string
	}{
		{"renditions", "renditions_settings_media_refs_idx"},
		{"publication_segments", "publication_segments_settings_media_refs_idx"},
		{"rendition_segments", "rendition_segments_settings_media_refs_idx"},
		{"publication_segment_media", "publication_segment_media_settings_media_refs_idx"},
		{"rendition_segment_media", "rendition_segment_media_settings_media_refs_idx"},
	}
	for _, tc := range checks {
		var plan []string
		err := db.RunInTx(ctx, &sql.TxOptions{ReadOnly: true}, func(txCtx context.Context, tx bun.Tx) error {
			if _, err := tx.ExecContext(txCtx, `SET LOCAL enable_seqscan = off`); err != nil {
				return err
			}
			return tx.NewRaw(
				fmt.Sprintf(`EXPLAIN SELECT 1 FROM %s WHERE settings_json <> '{}'::jsonb AND public.openpost_settings_media_refs(settings_json) && ?`, tc.table),
				pgdialect.Array([]string{"missing-candidate"}),
			).Scan(txCtx, &plan)
		})
		require.NoError(t, err)
		joined := strings.Join(plan, "\n")
		require.Contains(t, joined, tc.indexName, "expected %s to use %s:\n%s", tc.table, tc.indexName, joined)
	}
}

func TestStoredBytesBillableFilteringAndIndexOnlyScan(t *testing.T) {
	t.Parallel()
	db := newVideoProjectLifecycleTestDB(t)
	ctx := t.Context()

	_, err := db.ExecContext(ctx, `
		INSERT INTO media_attachments (id, workspace_id, file_path, file_hash, asset_kind, size)
		VALUES
			('lib-1', 'workspace', 'lib-1.png', 'h1', 'library', 100),
			('brand-1', 'workspace', 'brand-1.woff2', 'h2', 'brand_font', 250),
			('empty-kind', 'workspace', 'empty.png', 'h3', '', 50),
			('design-prev', 'workspace', 'dp.png', 'h4', 'design_preview', 9000),
			('tmpl-prev', 'workspace', 'tp.png', 'h5', 'template_preview', 8000)
	`)
	require.NoError(t, err)

	total, err := StoredBytes(ctx, db, "workspace", "")
	require.NoError(t, err)
	require.Equal(t, int64(400), total)

	excludingOne, err := StoredBytes(ctx, db, "workspace", "lib-1")
	require.NoError(t, err)
	require.Equal(t, int64(300), excludingOne)

	_, err = db.ExecContext(ctx, `VACUUM ANALYZE media_attachments`)
	require.NoError(t, err)

	var plan []string
	err = db.RunInTx(ctx, &sql.TxOptions{ReadOnly: true}, func(txCtx context.Context, tx bun.Tx) error {
		if _, err := tx.ExecContext(txCtx, `SET LOCAL enable_seqscan = off`); err != nil {
			return err
		}
		if _, err := tx.ExecContext(txCtx, `SET LOCAL enable_bitmapscan = off`); err != nil {
			return err
		}
		return tx.NewRaw(`EXPLAIN SELECT COALESCE(SUM(size), 0) FROM media_attachments WHERE workspace_id = 'workspace' AND COALESCE(asset_kind, '') NOT IN ('design_preview', 'template_preview') AND id != 'lib-1'`).Scan(txCtx, &plan)
	})
	require.NoError(t, err)
	joined := strings.Join(plan, "\n")
	require.Contains(t, joined, "Index Only Scan using media_attachments_workspace_billable_bytes_idx", joined)
}
