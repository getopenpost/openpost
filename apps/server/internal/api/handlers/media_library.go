package handlers

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/mediaanalysis"
	"github.com/openpost/backend/internal/services/medialifecycle"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/textsearch"
	"github.com/uptrace/bun"
)

func (h *MediaHandler) listMedia(ctx context.Context, input *ListMediaInput) (*ListMediaOutput, error) {
	userID := middleware.GetUserID(ctx)

	if input.WorkspaceID == "" {
		return nil, huma.Error400BadRequest(errWorkspaceIDRequired)
	}

	if err := requireWorkspaceLevel(ctx, h.db, input.WorkspaceID, userID, workspaceaccess.LevelRead); err != nil {
		return nil, err
	}

	limit := input.Limit
	if limit <= 0 || limit > 200 {
		limit = 50
	}

	query, err := h.buildListMediaQuery(input)
	if err != nil {
		return nil, err
	}

	total64, err := query.Count(ctx)
	total := int(total64)
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to count media")
	}
	if total == 0 {
		out := &ListMediaOutput{}
		out.Body.Media = []MediaListItem{}
		out.Body.Total = 0
		return out, nil
	}

	query = h.applyListMediaSort(query, input.Sort)

	var media []models.MediaAttachment
	err = query.Limit(int64(limit)).Offset(int64(input.Offset)).Scan(ctx, &media)
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to fetch media")
	}

	mediaIDs := make([]string, len(media))
	for i := range media {
		mediaIDs[i] = media[i].ID
	}
	usageByMedia, err := mediaUsageSummariesWithDB(ctx, h.db, input.WorkspaceID, mediaIDs)
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to check media usage")
	}
	tagsByMedia, err := h.mediaTagsByMedia(ctx, mediaIDs)
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to load media organization")
	}

	result := h.presentMediaList(media, usageByMedia, tagsByMedia)

	out := &ListMediaOutput{}
	out.Body.Media = result
	out.Body.Total = total
	return out, nil
}

func (h *MediaHandler) buildListMediaQuery(input *ListMediaInput) (*bun.SelectQuery, error) {
	query := h.db.NewSelect().Model(&models.MediaAttachment{}).
		Where("workspace_id = ?", input.WorkspaceID)
	query = excludeRetiredMediaReservations(query)
	query = applyListMediaLifecycleFilter(query, input)
	query = applyListMediaTextFilter(query, input)
	var err error
	query, err = applyListMediaDimensionFilter(query, input)
	if err != nil {
		return nil, err
	}
	query = applyListMediaFeatureFilter(query, input)
	return query, nil
}

// excludeRetiredMediaReservations hides unfinalized direct upload reservations
// (pending:% rows still uploading, processing, or retired after a dedupe or
// rejected file). They stay in the table until finalized or swept, but they
// never hold usable library media.
func excludeRetiredMediaReservations(query *bun.SelectQuery) *bun.SelectQuery {
	return query.Where(
		"NOT (COALESCE(file_hash, '') LIKE ? AND COALESCE(processing_status, '') IN (?, ?, ?))",
		"pending:%", mediaUploadingStatus, mediaProcessingStatus, mediaFailedStatus,
	)
}

func applyListMediaLifecycleFilter(query *bun.SelectQuery, input *ListMediaInput) *bun.SelectQuery {
	switch strings.TrimSpace(input.Lifecycle) {
	case "temporary":
		query = query.Where("retention_class = ? AND trashed_at IS NULL", medialifecycle.RetentionTemporary)
	case "trash":
		query = query.Where("trashed_at IS NOT NULL")
	case "all":
		// Used only by internal organization surfaces that explicitly ask for all states.
	default:
		query = query.Where("(retention_class = ? OR retention_class = '' OR retention_class IS NULL) AND trashed_at IS NULL", medialifecycle.RetentionLibrary)
	}
	assetKind := strings.TrimSpace(input.AssetKind)
	if assetKind == "" {
		assetKind = "library"
	}
	if assetKind != "all" {
		if assetKind == "library" {
			query = query.Where("(asset_kind = ? OR asset_kind = '' OR asset_kind IS NULL)", assetKind)
		} else {
			query = query.Where("asset_kind = ?", assetKind)
		}
	}
	return query
}

