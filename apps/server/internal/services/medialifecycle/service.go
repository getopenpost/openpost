package medialifecycle

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/settingx"
	"github.com/uptrace/bun"
	"github.com/uptrace/bun/dialect/pgdialect"
)

const (
	RetentionLibrary   = "library"
	RetentionTemporary = "temporary"

	TrashReasonManual    = "manual"
	TrashReasonPublished = "published"
	TrashReasonExpired   = "expired"

	TemporaryIdleDays = 14
	TemporaryIdleAge  = TemporaryIdleDays * 24 * time.Hour
	TrashRetentionAge = 7 * 24 * time.Hour
	// Exceeds every direct-upload signing lifetime, including slow uploads.
	AbandonedUploadAge      = 24 * time.Hour
	RemoteReservationPrefix = "pending:remote:"
	RemoteReservationAge    = 30 * time.Minute

	lifecycleBatchSize           = 250
	jsonUpdateBatchSize          = 150
	editorRevisionPruneBatchSize = 250
	videoProjectPruneBatchSize   = 100
)

var settingMediaKeys = map[string]struct{}{
	"caption_media_id":   {},
	"cover_media_id":     {},
	"thumbnail_media_id": {},
}

// InLibrary selects the files the Media page lists: kept, not in the trash, and
// not a render, a draft copy or an unfinalized upload reservation.
const InLibrary = "COALESCE(retention_class, '') IN ('', '" + RetentionLibrary + "') AND trashed_at IS NULL" +
	" AND COALESCE(asset_kind, '') IN ('', 'library')" +
	" AND NOT (COALESCE(file_hash, '') LIKE 'pending:%' AND COALESCE(processing_status, '') IN ('uploading', 'processing', 'failed'))"

type Service struct {
	db *bun.DB
}

type protectionSnapshot struct {
	referenced map[string]struct{}
	originals  map[string]struct{}
	organized  map[string]struct{}
	shown      map[string]struct{}
	legacyJSON []jsonReferenceRow
}

type protectionRow struct {
	Kind    string `bun:"protection_kind"`
	MediaID string `bun:"media_id"`
}

type jsonReferenceRow struct {
	Kind      string `bun:"reference_kind"`
	OwnerID   string `bun:"owner_id"`
	Protected bool   `bun:"protected"`
	Payload   string `bun:"payload"`
}

type lifecycleBatchResult struct {
	lastID  string
	scanned int
}

func NewService(db *bun.DB, _ mediastore.BlobStorage) *Service {
	return &Service{db: db}
}

func NormalizeRetention(value string, assetKind string, hasTag bool) (string, error) {
	if assetKind != "" && assetKind != "library" {
		return RetentionLibrary, nil
	}
	if hasTag {
		return RetentionLibrary, nil
	}
	switch strings.TrimSpace(value) {
	case "", RetentionLibrary:
		return RetentionLibrary, nil
	case RetentionTemporary:
		return RetentionTemporary, nil
	default:
		return "", errors.New("retention_class must be library or temporary")
	}
}

func TouchWithDB(ctx context.Context, db bun.IDB, mediaIDs []string, at time.Time) error {
	mediaIDs = uniqueIDs(mediaIDs)
	if len(mediaIDs) == 0 {
		return nil
	}
	_, err := db.NewUpdate().Model((*models.MediaAttachment)(nil)).
		Set("last_used_at = ?", at.UTC()).
		Where("id IN (?)", bun.List(mediaIDs)).
		Exec(ctx)
	return err
}

func uniqueIDs(ids []string) []string {
	seen := make(map[string]struct{}, len(ids))
	result := make([]string, 0, len(ids))
	for _, id := range ids {
		id = strings.TrimSpace(id)
		if id == "" {
			continue
		}
		if _, exists := seen[id]; exists {
			continue
		}
		seen[id] = struct{}{}
		result = append(result, id)
	}
	return result
}

func (s *Service) TrashManual(ctx context.Context, mediaID, workspaceID string) (bool, error) {
	trashed := false
	err := s.runSerializable(ctx, func(txCtx context.Context, tx bun.Tx) error {
		var err error
		trashed, err = TrashManualInTx(txCtx, tx, mediaID, workspaceID)
		return err
	})
	return trashed, err
}

// TrashManualBatchResult reports per-ID outcomes for TrashManualBatchInTx.
type TrashManualBatchResult struct {
	Trashed        map[string]struct{}
	AlreadyTrashed map[string]struct{}
	Protected      map[string]struct{}
}

// TrashManualBatchInTx marks every untrashed, unreferenced media ID in
// mediaIDs trashed inside an existing transaction using one lock query, one
// protection snapshot, and one update.
func TrashManualBatchInTx(ctx context.Context, tx bun.Tx, workspaceID string, mediaIDs []string) (TrashManualBatchResult, error) {
	result := TrashManualBatchResult{
		Trashed:        make(map[string]struct{}),
		AlreadyTrashed: make(map[string]struct{}),
		Protected:      make(map[string]struct{}),
	}
	workspaceID = strings.TrimSpace(workspaceID)
	mediaIDs = uniqueIDs(mediaIDs)
	if workspaceID == "" || len(mediaIDs) == 0 {
		return result, nil
	}
	media, err := loadMediaForUpdate(ctx, tx, workspaceID, mediaIDs)
	if err != nil {
		return result, err
	}
	activeIDs := make([]string, 0, len(media))
	for _, item := range media {
		if !item.TrashedAt.IsZero() {
			result.AlreadyTrashed[item.ID] = struct{}{}
			continue
		}
		activeIDs = append(activeIDs, item.ID)
	}
	if len(activeIDs) == 0 {
		return result, nil
	}
	now := time.Now().UTC()
	snapshot, err := loadProtectionSnapshot(ctx, tx, workspaceID, activeIDs, now)
	if err != nil {
		return result, err
	}
	toTrash := make([]string, 0, len(activeIDs))
	for _, id := range activeIDs {
		// A copy fitted for a network is its own file, so it never holds its original
		// in the library. The original stays in Trash, restorable, until its copies go.
		if snapshot.isUsed(id) {
			result.Protected[id] = struct{}{}
			continue
		}
		toTrash = append(toTrash, id)
	}
	if len(toTrash) == 0 {
		return result, nil
	}
	if err := markTrashed(ctx, tx, toTrash, TrashReasonManual, now); err != nil {
		return result, err
	}
	for _, id := range toTrash {
		result.Trashed[id] = struct{}{}
	}
	return result, nil
}

