package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/medialifecycle"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
	"github.com/uptrace/bun/dialect/pgdialect"
)

type mediaUsageSummary struct {
	Total    int
	Blocking int
}

func (h *MediaHandler) mediaUsageSummary(ctx context.Context, workspaceID, mediaID string) (mediaUsageSummary, error) {
	summaries, err := mediaUsageSummariesWithDB(ctx, h.db, workspaceID, []string{mediaID})
	return summaries[mediaID], err
}

type mediaPublicationUsageRow struct {
	MediaID   string `bun:"media_id"`
	Protected bool   `bun:"protected"`
	Count     int    `bun:"usage_count"`
}

type mediaOrganizationRow struct {
	MediaID string `bun:"media_id"`
	ID      string `bun:"id"`
}

func (h *MediaHandler) mediaTagsByMedia(ctx context.Context, mediaIDs []string) (map[string][]string, error) {
	tags := make(map[string][]string, len(mediaIDs))
	for _, mediaID := range mediaIDs {
		tags[mediaID] = []string{}
	}
	if len(mediaIDs) == 0 {
		return tags, nil
	}
	var rows []mediaOrganizationRow
	if err := h.db.NewSelect().
		TableExpr("media_tag_assignments AS a").
		ColumnExpr("a.media_id").
		ColumnExpr("a.tag_id AS id").
		Where("a.media_id IN (?)", bun.List(mediaIDs)).
		Scan(ctx, &rows); err != nil {
		return nil, err
	}
	for _, row := range rows {
		tags[row.MediaID] = append(tags[row.MediaID], row.ID)
	}
	return tags, nil
}

// A post counts once per media item even when several segments, destinations or
// settings use it. ?0 is the media ID list for IN (?0); ?1 is the same IDs as a
// text[] for openpost_settings_media_refs GIN index lookups.
const mediaPublicationReferences = `
	SELECT media_id, publication_id FROM publication_assets WHERE media_id IN (?0)
	UNION
	SELECT m.media_id, s.publication_id
	FROM publication_segment_media m JOIN publication_segments s ON s.id = m.segment_id
	WHERE m.media_id IN (?0)
	UNION
	SELECT m.media_id, r.publication_id
	FROM rendition_media m JOIN renditions r ON r.id = m.rendition_id
	WHERE m.media_id IN (?0)
	UNION
	SELECT m.media_id, r.publication_id
	FROM rendition_segment_media m
	JOIN rendition_segments s ON s.id = m.rendition_segment_id
	JOIN renditions r ON r.id = s.rendition_id
	WHERE m.media_id IN (?0)
	UNION
	SELECT ref.media_id, r.publication_id
	FROM renditions r
	CROSS JOIN LATERAL unnest(public.openpost_settings_media_refs(r.settings_json)) AS ref(media_id)
	WHERE r.settings_json <> '{}'::jsonb
	  AND public.openpost_settings_media_refs(r.settings_json) && ?1
	  AND ref.media_id = ANY(?1)
	UNION
	SELECT ref.media_id, s.publication_id
	FROM publication_segments s
	CROSS JOIN LATERAL unnest(public.openpost_settings_media_refs(s.settings_json)) AS ref(media_id)
	WHERE s.settings_json <> '{}'::jsonb
	  AND public.openpost_settings_media_refs(s.settings_json) && ?1
	  AND ref.media_id = ANY(?1)
	UNION
	SELECT ref.media_id, r.publication_id
	FROM rendition_segments s
	JOIN renditions r ON r.id = s.rendition_id
	CROSS JOIN LATERAL unnest(public.openpost_settings_media_refs(s.settings_json)) AS ref(media_id)
	WHERE s.settings_json <> '{}'::jsonb
	  AND public.openpost_settings_media_refs(s.settings_json) && ?1
	  AND ref.media_id = ANY(?1)
	UNION
	SELECT ref.media_id, s.publication_id
	FROM publication_segment_media m
	JOIN publication_segments s ON s.id = m.segment_id
	CROSS JOIN LATERAL unnest(public.openpost_settings_media_refs(m.settings_json)) AS ref(media_id)
	WHERE m.settings_json <> '{}'::jsonb
	  AND public.openpost_settings_media_refs(m.settings_json) && ?1
	  AND ref.media_id = ANY(?1)
	UNION
	SELECT ref.media_id, r.publication_id
	FROM rendition_segment_media m
	JOIN rendition_segments s ON s.id = m.rendition_segment_id
	JOIN renditions r ON r.id = s.rendition_id
	CROSS JOIN LATERAL unnest(public.openpost_settings_media_refs(m.settings_json)) AS ref(media_id)
	WHERE m.settings_json <> '{}'::jsonb
	  AND public.openpost_settings_media_refs(m.settings_json) && ?1
	  AND ref.media_id = ANY(?1)`