func applyListMediaTextFilter(query *bun.SelectQuery, input *ListMediaInput) *bun.SelectQuery {
	if search := strings.TrimSpace(input.Search); search != "" {
		predicate, args := textsearch.Library("id", input.WorkspaceID, search)
		query = query.Where(predicate, args...)
	}
	if mediaType := strings.TrimSpace(input.Type); mediaType != "" && mediaType != "all" {
		query = query.Where("dominant_type = ?", mediaType)
	}
	if source := strings.TrimSpace(input.Source); source != "" && source != "all" {
		query = query.Where("source = ?", source)
	}
	return query
}

func applyListMediaDimensionFilter(query *bun.SelectQuery, input *ListMediaInput) (*bun.SelectQuery, error) {
	switch input.Aspect {
	case "square":
		query = query.Where("width > 0 AND height > 0 AND ABS(width - height) <= (CASE WHEN width > height THEN width ELSE height END) * 0.02")
	case "portrait":
		query = query.Where("height > width")
	case "landscape":
		query = query.Where("width > height")
	}
	if input.MinWidth > 0 {
		query = query.Where("width >= ?", input.MinWidth)
	}
	if input.MinHeight > 0 {
		query = query.Where("height >= ?", input.MinHeight)
	}
	if input.MaxWidth > 0 {
		query = query.Where("width <= ?", input.MaxWidth)
	}
	if input.MaxHeight > 0 {
		query = query.Where("height <= ?", input.MaxHeight)
	}
	if value := strings.TrimSpace(input.DateFrom); value != "" {
		date, parseErr := time.Parse("2006-01-02", value)
		if parseErr != nil {
			return nil, huma.Error400BadRequest("date_from must use YYYY-MM-DD")
		}
		query = query.Where("created_at >= ?", date.UTC())
	}
	if value := strings.TrimSpace(input.DateTo); value != "" {
		date, parseErr := time.Parse("2006-01-02", value)
		if parseErr != nil {
			return nil, huma.Error400BadRequest("date_to must use YYYY-MM-DD")
		}
		query = query.Where("created_at < ?", date.UTC().AddDate(0, 0, 1))
	}
	return query, nil
}