// TrashManualInTx marks mediaID trashed inside an existing transaction when it
// is not already trashed and has no blocking references.
func TrashManualInTx(ctx context.Context, tx bun.Tx, mediaID, workspaceID string) (bool, error) {
	mediaID = strings.TrimSpace(mediaID)
	if mediaID == "" {
		return false, nil
	}
	result, err := TrashManualBatchInTx(ctx, tx, workspaceID, []string{mediaID})
	if err != nil {
		return false, err
	}
	_, trashed := result.Trashed[mediaID]
	return trashed, nil
}

func (s *Service) Restore(ctx context.Context, mediaID, workspaceID string) (bool, error) {
	result, err := s.db.NewUpdate().Model((*models.MediaAttachment)(nil)).
		Set("trashed_at = NULL").
		Set("purge_after = NULL").
		Set("trash_reason = ''").
		Set("last_used_at = ?", time.Now().UTC()).
		Where("id = ? AND workspace_id = ? AND trashed_at IS NOT NULL", mediaID, workspaceID).
		Exec(ctx)
	if err != nil {
		return false, err
	}
	rows, err := result.RowsAffected()
	return rows == 1, err
}

func (s *Service) TrashTemporaryForPublication(ctx context.Context, publicationID string) error {
	now := time.Now().UTC()
	return s.runSerializable(ctx, func(txCtx context.Context, tx bun.Tx) error {
		var publication models.Publication
		query := tx.NewSelect().Model(&publication).
			Column("id", "workspace_id", "status").
			Where("id = ?", publicationID)
		query = query.For("UPDATE")
		if err := query.Scan(txCtx); err != nil {
			return err
		}
		if publication.Status != models.PublicationStatusPublished {
			return nil
		}
		var ids []string
		err := publicationMedia(tx, publicationID).Scan(txCtx, &ids)
		if err != nil {
			return err
		}
		return trashTemporaryMedia(txCtx, tx, publication.WorkspaceID, ids, TrashReasonPublished, now)
	})
}

func publicationMedia(tx bun.Tx, publicationID string) *bun.SelectQuery {
	return tx.NewSelect().
		TableExpr(`(
				SELECT asset.media_id AS media_id
				FROM publication_assets asset
				WHERE asset.publication_id = ?
				UNION
				SELECT psm.media_id AS media_id
				FROM publication_segment_media psm
				JOIN publication_segments ps ON ps.id = psm.segment_id
				WHERE ps.publication_id = ?
				UNION
				SELECT rm.media_id AS media_id
				FROM rendition_media rm
				JOIN renditions r ON r.id = rm.rendition_id
				WHERE r.publication_id = ?
				UNION
				SELECT rsm.media_id AS media_id
				FROM rendition_segment_media rsm
				JOIN rendition_segments rs ON rs.id = rsm.rendition_segment_id
				JOIN renditions r ON r.id = rs.rendition_id
				WHERE r.publication_id = ?
			) AS lifecycle_media`, publicationID, publicationID, publicationID, publicationID).
		Column("media_id")
}

func publicationSettingMedia(tx bun.Tx, publicationID string) *bun.SelectQuery {
	return tx.NewSelect().TableExpr(`(
		SELECT settings_json FROM renditions WHERE publication_id = ?
		UNION ALL
		SELECT settings_json FROM publication_segments WHERE publication_id = ?
		UNION ALL
		SELECT rs.settings_json FROM rendition_segments rs
		JOIN renditions r ON r.id = rs.rendition_id WHERE r.publication_id = ?
		UNION ALL
		SELECT psm.settings_json FROM publication_segment_media psm
		JOIN publication_segments ps ON ps.id = psm.segment_id WHERE ps.publication_id = ?
		UNION ALL
		SELECT rsm.settings_json FROM rendition_segment_media rsm
		JOIN rendition_segments rs ON rs.id = rsm.rendition_segment_id
		JOIN renditions r ON r.id = rs.rendition_id WHERE r.publication_id = ?
	) AS settings`, publicationID, publicationID, publicationID, publicationID, publicationID).
		ColumnExpr("reference.media_id").
		Join(`CROSS JOIN LATERAL unnest(public.openpost_settings_media_refs(settings_json)) AS reference(media_id)`)
}

// KeepPublicationMedia restores temporary files cleaned up after an earlier
// post. A new reference prevents future cleanup, but does not undo a 410.
func KeepPublicationMedia(ctx context.Context, tx bun.Tx, publication *models.Publication) error {
	_, err := tx.NewUpdate().Model((*models.MediaAttachment)(nil)).
		Set("trashed_at = NULL").Set("purge_after = NULL").Set("trash_reason = ''").
		Set("last_used_at = ?", time.Now().UTC()).
		Set("public_url_checked_at = NULL").
		Where("workspace_id = ? AND retention_class = ?", publication.WorkspaceID, RetentionTemporary).
		Where("trashed_at IS NOT NULL AND trash_reason IN (?, ?)", TrashReasonPublished, TrashReasonExpired).
		WhereGroup(" AND ", func(q *bun.UpdateQuery) *bun.UpdateQuery {
			return q.Where("id IN (?)", publicationMedia(tx, publication.ID)).
				WhereOr("id IN (?)", publicationSettingMedia(tx, publication.ID))
		}).
		Exec(ctx)
	return err
}

func trashTemporaryMedia(
	ctx context.Context,
	tx bun.Tx,
	workspaceID string,
	ids []string,
	reason string,
	now time.Time,
) error {
	ids = uniqueIDs(ids)
	if len(ids) == 0 {
		return nil
	}
	media, err := loadMediaForUpdate(ctx, tx, workspaceID, ids)
	if err != nil {
		return err
	}
	if len(media) == 0 {
		return nil
	}
	loadedIDs := make([]string, 0, len(media))
	for _, item := range media {
		loadedIDs = append(loadedIDs, item.ID)
	}
	snapshot, err := loadProtectionSnapshot(ctx, tx, workspaceID, loadedIDs, now)
	if err != nil {
		return err
	}
	eligible := make([]string, 0, len(media))
	for _, item := range media {
		if item.RetentionClass != RetentionTemporary || item.IsFavorite || !item.TrashedAt.IsZero() {
			continue
		}
		if snapshot.isOrganized(item.ID) || snapshot.isReferenced(item.ID) || snapshot.isShown(item.ID) {
			continue
		}
		eligible = append(eligible, item.ID)
	}
	return markTrashed(ctx, tx, eligible, reason, now)
}

func markTrashed(ctx context.Context, db bun.IDB, ids []string, reason string, now time.Time) error {
	ids = uniqueIDs(ids)
	if len(ids) == 0 {
		return nil
	}
	_, err := db.NewUpdate().Model((*models.MediaAttachment)(nil)).
		Set("trashed_at = ?", now).
		Set("purge_after = ?", now.Add(TrashRetentionAge)).
		Set("trash_reason = ?", reason).
		Where("id IN (?) AND trashed_at IS NULL", bun.List(ids)).
		Exec(ctx)
	return err
}