func mediaUsageSummariesWithDB(ctx context.Context, db bun.IDB, workspaceID string, mediaIDs []string) (map[string]mediaUsageSummary, error) {
	summaries := make(map[string]mediaUsageSummary, len(mediaIDs))
	for _, mediaID := range mediaIDs {
		summaries[mediaID] = mediaUsageSummary{}
	}
	if len(mediaIDs) == 0 {
		return summaries, nil
	}
	var publicationRows []mediaPublicationUsageRow
	if err := db.NewRaw(`
		SELECT reference.media_id, `+medialifecycle.PublicationProtectedSQL+` AS protected, COUNT(*) AS usage_count
		FROM (`+mediaPublicationReferences+`) AS reference
		JOIN publications p ON p.id = reference.publication_id
		WHERE p.workspace_id = ?2
		GROUP BY reference.media_id, `+medialifecycle.PublicationProtectedSQL, bun.List(mediaIDs), pgdialect.Array(mediaIDs), workspaceID,
	).Scan(ctx, &publicationRows); err != nil {
		return nil, err
	}
	for _, row := range publicationRows {
		summary := summaries[row.MediaID]
		summary.Total += row.Count
		if row.Protected {
			summary.Blocking += row.Count
		}
		summaries[row.MediaID] = summary
	}

	// Each stored reference blocks deletion, including separate preview and export slots.
	var blocking []struct {
		MediaID string
		Count   int
	}
	if err := db.NewRaw(`
		SELECT media_id, COUNT(*) AS count FROM (
			SELECT media_id FROM screenshot_template_media_references WHERE media_id IN (?0)
			UNION ALL SELECT media_id FROM screenshot_template_recipe_media_references WHERE media_id IN (?0)
			UNION ALL SELECT r.media_id FROM design_media_references r
				JOIN design_documents d ON d.id = r.design_document_id
				WHERE r.media_id IN (?0) AND d.deleted_at IS NULL
			UNION ALL SELECT r.media_id FROM design_revision_media_references r
				JOIN design_revisions v ON v.id = r.revision_id
				JOIN design_documents d ON d.id = v.design_document_id
				WHERE r.media_id IN (?0) AND d.deleted_at IS NULL
			UNION ALL SELECT media_id FROM design_template_media_references WHERE media_id IN (?0)
			UNION ALL SELECT media_id FROM brand_fonts WHERE media_id IN (?0)
			UNION ALL SELECT cover_preview_media_id FROM design_documents
				WHERE cover_preview_media_id IN (?0) AND deleted_at IS NULL
			UNION ALL SELECT p.preview_media_id FROM design_pages p
				JOIN design_documents d ON d.id = p.design_document_id
				WHERE p.preview_media_id IN (?0) AND d.deleted_at IS NULL
			UNION ALL SELECT p.latest_export_media_id FROM design_pages p
				JOIN design_documents d ON d.id = p.design_document_id
				WHERE p.latest_export_media_id IN (?0) AND d.deleted_at IS NULL
			UNION ALL SELECT preview_media_id FROM design_templates WHERE preview_media_id IN (?0)
		) AS reference GROUP BY media_id`, bun.List(mediaIDs)).Scan(ctx, &blocking); err != nil {
		return nil, err
	}
	for _, row := range blocking {
		summary := summaries[row.MediaID]
		summary.Total += row.Count
		summary.Blocking += row.Count
		summaries[row.MediaID] = summary
	}
	reviewRefs, err := medialifecycle.OpenReviewMediaReferences(ctx, db, workspaceID, mediaIDs, time.Now().UTC())
	if err != nil {
		return nil, err
	}
	for mediaID, refs := range reviewRefs {
		summary := summaries[mediaID]
		summary.Total += len(refs)
		summary.Blocking += len(refs)
		summaries[mediaID] = summary
	}
	return summaries, nil
}