var mediaUsedConditions = []string{
	"EXISTS (SELECT 1 FROM publication_segment_media psm WHERE psm.media_id = media_attachment.id)",
	"EXISTS (SELECT 1 FROM rendition_segment_media rsm WHERE rsm.media_id = media_attachment.id)",
	"EXISTS (SELECT 1 FROM rendition_media rm WHERE rm.media_id = media_attachment.id)",
	"EXISTS (SELECT 1 FROM publication_assets pa WHERE pa.media_id = media_attachment.id)",
	"EXISTS (SELECT 1 FROM renditions r WHERE r.settings_json <> '{}'::jsonb AND public.openpost_settings_media_refs(r.settings_json) && ARRAY[media_attachment.id]::text[])",
	"EXISTS (SELECT 1 FROM publication_segments ps WHERE ps.settings_json <> '{}'::jsonb AND public.openpost_settings_media_refs(ps.settings_json) && ARRAY[media_attachment.id]::text[])",
	"EXISTS (SELECT 1 FROM rendition_segments rs WHERE rs.settings_json <> '{}'::jsonb AND public.openpost_settings_media_refs(rs.settings_json) && ARRAY[media_attachment.id]::text[])",
	"EXISTS (SELECT 1 FROM publication_segment_media psm WHERE psm.settings_json <> '{}'::jsonb AND public.openpost_settings_media_refs(psm.settings_json) && ARRAY[media_attachment.id]::text[])",
	"EXISTS (SELECT 1 FROM rendition_segment_media rsm WHERE rsm.settings_json <> '{}'::jsonb AND public.openpost_settings_media_refs(rsm.settings_json) && ARRAY[media_attachment.id]::text[])",
	"EXISTS (SELECT 1 FROM design_media_references r JOIN design_documents d ON d.id = r.design_document_id WHERE r.media_id = media_attachment.id AND d.deleted_at IS NULL)",
	"EXISTS (SELECT 1 FROM design_revision_media_references r JOIN design_revisions v ON v.id = r.revision_id JOIN design_documents d ON d.id = v.design_document_id WHERE r.media_id = media_attachment.id AND d.deleted_at IS NULL)",
	"EXISTS (SELECT 1 FROM design_template_media_references r WHERE r.media_id = media_attachment.id)",
	"EXISTS (SELECT 1 FROM screenshot_template_media_references r WHERE r.media_id = media_attachment.id)",
	"EXISTS (SELECT 1 FROM screenshot_template_recipe_media_references r WHERE r.media_id = media_attachment.id)",
	"EXISTS (SELECT 1 FROM brand_fonts bf WHERE bf.media_id = media_attachment.id)",
	"EXISTS (SELECT 1 FROM design_documents d WHERE d.cover_preview_media_id = media_attachment.id AND d.deleted_at IS NULL)",
	"EXISTS (SELECT 1 FROM design_pages p JOIN design_documents d ON d.id = p.design_document_id WHERE p.preview_media_id = media_attachment.id AND d.deleted_at IS NULL)",
	"EXISTS (SELECT 1 FROM design_pages p JOIN design_documents d ON d.id = p.design_document_id WHERE p.latest_export_media_id = media_attachment.id AND d.deleted_at IS NULL)",
	"EXISTS (SELECT 1 FROM design_templates t WHERE t.preview_media_id = media_attachment.id)",
}

func applyListMediaFeatureFilter(query *bun.SelectQuery, input *ListMediaInput) *bun.SelectQuery {
	tagIDs := uniqueMediaFilterValues(input.TagID, input.TagIDs)
	for _, tagID := range tagIDs {
		query = query.Where("EXISTS (SELECT 1 FROM media_tag_assignments mta WHERE mta.media_id = media_attachment.id AND mta.tag_id = ?)", tagID)
	}
	if input.Untagged {
		query = query.Where("NOT EXISTS (SELECT 1 FROM media_tag_assignments mta WHERE mta.media_id = media_attachment.id)")
	}
	switch input.Filter {
	case "favorites":
		query = query.Where("is_favorite = ?", true)
	case "used":
		query = query.Where("(" + strings.Join(mediaUsedConditions, " OR ") + ")")
	case "unused":
		for _, condition := range mediaUsedConditions {
			query = query.Where("NOT " + condition)
		}
	}
	return query
}

func (h *MediaHandler) applyListMediaSort(query *bun.SelectQuery, sort string) *bun.SelectQuery {
	switch sort {
	case "oldest":
		query = query.OrderExpr("created_at ASC, id ASC")
	case mediaSortSize:
		query = query.OrderExpr("size DESC, id DESC")
	case "name":
		query = query.OrderExpr("LOWER(original_filename) ASC, id ASC")
	case "recently_used":
		query = query.OrderExpr("COALESCE(last_used_at, created_at) DESC, id DESC")
	default:
		query = query.OrderExpr("created_at DESC, id DESC")
	}
	return query
}