func expiredRemoteIDs(db bun.IDB, workspaceID string, now time.Time) *bun.SelectQuery {
	return db.NewSelect().Model((*models.MediaAttachment)(nil)).Column("id").
		Where("workspace_id = ? AND trashed_at IS NULL AND file_hash LIKE ?", workspaceID, RemoteReservationPrefix+"%").
		Where("processing_status = ? AND created_at <= ?", "uploading", now.Add(-RemoteReservationAge)).
		Where("file_path = id AND file_hash = ? || id", RemoteReservationPrefix)
}

// ExpireRemoteReservations removes quota placeholders only. Remote downloads
// use a separate object key and finish well before signed uploads expire.
func ExpireRemoteReservations(ctx context.Context, db bun.IDB, workspaceID string, now time.Time) error {
	_, err := db.NewDelete().Model((*models.MediaAttachment)(nil)).
		Where("id IN (?)", expiredRemoteIDs(db, workspaceID, now)).Exec(ctx)
	return err
}

func (s *Service) Sweep(ctx context.Context, workspaceID string, now time.Time) error {
	workspaceID = strings.TrimSpace(workspaceID)
	if workspaceID == "" {
		return errors.New("workspace_id is required for media cleanup")
	}
	pending, err := WorkspaceEditorRevisionMediaBackfillPending(ctx, s.db, workspaceID)
	if err != nil {
		return fmt.Errorf("check editor revision media indexing: %w", err)
	}
	if pending {
		if err := AdvanceWorkspaceEditorRevisionMediaBackfill(ctx, s.db, workspaceID); err != nil {
			return fmt.Errorf("advance editor revision media indexing: %w", err)
		}
	}
	now = now.UTC()
	if err := ExpireRemoteReservations(ctx, s.db, workspaceID, now); err != nil {
		return err
	}
	cursor := ""
	for {
		var batch lifecycleBatchResult
		err := s.runSerializable(ctx, func(txCtx context.Context, tx bun.Tx) error {
			var err error
			batch, err = sweepLifecycleBatch(txCtx, tx, workspaceID, now, cursor)
			return err
		})
		if err != nil {
			return err
		}
		if batch.scanned < lifecycleBatchSize {
			return nil
		}
		cursor = batch.lastID
	}
}

// serializableAttempts bounds retries of a lifecycle transaction that
// PostgreSQL aborted as a serialization failure or deadlock.
const serializableAttempts = 5

// runSerializable runs fn at SERIALIZABLE and retries it when PostgreSQL
// reports a serialization failure (40001) or deadlock (40P01). fn must only
// change the database, so a retry starts from a clean transaction.
func (s *Service) runSerializable(ctx context.Context, fn func(context.Context, bun.Tx) error) error {
	return RunSerializable(ctx, s.db, fn)
}

// RunSerializable executes fn in a serializable transaction and retries when
// PostgreSQL reports a serialization failure (40001) or deadlock (40P01). fn
// must only change the database, so a retry starts from a clean transaction.
func RunSerializable(ctx context.Context, db *bun.DB, fn func(context.Context, bun.Tx) error) error {
	var err error
	for attempt := 1; attempt <= serializableAttempts; attempt++ {
		err = db.RunInTx(ctx, &sql.TxOptions{Isolation: sql.LevelSerializable}, fn)
		if code := database.ErrorCode(err); code != "40001" && code != "40P01" {
			return err
		}
		timer := time.NewTimer(time.Duration(attempt*attempt) * 10 * time.Millisecond)
		select {
		case <-ctx.Done():
			timer.Stop()
			return errors.Join(err, ctx.Err())
		case <-timer.C:
		}
	}
	return err
}

func sweepLifecycleBatch(
	ctx context.Context,
	tx bun.Tx,
	workspaceID string,
	now time.Time,
	cursor string,
) (lifecycleBatchResult, error) {
	if err := pruneExpiredVideoProjectState(ctx, tx, workspaceID, now); err != nil {
		return lifecycleBatchResult{}, fmt.Errorf("prune expired video projects: %w", err)
	}
	if err := pruneExpiredEditorRevisions(ctx, tx, workspaceID, now); err != nil {
		return lifecycleBatchResult{}, fmt.Errorf("prune expired editor revisions: %w", err)
	}
	pending, err := WorkspaceEditorRevisionMediaBackfillPending(
		ctx,
		tx,
		workspaceID,
	)
	if err != nil {
		return lifecycleBatchResult{}, fmt.Errorf("check editor revision media indexing: %w", err)
	}
	if pending {
		return lifecycleBatchResult{}, errors.New("editor revision media indexing is still in progress")
	}
	var media []models.MediaAttachment
	query := tx.NewSelect().Model(&media).
		Where("workspace_id = ?", workspaceID).
		WhereGroup(" AND ", func(group *bun.SelectQuery) *bun.SelectQuery {
			return group.
				Where("retention_class = ? AND trashed_at IS NULL AND is_favorite = ? AND COALESCE(last_used_at, created_at) <= ?", RetentionTemporary, false, now.Add(-TemporaryIdleAge)).
				WhereOr("trashed_at IS NOT NULL AND purge_after IS NOT NULL AND purge_after <= ?", now).
				WhereOr("file_hash LIKE ? AND processing_status IN (?, ?, ?) AND created_at <= ?", "pending:%", "uploading", "processing", "failed", now.Add(-AbandonedUploadAge))
		}).
		Order("id ASC").
		Limit(lifecycleBatchSize)
	if cursor != "" {
		query = query.Where("id > ?", cursor)
	}
	query = query.For("UPDATE")
	if err := query.Scan(ctx); err != nil {
		return lifecycleBatchResult{}, err
	}
	if len(media) == 0 {
		return lifecycleBatchResult{}, nil
	}

	result := lifecycleBatchResult{lastID: media[len(media)-1].ID, scanned: len(media)}
	ids := make([]string, 0, len(media))
	for _, item := range media {
		ids = append(ids, item.ID)
	}
	snapshot, err := loadProtectionSnapshot(ctx, tx, workspaceID, ids, now)
	if err != nil {
		return lifecycleBatchResult{}, err
	}

	toTrash, toPurge := partitionLifecycleBatch(media, snapshot, now)
	if err := markTrashed(ctx, tx, toTrash, TrashReasonExpired, now); err != nil {
		return lifecycleBatchResult{}, err
	}
	if len(toPurge) == 0 {
		return result, nil
	}
	if _, err := jobregistry.EnqueueStorageCleanup(ctx, tx, purgedObjectKeys(toPurge), purgedMultipartUploads(toPurge)); err != nil {
		return lifecycleBatchResult{}, fmt.Errorf("enqueue purged media storage deletion: %w", err)
	}
	if err := purgeMediaBatch(ctx, tx, snapshot, toPurge); err != nil {
		return lifecycleBatchResult{}, err
	}
	return result, nil
}