func (h *MediaHandler) publicationsUsingMedia(ctx context.Context, workspaceID, mediaID string) ([]models.Publication, error) {
	var publications []models.Publication
	err := h.db.NewSelect().
		Model(&publications).
		ModelTableExpr("publications AS publication").
		Join("JOIN ("+mediaPublicationReferences+") AS reference ON reference.publication_id = publication.id", mediaID, pgdialect.Array([]string{mediaID})).
		Where("publication.workspace_id = ?", workspaceID).
		Order("publication.updated_at DESC", "publication.id ASC").
		Scan(ctx)
	return publications, err
}

func (h *MediaHandler) nonPublicationMediaUsage(ctx context.Context, workspaceID, mediaID string) ([]MediaUsageItem, error) {
	var usage []MediaUsageItem
	err := h.db.NewRaw(`
		SELECT kind, id, label, status FROM (
			SELECT 1 AS position, 'screenshot_template' AS kind, d.id, d.title AS label, 'editable' AS status
			FROM screenshot_template_media_references r JOIN screenshot_template_designs d ON d.id = r.design_id
			WHERE r.media_id = ?0 AND d.workspace_id = ?1
			UNION ALL
			SELECT 2, 'screenshot_template_export', recipe.media_id, recipe.template_name, 'editable'
			FROM screenshot_template_recipe_media_references r JOIN media_generation_recipes recipe ON recipe.media_id = r.export_media_id
			WHERE r.media_id = ?0 AND recipe.workspace_id = ?1
			UNION ALL
			SELECT DISTINCT 3, 'design', d.id, d.title, 'editable'
			FROM design_media_references r JOIN design_documents d ON d.id = r.design_document_id
			WHERE r.media_id = ?0 AND d.workspace_id = ?1 AND d.deleted_at IS NULL
			UNION ALL
			SELECT DISTINCT 4, 'design_version', d.id, d.title, 'recovery version'
			FROM design_revision_media_references r
			JOIN design_revisions v ON v.id = r.revision_id
			JOIN design_documents d ON d.id = v.design_document_id
			WHERE r.media_id = ?0 AND d.workspace_id = ?1 AND d.deleted_at IS NULL
			UNION ALL
			SELECT 5, 'design_preview', id, title, '' FROM design_documents
			WHERE cover_preview_media_id = ?0 AND workspace_id = ?1 AND deleted_at IS NULL
			UNION ALL
			SELECT 6, 'design_page_export', p.id, d.title || ' · ' || p.name, ''
			FROM design_pages p JOIN design_documents d ON d.id = p.design_document_id
			WHERE (p.preview_media_id = ?0 OR p.latest_export_media_id = ?0) AND d.workspace_id = ?1 AND d.deleted_at IS NULL
			UNION ALL
			SELECT DISTINCT 7, 'template', t.id, t.name, ''
			FROM design_template_media_references r JOIN design_templates t ON t.id = r.design_template_id
			WHERE r.media_id = ?0 AND t.workspace_id = ?1
			UNION ALL
			SELECT 8, 'template_preview', id, name, '' FROM design_templates
			WHERE preview_media_id = ?0 AND workspace_id = ?1
			UNION ALL
			SELECT 9, 'brand_font', f.id, f.family, ''
			FROM brand_fonts f JOIN brand_kits k ON k.id = f.brand_kit_id
			WHERE f.media_id = ?0 AND k.workspace_id = ?1
		) AS usage ORDER BY position`, mediaID, workspaceID).Scan(ctx, &usage)
	if err != nil {
		return nil, err
	}
	reviewRefs, err := medialifecycle.OpenReviewMediaReferences(ctx, h.db, workspaceID, []string{mediaID}, time.Now().UTC())
	if err != nil {
		return nil, err
	}
	for _, ref := range reviewRefs[mediaID] {
		usage = append(usage, MediaUsageItem{
			Kind:          "review",
			ID:            ref.ReviewID,
			Label:         ref.Label,
			PublicationID: ref.PublicationID,
		})
	}
	return usage, nil
}