func (h *MediaHandler) presentMediaList(media []models.MediaAttachment, usageByMedia map[string]mediaUsageSummary, tagsByMedia map[string][]string) []MediaListItem {
	result := make([]MediaListItem, len(media))
	for i, m := range media {
		usage := usageByMedia[m.ID]

		var thumbs Thumbnails
		if m.ThumbnailsJSON != "" {
			if err := json.Unmarshal([]byte(m.ThumbnailsJSON), &thumbs); err != nil {
				thumbs = Thumbnails{}
			}
		}

		result[i] = MediaListItem{
			ID:                 m.ID,
			WorkspaceID:        m.WorkspaceID,
			MimeType:           m.MimeType,
			Size:               m.Size,
			OriginalFilename:   m.OriginalFilename,
			Width:              m.Width,
			Height:             m.Height,
			AltText:            m.AltText,
			IsFavorite:         m.IsFavorite,
			CreatedAt:          m.CreatedAt.Format(time.RFC3339),
			URL:                "/media/" + m.ID,
			ThumbnailURL:       "",
			UsageCount:         usage.Total,
			CanDelete:          usage.Blocking == 0,
			ProcessingStatus:   m.ProcessingStatus,
			DurationMS:         m.DurationMS,
			FrameRate:          m.FrameRate,
			ContainerFormat:    m.ContainerFormat,
			VideoCodec:         m.VideoCodec,
			VideoProfile:       m.VideoProfile,
			AudioCodec:         m.AudioCodec,
			PixelFormat:        m.PixelFormat,
			ColorSpace:         m.ColorSpace,
			BitRate:            m.BitRate,
			Rotation:           m.Rotation,
			AudioChannels:      m.AudioChannels,
			ProcessingProgress: m.ProcessingProgress,
			AnalysisStatus:     m.AnalysisStatus,
			AnalysisError:      m.AnalysisError,
			PosterThumbnailURL: mediaPosterURL(m),
			PublicURLCheckedAt: formatMediaTime(m.PublicURLCheckedAt),
			PublicURLStatus:    m.PublicURLStatus,
			PublicURLError:     m.PublicURLError,
			Source:             cmp.Or(m.Source, "upload"),
			AssetKind:          cmp.Or(m.AssetKind, "library"),
			ParentMediaID:      m.ParentMediaID,
			DesignDocumentID:   m.DesignDocumentID,
			DesignPageID:       m.DesignPageID,
			Tags:               tagsByMedia[m.ID],
			RetentionClass:     cmp.Or(m.RetentionClass, medialifecycle.RetentionLibrary),
			LastUsedAt:         formatMediaTime(m.LastUsedAt),
			TrashedAt:          formatMediaTime(m.TrashedAt),
			PurgeAfter:         formatMediaTime(m.PurgeAfter),
			TrashReason:        m.TrashReason,
		}
		switch {
		case thumbs.SM != "":
			result[i].ThumbnailURL = "/media/" + m.ID + "/thumb/sm"
		case strings.HasPrefix(m.MimeType, "video/"):
			result[i].ThumbnailURL = result[i].PosterThumbnailURL
		case strings.HasPrefix(m.MimeType, "image/"):
			result[i].ThumbnailURL = result[i].URL
		}
	}
	return result
}