func pruneExpiredVideoProjectState(ctx context.Context, tx bun.Tx, workspaceID string, now time.Time) error {
	if _, err := tx.NewDelete().Model((*models.VideoProjectRevision)(nil)).
		Where(`project_id IN (SELECT id FROM video_projects WHERE workspace_id = ?)`, workspaceID).
		Where("expires_at IS NOT NULL AND expires_at <= ?", now).
		Exec(ctx); err != nil {
		return fmt.Errorf("delete expired video project revisions: %w", err)
	}

	var projectIDs []string
	query := tx.NewSelect().Model((*models.VideoProject)(nil)).
		Column("id").
		Where("workspace_id = ?", workspaceID).
		Where("trashed_at IS NOT NULL AND retention_expires_at IS NOT NULL AND retention_expires_at <= ?", now).
		OrderExpr("retention_expires_at ASC, id ASC").
		Limit(videoProjectPruneBatchSize)
	query = query.For("UPDATE")
	if err := query.Scan(ctx, &projectIDs); err != nil {
		return fmt.Errorf("list expired video projects: %w", err)
	}
	if len(projectIDs) == 0 {
		return nil
	}

	var mediaIDs []string
	if err := tx.NewSelect().Model((*models.ProjectAsset)(nil)).
		ColumnExpr("DISTINCT media_id").
		Where("project_id IN (?) AND media_id IS NOT NULL AND media_id <> ''", bun.List(projectIDs)).
		Scan(ctx, &mediaIDs); err != nil {
		return fmt.Errorf("list expired video project media: %w", err)
	}
	if err := deleteVideoProjectRecords(ctx, tx, projectIDs); err != nil {
		return err
	}
	if len(mediaIDs) == 0 {
		return nil
	}
	var referencedMediaIDs []string
	if err := tx.NewSelect().Model((*models.ProjectAsset)(nil)).
		ColumnExpr("DISTINCT media_id").
		Where("media_id IN (?)", bun.List(mediaIDs)).
		Scan(ctx, &referencedMediaIDs); err != nil {
		return fmt.Errorf("list retained video project media: %w", err)
	}
	unreferencedMediaIDs := excludeIDs(mediaIDs, referencedMediaIDs)
	if len(unreferencedMediaIDs) == 0 {
		return nil
	}
	_, err := tx.NewUpdate().Model((*models.MediaAttachment)(nil)).
		Set("trashed_at = ?", now).
		Set("purge_after = ?", now).
		Set("trash_reason = ?", TrashReasonExpired).
		Where("workspace_id = ? AND id IN (?)", workspaceID, bun.List(unreferencedMediaIDs)).
		Where("asset_kind = ? AND trashed_at IS NULL", "project_asset").
		Exec(ctx)
	if err != nil {
		return fmt.Errorf("trash unreferenced video project media: %w", err)
	}
	return nil
}

func excludeIDs(ids, excluded []string) []string {
	excludedSet := make(map[string]struct{}, len(excluded))
	for _, id := range excluded {
		excludedSet[id] = struct{}{}
	}
	result := make([]string, 0, len(ids))
	for _, id := range ids {
		if _, found := excludedSet[id]; !found {
			result = append(result, id)
		}
	}
	return result
}

func deleteVideoProjectRecords(ctx context.Context, tx bun.Tx, projectIDs []string) error {
	for _, model := range []any{
		(*models.VideoProjectCheckpoint)(nil),
		(*models.VideoProjectConflict)(nil),
		(*models.VideoProjectMutation)(nil),
		(*models.VideoProjectRevision)(nil),
		(*models.ProjectAsset)(nil),
	} {
		if _, err := tx.NewDelete().Model(model).Where("project_id IN (?)", bun.List(projectIDs)).Exec(ctx); err != nil {
			return fmt.Errorf("delete expired video project records: %w", err)
		}
	}
	if _, err := tx.NewDelete().Model((*models.VideoProject)(nil)).Where("id IN (?)", bun.List(projectIDs)).Exec(ctx); err != nil {
		return fmt.Errorf("delete expired video projects: %w", err)
	}
	return nil
}

func pruneExpiredEditorRevisions(
	ctx context.Context,
	tx bun.Tx,
	workspaceID string,
	now time.Time,
) error {
	var designRevisionIDs []string
	if err := tx.NewSelect().
		TableExpr("design_revisions AS revision").
		ColumnExpr("revision.id").
		Join("JOIN design_documents AS document ON document.id = revision.design_document_id").
		Where("document.workspace_id = ?", workspaceID).
		Where("revision.kind = ? AND revision.expires_at IS NOT NULL AND revision.expires_at <= ?", "autosave", now).
		OrderExpr("revision.expires_at ASC, revision.id ASC").
		Limit(editorRevisionPruneBatchSize).
		Scan(ctx, &designRevisionIDs); err != nil {
		return err
	}
	if len(designRevisionIDs) == 0 {
		return nil
	}
	if _, err := tx.NewDelete().Model((*models.DesignRevision)(nil)).
		Where("id IN (?)", bun.List(designRevisionIDs)).Exec(ctx); err != nil {
		return err
	}
	return nil
}

func partitionLifecycleBatch(
	media []models.MediaAttachment,
	snapshot *protectionSnapshot,
	now time.Time,
) ([]string, []models.MediaAttachment) {
	toTrash := make([]string, 0, len(media))
	toPurge := make([]models.MediaAttachment, 0, len(media))
	for _, item := range media {
		if shouldPurgeLifecycleMedia(item, snapshot, now) {
			toPurge = append(toPurge, item)
			continue
		}
		if shouldTrashLifecycleMedia(item, snapshot) {
			toTrash = append(toTrash, item.ID)
		}
	}
	return toTrash, toPurge
}

func shouldPurgeLifecycleMedia(item models.MediaAttachment, snapshot *protectionSnapshot, now time.Time) bool {
	if strings.HasPrefix(item.FileHash, "pending:") && (item.ProcessingStatus == "uploading" || item.ProcessingStatus == "processing" || item.ProcessingStatus == "failed") && !item.CreatedAt.After(now.Add(-AbandonedUploadAge)) {
		return !snapshot.isReferenced(item.ID)
	}
	return !item.TrashedAt.IsZero() &&
		!item.PurgeAfter.IsZero() &&
		!item.PurgeAfter.After(now) &&
		!snapshot.isReferenced(item.ID)
}

func shouldTrashLifecycleMedia(item models.MediaAttachment, snapshot *protectionSnapshot) bool {
	return item.TrashedAt.IsZero() &&
		item.RetentionClass == RetentionTemporary &&
		!snapshot.isOrganized(item.ID) &&
		!snapshot.isReferenced(item.ID) &&
		!snapshot.isShown(item.ID)
}