const (
	maxMediaMetadataIDs    = 200
	maxMediaMetadataIDsRaw = 32 * 1024
)

func parseMediaMetadataIDs(raw string) ([]string, string) {
	if len(raw) > maxMediaMetadataIDsRaw {
		return nil, "media_ids exceeds maximum allowed size"
	}
	mediaIDs := make([]string, 0, min(strings.Count(raw, ",")+1, maxMediaMetadataIDs))
	seen := make(map[string]struct{})
	count := 0
	for rest := raw; ; {
		part, after, found := strings.Cut(rest, ",")
		id := strings.TrimSpace(part)
		if id == "" {
			return nil, "media_ids must not contain empty values"
		}
		count++
		if count > maxMediaMetadataIDs {
			return nil, "media_ids must not exceed 200 items"
		}
		if _, dup := seen[id]; !dup {
			seen[id] = struct{}{}
			mediaIDs = append(mediaIDs, id)
		}
		if !found {
			break
		}
		rest = after
	}
	return mediaIDs, ""
}

func (h *MediaHandler) mediaMetadata(c echo.Context) error {
	userID := c.Get(string(middleware.UserIDKey)).(string)

	workspaceID := c.QueryParam("workspace_id")
	if workspaceID == "" {
		return writeProblem(c, http.StatusBadRequest, "", errWorkspaceIDRequired)
	}

	mediaIDsRaw := c.QueryParam("media_ids")
	if mediaIDsRaw == "" {
		return c.JSON(http.StatusOK, map[string]interface{}{"media": []MediaMetadataItem{}})
	}

	mediaIDs, problem := parseMediaMetadataIDs(mediaIDsRaw)
	if problem != "" {
		return writeProblem(c, http.StatusBadRequest, "", problem)
	}

	if err := requireWorkspaceLevel(c.Request().Context(), h.db, workspaceID, userID, workspaceaccess.LevelRead); err != nil {
		return writeProblemError(c, err)
	}

	var media []models.MediaAttachment
	if err := h.db.NewSelect().Model(&media).
		Where("workspace_id = ? AND id IN (?)", workspaceID, bun.List(mediaIDs)).
		Scan(c.Request().Context()); err != nil {
		return writeProblem(c, http.StatusInternalServerError, "", "failed to fetch media")
	}

	result := make([]MediaMetadataItem, 0, len(media))
	for _, m := range media {
		item := MediaMetadataItem{
			Source:             m.Source,
			ParentMediaID:      m.ParentMediaID,
			OriginalFilename:   m.OriginalFilename,
			ID:                 m.ID,
			MimeType:           m.MimeType,
			AltText:            m.AltText,
			Size:               m.Size,
			Width:              m.Width,
			Height:             m.Height,
			URL:                "/media/" + m.ID,
			DurationMS:         m.DurationMS,
			FrameRate:          m.FrameRate,
			ContainerFormat:    m.ContainerFormat,
			VideoCodec:         m.VideoCodec,
			AudioCodec:         m.AudioCodec,
			ProcessingStatus:   m.ProcessingStatus,
			ProcessingProgress: m.ProcessingProgress,
			PosterThumbnailURL: mediaPosterURL(m),
			AnalysisStatus:     m.AnalysisStatus,
			AnalysisError:      m.AnalysisError,
			PublicURLCheckedAt: formatMediaTime(m.PublicURLCheckedAt),
			PublicURLStatus:    m.PublicURLStatus,
			PublicURLError:     m.PublicURLError,
			IsDeleted:          !m.TrashedAt.IsZero(),
		}
		if item.IsDeleted {
			item.URL = ""
			item.Thumbnail = ""
			item.PosterThumbnailURL = ""
		}
		if thumbsJSON := m.ThumbnailsJSON; thumbsJSON != "" {
			var thumbs Thumbnails
			if json.Unmarshal([]byte(thumbsJSON), &thumbs) == nil && thumbs.SM != "" {
				item.Thumbnail = "/media/" + m.ID + "/thumb/sm"
			}
		}
		if item.Thumbnail == "" && item.PosterThumbnailURL != "" {
			item.Thumbnail = item.PosterThumbnailURL
		}
		result = append(result, item)
	}

	return c.JSON(http.StatusOK, map[string]interface{}{"media": result})
}