func (h *MediaHandler) getMediaStorage(ctx context.Context, input *GetMediaStorageInput) (*GetMediaStorageOutput, error) {
	if input.WorkspaceID == "" {
		return nil, huma.Error400BadRequest(errWorkspaceIDRequired)
	}
	if err := requireWorkspaceLevel(ctx, h.db, input.WorkspaceID, middleware.GetUserID(ctx), workspaceaccess.LevelRead); err != nil {
		return nil, err
	}
	var storageUsage struct {
		UsedBytes     int64 `bun:"used_bytes"`
		AssetCount    int   `bun:"asset_count"`
		InternalBytes int64 `bun:"internal_bytes"`
	}
	err := h.db.NewSelect().Model((*models.MediaAttachment)(nil)).
		ColumnExpr(`COALESCE(SUM(CASE WHEN asset_kind NOT IN ('design_preview', 'template_preview') THEN size ELSE 0 END), 0) AS used_bytes`).
		ColumnExpr(`COALESCE(SUM(CASE WHEN asset_kind NOT IN ('design_preview', 'template_preview') THEN 1 ELSE 0 END), 0) AS asset_count`).
		ColumnExpr(`COALESCE(SUM(CASE WHEN asset_kind IN ('design_preview', 'template_preview') THEN size ELSE 0 END), 0) AS internal_bytes`).
		Where("workspace_id = ?", input.WorkspaceID).
		Scan(ctx, &storageUsage)
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to load media storage usage")
	}
	out := &GetMediaStorageOutput{}
	out.Body.UsedBytes = storageUsage.UsedBytes
	out.Body.AssetCount = storageUsage.AssetCount
	out.Body.InternalBytes = storageUsage.InternalBytes
	out.Body.DirectUploadSupported = h.supportsUploadSessions()
	// Representative inputs select each branch of the upload admission rules.
	out.Body.UploadLimits = MediaUploadLimits{
		DefaultBytes:   mediaUploadSizeLimit("", "upload.bin", "application/octet-stream"),
		VideoBytes:     mediaUploadSizeLimit("", "upload.mp4", "video/mp4"),
		BrandFontBytes: mediaUploadSizeLimit("brand_font", "font.woff2", "font/woff2"),
	}
	return out, nil
}

func (h *MediaHandler) loadLibraryMedia(ctx context.Context, id string, level workspaceaccess.Level) (models.MediaAttachment, error) {
	var media models.MediaAttachment
	if err := h.db.NewSelect().Model(&media).Where("id = ?", id).Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return media, huma.Error404NotFound(errMediaNotFound)
		}
		return media, huma.Error500InternalServerError("failed to fetch media")
	}
	return media, requireWorkspaceLevel(ctx, h.db, media.WorkspaceID, middleware.GetUserID(ctx), level)
}

func (h *MediaHandler) getMediaUsage(ctx context.Context, input *GetMediaUsageInput) (*GetMediaUsageOutput, error) {
	media, err := h.loadLibraryMedia(ctx, input.PathID, workspaceaccess.LevelRead)
	if err != nil {
		return nil, err
	}
	publications, err := h.publicationsUsingMedia(ctx, media.WorkspaceID, input.PathID)
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to fetch usage")
	}

	usage := make([]MediaUsageItem, 0, len(publications))
	for _, publication := range publications {
		content := publication.SourceText
		if strings.TrimSpace(content) == "" {
			content = publication.Title
		}
		if len(content) > 100 {
			content = content[:100] + "..."
		}
		scheduled := ""
		if !publication.ScheduledAt.IsZero() {
			scheduled = publication.ScheduledAt.Format(time.RFC3339)
		}
		usage = append(usage, MediaUsageItem{
			Kind:          "publication",
			ID:            publication.ID,
			Label:         content,
			PublicationID: publication.ID,
			Content:       content,
			Status:        publication.Status,
			Scheduled:     scheduled,
		})
	}
	otherUsage, err := h.nonPublicationMediaUsage(ctx, media.WorkspaceID, input.PathID)
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to fetch OpenPost Image Editor media usage")
	}
	usage = append(usage, otherUsage...)

	out := &GetMediaUsageOutput{}
	out.Body.Usage = usage
	out.Body.Count = len(usage)
	return out, nil
}

func (h *MediaHandler) deleteMedia(ctx context.Context, input *DeleteMediaInput) (*DeleteMediaOutput, error) {
	media, err := h.loadLibraryMedia(ctx, input.PathID, workspaceaccess.LevelEdit)
	if err != nil {
		return nil, err
	}
	if err := h.trashMedia(ctx, media); err != nil {
		return nil, err
	}
	out := &DeleteMediaOutput{}
	out.Body.Message = "media moved to Trash"
	return out, nil
}