func loadMediaForUpdate(ctx context.Context, tx bun.Tx, workspaceID string, ids []string) ([]models.MediaAttachment, error) {
	ids = uniqueIDs(ids)
	if len(ids) == 0 {
		return nil, nil
	}
	var media []models.MediaAttachment
	query := tx.NewSelect().Model(&media).
		Where("workspace_id = ? AND id IN (?)", workspaceID, bun.List(ids)).
		Order("id ASC")
	query = query.For("UPDATE")
	if err := query.Scan(ctx); err != nil {
		return nil, err
	}
	return media, nil
}

func loadProtectionSnapshot(ctx context.Context, tx bun.Tx, workspaceID string, candidateIDs []string, now time.Time) (*protectionSnapshot, error) {
	candidateIDs = uniqueIDs(candidateIDs)
	snapshot := &protectionSnapshot{
		referenced: make(map[string]struct{}, len(candidateIDs)),
		originals:  make(map[string]struct{}, len(candidateIDs)),
		organized:  make(map[string]struct{}, len(candidateIDs)),
		shown:      make(map[string]struct{}, len(candidateIDs)),
	}
	if len(candidateIDs) == 0 {
		return snapshot, nil
	}
	if err := snapshot.loadNormalized(ctx, tx, workspaceID, candidateIDs); err != nil {
		return nil, err
	}
	if err := snapshot.loadJSON(ctx, tx, workspaceID, candidateIDs); err != nil {
		return nil, err
	}
	if err := snapshot.loadOpenReviews(ctx, tx, workspaceID, candidateIDs, now); err != nil {
		return nil, err
	}
	return snapshot, nil
}

// PublicationProtectedSQL is true for a publication (aliased as p) whose media
// must not be trashed or purged: unpublished posts, and failed posts that still
// have a scheduled, publishing or automatically retrying destination or an active
// primary publish job.
const PublicationProtectedSQL = `(
	LOWER(BTRIM(p.status)) NOT IN ('published', 'failed') OR
	(LOWER(BTRIM(p.status)) = 'failed' AND (
		EXISTS (
			SELECT 1 FROM renditions r WHERE r.publication_id = p.id
			AND (r.status IN ('scheduled', 'publishing') OR (r.status = 'failed' AND r.error_retryable))
		)
		OR EXISTS (
			SELECT 1 FROM jobs j WHERE j.type = '` + jobregistry.TypePublishPublication + `'
			AND j.scope_id = p.id
			AND j.status IN ('pending', 'processing')
			AND COALESCE(j.payload ->> 'action', '') = ''
		)
	))
)`

// A failed destination can mark the whole post failed while a later
// destination is still queued or retrying. Apply the same rule to attachments
// and settings.
const mediaOwnersSQL = `media_owners AS NOT MATERIALIZED (
	SELECT p.id, p.workspace_id, ` + PublicationProtectedSQL + ` AS protected
	FROM publications p
)`

func (snapshot *protectionSnapshot) loadNormalized(
	ctx context.Context,
	tx bun.Tx,
	workspaceID string,
	candidateIDs []string,
) error {
	values := strings.TrimSuffix(strings.Repeat("(?),", len(candidateIDs)), ",")
	query := fmt.Sprintf(`
		WITH candidate_media(media_id) AS (VALUES %s),
		batch_scope(workspace_id) AS (VALUES (?)), `+mediaOwnersSQL+`
		SELECT protection_kind, media_id FROM (
			SELECT 'organized' AS protection_kind, assignment.media_id
			FROM media_tag_assignments assignment
			JOIN media_tags tag ON tag.id = assignment.tag_id
			JOIN candidate_media candidate ON candidate.media_id = assignment.media_id
			WHERE tag.workspace_id = (SELECT workspace_id FROM batch_scope)
			UNION
			SELECT 'organized', item.media_id
			FROM media_collection_items item
			JOIN media_collections collection ON collection.id = item.collection_id
			JOIN candidate_media candidate ON candidate.media_id = item.media_id
			WHERE collection.workspace_id = (SELECT workspace_id FROM batch_scope)
			UNION
            SELECT 'reference', reference.media_id
            FROM screenshot_template_media_references reference
            JOIN screenshot_template_designs design ON design.id = reference.design_id
            JOIN candidate_media candidate ON candidate.media_id = reference.media_id
            WHERE design.workspace_id = (SELECT workspace_id FROM batch_scope)
            UNION
            SELECT 'reference', reference.media_id
            FROM screenshot_template_recipe_media_references reference
            JOIN media_generation_recipes recipe ON recipe.media_id = reference.export_media_id
            JOIN candidate_media candidate ON candidate.media_id = reference.media_id
            WHERE recipe.workspace_id = (SELECT workspace_id FROM batch_scope)
            UNION
			SELECT 'reference', font.media_id
			FROM brand_fonts font
			JOIN brand_kits kit ON kit.id = font.brand_kit_id
			JOIN candidate_media candidate ON candidate.media_id = font.media_id
			WHERE kit.workspace_id = (SELECT workspace_id FROM batch_scope)
			UNION
			SELECT 'reference', reference.media_id
			FROM design_media_references reference
			JOIN design_documents document ON document.id = reference.design_document_id
			JOIN candidate_media candidate ON candidate.media_id = reference.media_id
			WHERE document.workspace_id = (SELECT workspace_id FROM batch_scope) AND document.deleted_at IS NULL
			UNION
			SELECT 'reference', reference.media_id
			FROM design_revision_media_references reference
			JOIN design_revisions revision ON revision.id = reference.revision_id
			JOIN design_documents document ON document.id = revision.design_document_id
			JOIN candidate_media candidate ON candidate.media_id = reference.media_id
			WHERE document.workspace_id = (SELECT workspace_id FROM batch_scope) AND document.deleted_at IS NULL
			UNION
			SELECT 'reference', reference.media_id
			FROM design_template_media_references reference
			JOIN design_templates template ON template.id = reference.design_template_id
			JOIN candidate_media candidate ON candidate.media_id = reference.media_id
			WHERE template.workspace_id = (SELECT workspace_id FROM batch_scope)

			UNION
			SELECT 'reference', document.cover_preview_media_id
			FROM design_documents document
			JOIN candidate_media candidate ON candidate.media_id = document.cover_preview_media_id
			WHERE document.workspace_id = (SELECT workspace_id FROM batch_scope) AND document.deleted_at IS NULL
			UNION
			SELECT 'reference', page.preview_media_id
			FROM design_pages page
			JOIN design_documents document ON document.id = page.design_document_id
			JOIN candidate_media candidate ON candidate.media_id = page.preview_media_id
			WHERE document.workspace_id = (SELECT workspace_id FROM batch_scope) AND document.deleted_at IS NULL
			UNION
			SELECT 'reference', page.latest_export_media_id
			FROM design_pages page
			JOIN design_documents document ON document.id = page.design_document_id
			JOIN candidate_media candidate ON candidate.media_id = page.latest_export_media_id
			WHERE document.workspace_id = (SELECT workspace_id FROM batch_scope) AND document.deleted_at IS NULL
			UNION
			SELECT 'reference', template.preview_media_id
			FROM design_templates template
			JOIN candidate_media candidate ON candidate.media_id = template.preview_media_id
			WHERE template.workspace_id = (SELECT workspace_id FROM batch_scope)
			UNION
			SELECT 'reference', asset.media_id
			FROM project_assets asset
			JOIN video_projects project ON project.id = asset.project_id
			JOIN candidate_media candidate ON candidate.media_id = asset.media_id
			WHERE project.workspace_id = (SELECT workspace_id FROM batch_scope)

			UNION
			SELECT 'original', child.parent_media_id
			FROM media_attachments child
			JOIN candidate_media candidate ON candidate.media_id = child.parent_media_id
			WHERE child.workspace_id = (SELECT workspace_id FROM batch_scope) AND child.parent_media_id <> ''
			UNION
			SELECT 'reference', asset.media_id
			FROM publication_assets asset
			JOIN media_owners publication ON publication.id = asset.publication_id
			JOIN candidate_media candidate ON candidate.media_id = asset.media_id
			WHERE publication.workspace_id = (SELECT workspace_id FROM batch_scope) AND publication.protected
			UNION
			SELECT 'reference', segment_media.media_id
			FROM publication_segment_media segment_media
			JOIN publication_segments segment ON segment.id = segment_media.segment_id
			JOIN media_owners publication ON publication.id = segment.publication_id
			JOIN candidate_media candidate ON candidate.media_id = segment_media.media_id
			WHERE publication.workspace_id = (SELECT workspace_id FROM batch_scope) AND publication.protected
			UNION
			SELECT 'reference', rendition_media.media_id
			FROM rendition_media
			JOIN renditions rendition ON rendition.id = rendition_media.rendition_id
			JOIN media_owners publication ON publication.id = rendition.publication_id
			JOIN candidate_media candidate ON candidate.media_id = rendition_media.media_id
			WHERE publication.workspace_id = (SELECT workspace_id FROM batch_scope) AND publication.protected
			UNION
			SELECT 'reference', segment_media.media_id
			FROM rendition_segment_media segment_media
			JOIN rendition_segments segment ON segment.id = segment_media.rendition_segment_id
			JOIN renditions rendition ON rendition.id = segment.rendition_id
			JOIN media_owners publication ON publication.id = rendition.publication_id
			JOIN candidate_media candidate ON candidate.media_id = segment_media.media_id
			WHERE publication.workspace_id = (SELECT workspace_id FROM batch_scope) AND publication.protected
			UNION
			SELECT 'reference', relation.related_media_id
			FROM rendition_media_delivery_relations relation
			JOIN rendition_media_deliveries delivery
			  ON delivery.rendition_id = relation.rendition_id
			 AND delivery.media_id = relation.delivery_media_id
			 AND delivery.workspace_id = relation.workspace_id
			JOIN media_owners publication ON publication.id = delivery.publication_id
			JOIN candidate_media candidate ON candidate.media_id = relation.related_media_id
			WHERE publication.workspace_id = (SELECT workspace_id FROM batch_scope) AND publication.protected
			UNION
			SELECT 'shown', media.id
			FROM media_attachments media
			JOIN candidate_media candidate ON candidate.media_id = media.id
			WHERE media.mime_type LIKE 'image/%%' AND (
				EXISTS (SELECT 1 FROM publication_assets link WHERE link.media_id = media.id)
				OR EXISTS (SELECT 1 FROM publication_segment_media link WHERE link.media_id = media.id)
				OR EXISTS (SELECT 1 FROM rendition_media link WHERE link.media_id = media.id)
				OR EXISTS (SELECT 1 FROM rendition_segment_media link WHERE link.media_id = media.id)
			)
		) AS protected_media`, values)
	args := make([]any, 0, len(candidateIDs)+1)
	for _, id := range candidateIDs {
		args = append(args, id)
	}
	args = append(args, workspaceID)
	var rows []protectionRow
	if err := tx.NewRaw(query, args...).Scan(ctx, &rows); err != nil {
		return fmt.Errorf("load normalized media protection set: %w", err)
	}
	for _, row := range rows {
		switch row.Kind {
		case "organized":
			snapshot.organized[row.MediaID] = struct{}{}
		case "reference":
			snapshot.referenced[row.MediaID] = struct{}{}
		case "shown":
			snapshot.shown[row.MediaID] = struct{}{}
		case "original":
			snapshot.originals[row.MediaID] = struct{}{}
		default:
			return fmt.Errorf("load normalized media protection set: unknown kind %q", row.Kind)
		}
	}
	return nil
}