func (h *MediaHandler) trashMedia(ctx context.Context, media models.MediaAttachment) error {
	usage, err := h.mediaUsageSummary(ctx, media.WorkspaceID, media.ID)
	if err != nil {
		return huma.Error500InternalServerError("failed to check usage")
	}
	if usage.Blocking > 0 {
		return huma.Error400BadRequest("cannot delete media while it is used by a draft, design, template, or brand kit")
	}

	trashed, err := medialifecycle.NewService(h.db, h.storage).TrashManual(ctx, media.ID, media.WorkspaceID)
	if err != nil {
		return huma.Error500InternalServerError("failed to move media to Trash")
	}
	if !trashed {
		return huma.Error400BadRequest("This media is used by a scheduled or in-progress post. Remove it from those posts, then delete it.")
	}
	return nil
}

func (h *MediaHandler) restoreMedia(ctx context.Context, input *RestoreMediaInput) (*RestoreMediaOutput, error) {
	media, err := h.loadLibraryMedia(ctx, input.PathID, workspaceaccess.LevelEdit)
	if err != nil {
		return nil, err
	}
	restored, err := medialifecycle.NewService(h.db, h.storage).Restore(ctx, media.ID, media.WorkspaceID)
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to restore media")
	}
	if !restored {
		return nil, huma.Error400BadRequest("media is not in Trash")
	}
	out := &RestoreMediaOutput{}
	out.Body.Message = "media restored"
	return out, nil
}

func (h *MediaHandler) batchDeleteMedia(ctx context.Context, input *BatchDeleteMediaInput) (*BatchDeleteMediaOutput, error) {
	if len(input.Body.MediaIDs) == 0 {
		return nil, huma.Error400BadRequest("Select at least one media item.")
	}

	if len(input.Body.MediaIDs) > 100 {
		return nil, huma.Error400BadRequest("You can change at most 100 media items at once. Select fewer items and try again.")
	}

	deleted := h.trashLibraryMedia(ctx, input.Body.MediaIDs)
	out := &BatchDeleteMediaOutput{}
	out.Body.FailedIDs = []string{}
	for _, mediaID := range input.Body.MediaIDs {
		if deleted[mediaID] {
			out.Body.Deleted++
			continue
		}
		out.Body.FailedIDs = append(out.Body.FailedIDs, mediaID)
	}
	return out, nil
}

// trashLibraryMedia moves the files nothing uses to Trash, one transaction per
// Workspace, and returns the ones that are there now. A file that is missing,
// in use or out of reach for the caller is simply not among them.
func (h *MediaHandler) trashLibraryMedia(ctx context.Context, mediaIDs []string) map[string]bool {
	done := map[string]bool{}
	var loaded []models.MediaAttachment
	if err := h.db.NewSelect().Model(&loaded).Column("id", "workspace_id", "trashed_at").Where("id IN (?)", bun.List(mediaIDs)).Scan(ctx); err != nil {
		return done
	}
	byWorkspace := map[string][]models.MediaAttachment{}
	for _, item := range loaded {
		byWorkspace[item.WorkspaceID] = append(byWorkspace[item.WorkspaceID], item)
	}
	for workspaceID, items := range byWorkspace {
		if requireWorkspaceLevel(ctx, h.db, workspaceID, middleware.GetUserID(ctx), workspaceaccess.LevelEdit) != nil {
			continue
		}
		var active []string
		for _, item := range items {
			// Replaying a batch after a lost response succeeds for items already in Trash.
			if item.TrashedAt.IsZero() {
				active = append(active, item.ID)
			} else {
				done[item.ID] = true
			}
		}
		trashed, err := h.trashUnusedMedia(ctx, workspaceID, active)
		if err != nil {
			continue
		}
		for _, id := range trashed {
			done[id] = true
		}
	}
	return done
}