func (snapshot *protectionSnapshot) loadJSON(
	ctx context.Context,
	tx bun.Tx,
	workspaceID string,
	candidateIDs []string,
) error {
	// Ship only settings whose indexed media references overlap a candidate;
	// the Go walker still validates and filters the exact reference keys.
	candidates := pgdialect.Array(candidateIDs)
	var rows []jsonReferenceRow
	err := tx.NewRaw(`WITH `+mediaOwnersSQL+`
		SELECT 'rendition_settings' AS reference_kind, rendition.id AS owner_id,
		       publication.protected AS protected, rendition.settings_json AS payload
		FROM renditions rendition
		JOIN media_owners publication ON publication.id = rendition.publication_id
		WHERE publication.workspace_id = ? AND rendition.settings_json <> '{}'::jsonb
		  AND public.openpost_settings_media_refs(rendition.settings_json) && ?
		UNION ALL
		SELECT 'publication_segment_settings', segment.id, publication.protected, segment.settings_json
		FROM publication_segments segment
		JOIN media_owners publication ON publication.id = segment.publication_id
		WHERE publication.workspace_id = ? AND segment.settings_json <> '{}'::jsonb
		  AND public.openpost_settings_media_refs(segment.settings_json) && ?
		UNION ALL
		SELECT 'rendition_segment_settings', segment.id, publication.protected, segment.settings_json
		FROM rendition_segments segment
		JOIN renditions rendition ON rendition.id = segment.rendition_id
		JOIN media_owners publication ON publication.id = rendition.publication_id
		WHERE publication.workspace_id = ? AND segment.settings_json <> '{}'::jsonb
		  AND public.openpost_settings_media_refs(segment.settings_json) && ?
		UNION ALL
		SELECT 'publication_segment_media_settings', segment_media.segment_id || ':' || segment_media.media_id,
		       publication.protected, segment_media.settings_json
		FROM publication_segment_media segment_media
		JOIN publication_segments segment ON segment.id = segment_media.segment_id
		JOIN media_owners publication ON publication.id = segment.publication_id
		WHERE publication.workspace_id = ? AND segment_media.settings_json <> '{}'::jsonb
		  AND public.openpost_settings_media_refs(segment_media.settings_json) && ?
		UNION ALL
		SELECT 'rendition_segment_media_settings', segment_media.rendition_segment_id || ':' || segment_media.media_id,
		       publication.protected, segment_media.settings_json
		FROM rendition_segment_media segment_media
		JOIN rendition_segments segment ON segment.id = segment_media.rendition_segment_id
		JOIN renditions rendition ON rendition.id = segment.rendition_id
		JOIN media_owners publication ON publication.id = rendition.publication_id
		WHERE publication.workspace_id = ? AND segment_media.settings_json <> '{}'::jsonb
		  AND public.openpost_settings_media_refs(segment_media.settings_json) && ?
	`, workspaceID, candidates, workspaceID, candidates, workspaceID, candidates, workspaceID, candidates, workspaceID, candidates).Scan(ctx, &rows)
	if err != nil {
		return fmt.Errorf("load JSON media reference set: %w", err)
	}
	candidateSet := make(map[string]struct{}, len(candidateIDs))
	for _, id := range candidateIDs {
		candidateSet[id] = struct{}{}
	}
	for _, row := range rows {
		ids, decodeErr := settingMediaIDs(row.Payload)
		if decodeErr != nil {
			return fmt.Errorf("decode %s %s media references: %w", row.Kind, row.OwnerID, decodeErr)
		}
		if row.Protected {
			for _, id := range ids {
				if _, ok := candidateSet[id]; ok {
					snapshot.referenced[id] = struct{}{}
				}
			}
			continue
		}
		snapshot.legacyJSON = append(snapshot.legacyJSON, row)
	}
	return nil
}

func settingMediaIDs(raw string) ([]string, error) {
	if strings.TrimSpace(raw) == "" {
		raw = "{}"
	}
	var decoded any
	if err := json.Unmarshal([]byte(raw), &decoded); err != nil {
		return nil, err
	}
	ids := make([]string, 0)
	if err := walkSettingMedia(decoded, func(id string) { ids = append(ids, id) }); err != nil {
		return nil, err
	}
	return uniqueIDs(ids), nil
}

func walkSettingMedia(node any, visit func(string)) error {
	switch value := node.(type) {
	case map[string]any:
		for _, id := range settingx.CaptionMediaIDs(value) {
			visit(id)
		}
		for key, child := range value {
			if _, ok := settingMediaKeys[key]; ok {
				if child == nil {
					continue
				}
				id, ok := child.(string)
				if !ok {
					return fmt.Errorf("%s must be a string", key)
				}
				id = strings.TrimSpace(id)
				if id != "" && !strings.HasPrefix(id, "http://") && !strings.HasPrefix(id, "https://") {
					visit(id)
				}
				continue
			}
			if err := walkSettingMedia(child, visit); err != nil {
				return err
			}
		}
	case []any:
		for _, child := range value {
			if err := walkSettingMedia(child, visit); err != nil {
				return err
			}
		}
	}
	return nil
}

// isUsed reports whether a post, design, template, brand kit or project holds the media.
func (snapshot *protectionSnapshot) isUsed(mediaID string) bool {
	_, ok := snapshot.referenced[mediaID]
	return ok
}

// isReferenced also counts files made from the media, which keep it from being purged.
func (snapshot *protectionSnapshot) isReferenced(mediaID string) bool {
	_, original := snapshot.originals[mediaID]
	return original || snapshot.isUsed(mediaID)
}

// isShown reports a picture that a post still displays, whatever became of the
// post. Cleanup keeps it, because Calendar and Posts would lose the picture.
// A person can still delete it.
func (snapshot *protectionSnapshot) isShown(mediaID string) bool {
	_, ok := snapshot.shown[mediaID]
	return ok
}

func (snapshot *protectionSnapshot) isOrganized(mediaID string) bool {
	_, ok := snapshot.organized[mediaID]
	return ok
}

func purgeMediaBatch(
	ctx context.Context,
	tx bun.Tx,
	snapshot *protectionSnapshot,
	media []models.MediaAttachment,
) error {
	ids := make([]string, 0, len(media))
	remove := make(map[string]struct{}, len(media))
	for _, item := range media {
		ids = append(ids, item.ID)
		remove[item.ID] = struct{}{}
	}
	if err := releaseDeletedEditorMediaOwnership(ctx, tx, ids); err != nil {
		return err
	}
	if err := rewriteHistoricalJSONReferences(ctx, tx, snapshot.legacyJSON, remove); err != nil {
		return err
	}
	// Publication and Rendition media links cascade with the media row.
	result, err := tx.NewDelete().Model((*models.MediaAttachment)(nil)).
		Where("id IN (?)", bun.List(ids)).
		Exec(ctx)
	if err != nil {
		return err
	}
	deleted, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if deleted != int64(len(ids)) {
		return fmt.Errorf("purge media batch deleted %d of %d locked rows", deleted, len(ids))
	}
	return nil
}

func releaseDeletedEditorMediaOwnership(
	ctx context.Context,
	tx bun.Tx,
	mediaIDs []string,
) error {
	if len(mediaIDs) == 0 {
		return nil
	}
	if _, err := tx.NewDelete().Model((*models.DesignRevisionMediaReference)(nil)).
		Where("media_id IN (?)", bun.List(mediaIDs)).
		Where(`revision_id IN (
			SELECT revision.id
			FROM design_revisions revision
			JOIN design_documents document ON document.id = revision.design_document_id
			WHERE document.deleted_at IS NOT NULL
		)`).Exec(ctx); err != nil {
		return err
	}
	if _, err := tx.NewDelete().Model((*models.DesignMediaReference)(nil)).
		Where("media_id IN (?)", bun.List(mediaIDs)).
		Where(`design_document_id IN (
			SELECT id FROM design_documents WHERE deleted_at IS NOT NULL
		)`).Exec(ctx); err != nil {
		return err
	}
	return nil
}