func (h *MediaHandler) trashUnusedMedia(ctx context.Context, workspaceID string, mediaIDs []string) ([]string, error) {
	if len(mediaIDs) == 0 {
		return nil, nil
	}
	var trashed []string
	err := medialifecycle.RunSerializable(ctx, h.db, func(txCtx context.Context, tx bun.Tx) error {
		summaries, err := mediaUsageSummariesWithDB(txCtx, tx, workspaceID, mediaIDs)
		if err != nil {
			return err
		}
		unused := slices.DeleteFunc(slices.Clone(mediaIDs), func(id string) bool { return summaries[id].Blocking > 0 })
		result, err := medialifecycle.TrashManualBatchInTx(txCtx, tx, workspaceID, unused)
		if err != nil {
			return err
		}
		trashed = slices.Concat(slices.Collect(maps.Keys(result.Trashed)), slices.Collect(maps.Keys(result.AlreadyTrashed)))
		return nil
	})
	return trashed, err
}

func (h *MediaHandler) updateMediaFavorite(ctx context.Context, input *UpdateMediaFavoriteInput) (*UpdateMediaFavoriteOutput, error) {
	media, err := h.loadLibraryMedia(ctx, input.PathID, workspaceaccess.LevelEdit)
	if err != nil {
		return nil, err
	}
	favorite := !media.IsFavorite
	updated, err := applyMediaUpdateWithDB(ctx, h.db, media, &favorite, nil, nil)
	if err != nil {
		return nil, err
	}

	out := &UpdateMediaFavoriteOutput{}
	out.Body.IsFavorite = updated.IsFavorite
	return out, nil
}

func applyMediaUpdateWithDB(
	ctx context.Context,
	db bun.IDB,
	media models.MediaAttachment,
	favorite *bool,
	altText *string,
	originalFilename *string,
) (models.MediaAttachment, error) {
	columns := make([]string, 0, 4)
	if favorite != nil {
		media.IsFavorite = *favorite
		columns = append(columns, "is_favorite")
		if media.IsFavorite {
			media.RetentionClass = medialifecycle.RetentionLibrary
			columns = append(columns, "retention_class")
		}
	}
	if altText != nil {
		media.AltText = strings.TrimSpace(*altText)
		columns = append(columns, "alt_text")
	}
	if originalFilename != nil {
		filename, filenameErr := normalizeMediaFilename(media.OriginalFilename, *originalFilename)
		if filenameErr != nil {
			return media, huma.Error400BadRequest(filenameErr.Error())
		}
		media.OriginalFilename = filename
		columns = append(columns, "original_filename")
	}
	if len(columns) == 0 {
		return media, nil
	}
	if _, err := db.NewUpdate().Model(&media).Column(columns...).Where("id = ?", media.ID).Exec(ctx); err != nil {
		return media, huma.Error500InternalServerError("failed to update media")
	}
	return media, nil
}

func (h *MediaHandler) updateMedia(ctx context.Context, input *UpdateMediaInput) (*UpdateMediaOutput, error) {
	media, err := h.loadLibraryMedia(ctx, input.PathID, workspaceaccess.LevelEdit)
	if err != nil {
		return nil, err
	}
	if input.Body.AltText == nil && input.Body.OriginalFilename == nil {
		return nil, huma.Error400BadRequest("alt_text or original_filename is required")
	}
	if _, err := applyMediaUpdateWithDB(ctx, h.db, media, nil, input.Body.AltText, input.Body.OriginalFilename); err != nil {
		return nil, err
	}

	out := &UpdateMediaOutput{}
	out.Body.Message = "media updated successfully"
	return out, nil
}