func rewriteHistoricalJSONReferences(
	ctx context.Context,
	tx bun.Tx,
	rows []jsonReferenceRow,
	remove map[string]struct{},
) error {
	settingUpdates := map[string]map[string]string{
		"rendition_settings":                 {},
		"publication_segment_settings":       {},
		"rendition_segment_settings":         {},
		"publication_segment_media_settings": {},
		"rendition_segment_media_settings":   {},
	}
	for _, row := range rows {
		updates, ok := settingUpdates[row.Kind]
		if !ok {
			return fmt.Errorf("rewrite historical media references: unknown kind %q", row.Kind)
		}
		updated, changed, err := rewriteSettingMedia(row.Payload, remove)
		if err != nil {
			return fmt.Errorf("rewrite %s %s media references: %w", row.Kind, row.OwnerID, err)
		}
		if changed {
			updates[row.OwnerID] = updated
		}
	}
	for _, update := range []struct {
		table, idColumn, valueColumn string
		values                       map[string]string
	}{
		{table: "renditions", idColumn: "id", valueColumn: "settings_json", values: settingUpdates["rendition_settings"]},
		{table: "publication_segments", idColumn: "id", valueColumn: "settings_json", values: settingUpdates["publication_segment_settings"]},
		{table: "rendition_segments", idColumn: "id", valueColumn: "settings_json", values: settingUpdates["rendition_segment_settings"]},
		{table: "publication_segment_media", idColumn: "segment_id || ':' || media_id", valueColumn: "settings_json", values: settingUpdates["publication_segment_media_settings"]},
		{table: "rendition_segment_media", idColumn: "rendition_segment_id || ':' || media_id", valueColumn: "settings_json", values: settingUpdates["rendition_segment_media_settings"]},
	} {
		if err := applyJSONUpdates(ctx, tx, update.table, update.idColumn, update.valueColumn, update.values); err != nil {
			return err
		}
	}
	return nil
}

func rewriteSettingMedia(raw string, remove map[string]struct{}) (string, bool, error) {
	if strings.TrimSpace(raw) == "" {
		raw = "{}"
	}
	var decoded any
	if err := json.Unmarshal([]byte(raw), &decoded); err != nil {
		return "", false, err
	}
	changed, err := removeSettingMedia(decoded, remove)
	if err != nil || !changed {
		return raw, changed, err
	}
	encoded, err := json.Marshal(decoded)
	return string(encoded), true, err
}

func removeSettingMedia(node any, remove map[string]struct{}) (bool, error) {
	switch value := node.(type) {
	case map[string]any:
		return removeSettingMediaFromMap(value, remove)
	case []any:
		changed := false
		for _, child := range value {
			childChanged, err := removeSettingMedia(child, remove)
			if err != nil {
				return false, err
			}
			changed = changed || childChanged
		}
		return changed, nil
	default:
		return false, nil
	}
}

func removeSettingMediaFromMap(value map[string]any, remove map[string]struct{}) (bool, error) {
	changed := false
	if tracks, ok := value["caption_tracks"].([]any); ok {
		kept := slices.DeleteFunc(tracks, func(item any) bool {
			track, _ := item.(map[string]any)
			id, _ := track["media_id"].(string)
			_, drop := remove[strings.TrimSpace(id)]
			return drop
		})
		if len(kept) != len(tracks) {
			value["caption_tracks"] = kept
			changed = true
		}
	}
	for key, child := range value {
		if _, isMediaKey := settingMediaKeys[key]; isMediaKey {
			removeKey, err := shouldRemoveSettingMedia(key, child, remove)
			if err != nil {
				return false, err
			}
			if removeKey {
				delete(value, key)
				changed = true
			}
			continue
		}
		childChanged, err := removeSettingMedia(child, remove)
		if err != nil {
			return false, err
		}
		changed = changed || childChanged
	}
	return changed, nil
}

func shouldRemoveSettingMedia(key string, value any, remove map[string]struct{}) (bool, error) {
	if value == nil {
		return false, nil
	}
	id, ok := value.(string)
	if !ok {
		return false, fmt.Errorf("%s must be a string", key)
	}
	_, shouldRemove := remove[strings.TrimSpace(id)]
	return shouldRemove, nil
}

func applyJSONUpdates(
	ctx context.Context,
	tx bun.Tx,
	table, idColumn, valueColumn string,
	values map[string]string,
) error {
	if len(values) == 0 {
		return nil
	}
	ids := make([]string, 0, len(values))
	for id := range values {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	for start := 0; start < len(ids); start += jsonUpdateBatchSize {
		end := min(start+jsonUpdateBatchSize, len(ids))
		batch := ids[start:end]
		var statement strings.Builder
		fmt.Fprintf(&statement, "UPDATE %s SET %s = CASE %s", table, valueColumn, idColumn)
		args := make([]any, 0, len(batch)*3)
		for _, id := range batch {
			statement.WriteString(" WHEN ? THEN ?")
			args = append(args, id, values[id])
		}
		fmt.Fprintf(&statement, " ELSE %s END WHERE %s IN (", valueColumn, idColumn)
		for index, id := range batch {
			if index > 0 {
				statement.WriteByte(',')
			}
			statement.WriteByte('?')
			args = append(args, id)
		}
		statement.WriteByte(')')
		if _, err := tx.ExecContext(ctx, statement.String(), args...); err != nil {
			return fmt.Errorf("rewrite %s.%s media references: %w", table, valueColumn, err)
		}
	}
	return nil
}

// purgedMultipartUploads names the incomplete direct uploads of abandoned
// reservations. Their parts are not objects, so deleting the key leaves them.
func purgedMultipartUploads(media []models.MediaAttachment) []jobregistry.StorageMultipartUpload {
	var uploads []jobregistry.StorageMultipartUpload
	for _, item := range media {
		key := filepath.Base(strings.TrimSpace(item.FilePath))
		if item.MultipartUploadID == "" || key == "." || key == "" {
			continue
		}
		uploads = append(uploads, jobregistry.StorageMultipartUpload{Key: key, UploadID: item.MultipartUploadID})
	}
	return uploads
}

func purgedObjectKeys(media []models.MediaAttachment) []string {
	seen := make(map[string]struct{}, len(media)*4)
	objectKeys := make([]string, 0, len(media)*4)
	for _, item := range media {
		keys := make([]string, 0, 4)
		if filePath := strings.TrimSpace(item.FilePath); filePath != "" {
			if base := filepath.Base(filePath); base != "." {
				keys = append(keys, base)
			}
		}
		keys = append(keys, item.ThumbnailObjectKey)
		var thumbs struct {
			SM string `json:"sm"`
			MD string `json:"md"`
		}
		_ = json.Unmarshal([]byte(item.ThumbnailsJSON), &thumbs)
		keys = append(keys, thumbs.SM, thumbs.MD)
		for _, key := range keys {
			key = strings.TrimSpace(key)
			if key == "" {
				continue
			}
			if _, ok := seen[key]; ok {
				continue
			}
			seen[key] = struct{}{}
			objectKeys = append(objectKeys, key)
		}
	}
	sort.Strings(objectKeys)
	return objectKeys
}