func (h *MediaHandler) retryMediaAnalysis(ctx context.Context, input *RetryMediaAnalysisInput) (*RetryMediaAnalysisOutput, error) {
	media, err := h.loadLibraryMedia(ctx, input.PathID, workspaceaccess.LevelEdit)
	if err != nil {
		return nil, err
	}
	if !strings.HasPrefix(media.MimeType, "video/") {
		return nil, huma.Error400BadRequest("only video media can be analyzed")
	}
	if h.video == nil {
		return nil, huma.Error500InternalServerError("video processing is not configured")
	}
	if _, err := h.db.NewUpdate().
		Model((*models.MediaAttachment)(nil)).
		Set("processing_status = ?", mediaProcessingStatus).
		Set("processing_progress = 0").
		Set("analysis_status = ?", mediaanalysis.AnalysisStatusPending).
		Set("analysis_error = ''").
		Where("id = ?", media.ID).
		Exec(ctx); err != nil {
		return nil, huma.Error500InternalServerError("failed to reset video analysis")
	}
	if err := h.video.EnqueueAnalysis(ctx, media.ID); err != nil {
		return nil, huma.Error500InternalServerError("failed to queue video analysis")
	}
	out := &RetryMediaAnalysisOutput{}
	out.Body.MediaID = media.ID
	out.Body.ProcessingStatus = mediaProcessingStatus
	out.Body.AnalysisStatus = mediaanalysis.AnalysisStatusPending
	return out, nil
}

func (h *MediaHandler) resolveMediaUploadTag(ctx context.Context, workspaceID, requestedTagID, assetKind string) (string, error) {
	if defaultMediaAssetKind(assetKind) != "library" {
		return "", nil
	}
	tagID := strings.TrimSpace(requestedTagID)
	if tagID == "" {
		return "", nil
	}
	var tag models.MediaTag
	if err := h.db.NewSelect().Model(&tag).Column("id", "workspace_id").Where("id = ?", tagID).Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return "", huma.Error400BadRequest("media tag not found")
		}
		return "", huma.Error500InternalServerError("failed to load media tag")
	}
	if tag.WorkspaceID != workspaceID {
		return "", huma.Error400BadRequest("media tag must belong to this workspace")
	}
	return tag.ID, nil
}

func (h *MediaHandler) addMediaTag(ctx context.Context, tagID, mediaID string) error {
	return h.addMediaTagWithDB(ctx, h.db, tagID, mediaID)
}

func (h *MediaHandler) addMediaTagWithDB(ctx context.Context, db bun.IDB, tagID, mediaID string) error {
	if tagID == "" || mediaID == "" {
		return nil
	}
	assignment := &models.MediaTagAssignment{
		TagID:     tagID,
		MediaID:   mediaID,
		CreatedAt: time.Now().UTC(),
	}
	if _, err := db.NewInsert().Model(assignment).On("CONFLICT (tag_id, media_id) DO NOTHING").Exec(ctx); err != nil {
		return huma.Error500InternalServerError("failed to tag media")
	}
	if _, err := db.NewUpdate().Model((*models.MediaAttachment)(nil)).
		Set("retention_class = ?", medialifecycle.RetentionLibrary).
		Where("id = ?", mediaID).Exec(ctx); err != nil {
		return huma.Error500InternalServerError("failed to keep tagged media in the library")
	}
	return nil
}

func (h *MediaHandler) transferMediaTagAssignments(ctx context.Context, sourceMediaID, destinationMediaID string) error {
	if sourceMediaID == "" || destinationMediaID == "" || sourceMediaID == destinationMediaID {
		return nil
	}
	var assignments []models.MediaTagAssignment
	if err := h.db.NewSelect().Model(&assignments).Where("media_id = ?", sourceMediaID).Scan(ctx); err != nil {
		return huma.Error500InternalServerError("failed to load media tags")
	}
	for _, assignment := range assignments {
		if err := h.addMediaTag(ctx, assignment.TagID, destinationMediaID); err != nil {
			return err
		}
	}
	return nil
}

func uniqueMediaFilterValues(values ...string) []string {
	seen := make(map[string]struct{})
	result := make([]string, 0)
	for _, value := range values {
		for _, candidate := range strings.Split(value, ",") {
			candidate = strings.TrimSpace(candidate)
			if candidate == "" {
				continue
			}
			if _, exists := seen[candidate]; exists {
				continue
			}
			seen[candidate] = struct{}{}
			result = append(result, candidate)
		}
	}
	return result
}
