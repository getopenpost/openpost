package handlers

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/idempotency"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/medialifecycle"
	"github.com/uptrace/bun"
)

type mcpMedia struct {
	ID                 string  `json:"id"`
	WorkspaceID        string  `json:"workspace_id,omitempty"`
	MimeType           string  `json:"mime_type"`
	URL                string  `json:"url"`
	ThumbnailURL       string  `json:"thumbnail_url,omitempty"`
	Size               int64   `json:"size"`
	Deduped            bool    `json:"deduped"`
	Filename           string  `json:"filename"`
	OriginalFilename   string  `json:"original_filename,omitempty"`
	AltText            string  `json:"alt_text,omitempty"`
	SourceURL          string  `json:"source_url,omitempty"`
	Width              int     `json:"width,omitempty"`
	Height             int     `json:"height,omitempty"`
	DurationMS         int64   `json:"duration_ms,omitempty"`
	FrameRate          float64 `json:"frame_rate,omitempty"`
	AspectRatio        string  `json:"aspect_ratio,omitempty"`
	DominantType       string  `json:"dominant_type,omitempty"`
	AnalysisStatus     string  `json:"analysis_status,omitempty"`
	AnalysisError      string  `json:"analysis_error,omitempty"`
	PublicURLReady     bool    `json:"public_url_ready,omitempty"`
	PublicURLCheckedAt string  `json:"public_url_checked_at,omitempty"`
	PublicURLStatus    int     `json:"public_url_status,omitempty"`
	PublicURLError     string  `json:"public_url_error,omitempty"`
	IsFavorite         bool    `json:"is_favorite,omitempty"`
	CreatedAt          string  `json:"created_at,omitempty"`
	ProcessingStatus   string  `json:"processing_status,omitempty"`
	UsageCount         int     `json:"usage_count,omitempty"`
	CanDelete          bool    `json:"can_delete"`
}

type mcpListMediaInput struct {
	WorkspaceID string `json:"workspace_id" minLength:"1"`
	Limit       int    `json:"limit,omitempty" minimum:"1" maximum:"100" doc:"Maximum items per page. Defaults to 20."`
	Cursor      string `json:"cursor,omitempty" doc:"Pass next_cursor with all filters unchanged."`
	Filter      string `json:"filter,omitempty" enum:"all,favorites,used,unused"`
	Search      string `json:"search,omitempty" doc:"Search filename, alt text and tags."`
	Type        string `json:"type,omitempty" doc:"Dominant media type."`
	Source      string `json:"source,omitempty" doc:"Media provenance."`
	AssetKind   string `json:"asset_kind,omitempty" doc:"Asset role. Defaults to library."`
	Lifecycle   string `json:"lifecycle,omitempty" enum:"library,temporary,trash,all" doc:"Defaults to library."`
	Aspect      string `json:"aspect,omitempty" enum:"square,portrait,landscape"`
	TagID       string `json:"tag_id,omitempty"`
	TagIDs      string `json:"tag_ids,omitempty" doc:"Comma-separated tag IDs. Media must have every selected tag."`
	Untagged    bool   `json:"untagged,omitempty"`
	MinWidth    int    `json:"min_width,omitempty" minimum:"0"`
	MinHeight   int    `json:"min_height,omitempty" minimum:"0"`
	MaxWidth    int    `json:"max_width,omitempty" minimum:"0"`
	MaxHeight   int    `json:"max_height,omitempty" minimum:"0"`
	DateFrom    string `json:"date_from,omitempty" format:"date" doc:"Created on or after this UTC date."`
	DateTo      string `json:"date_to,omitempty" format:"date" doc:"Created on or before this UTC date."`
}

func (h *MCPHandler) listMedia(ctx context.Context, userID string, args map[string]any) (any, *mcpError) {
	var input mcpListMediaInput
	if err := decodeMCPArguments(args, &input); err != nil {
		return nil, &mcpError{Code: -32602, Message: "invalid list_media arguments"}
	}
	if rpcErr := h.ensureWorkspaceAccess(ctx, userID, input.WorkspaceID); rpcErr != nil {
		return nil, rpcErr
	}
	limit := input.Limit
	if limit == 0 {
		limit = 20
	}
	if limit < 1 || limit > 100 {
		return nil, &mcpError{Code: -32602, Message: "limit must be between 1 and 100"}
	}
	var cursor *timestampIDCursor
	if strings.TrimSpace(input.Cursor) != "" {
		parsed, err := parseTimestampIDCursor(input.Cursor)
		if err != nil {
			return nil, &mcpError{Code: -32602, Message: "invalid list_media cursor; repeat the previous response's next_cursor unchanged"}
		}
		cursor = &parsed
	}

	if h.mediaHandler == nil {
		return nil, &mcpError{Code: mcpCodeInternal, Message: "media library is unavailable"}
	}
	query, err := h.mediaHandler.buildListMediaQuery(&ListMediaInput{
		WorkspaceID: input.WorkspaceID, Filter: input.Filter, Search: input.Search, Type: input.Type, Source: input.Source,
		AssetKind: input.AssetKind, Lifecycle: input.Lifecycle, Aspect: input.Aspect,
		TagID: input.TagID, TagIDs: input.TagIDs, Untagged: input.Untagged,
		MinWidth: input.MinWidth, MinHeight: input.MinHeight, MaxWidth: input.MaxWidth, MaxHeight: input.MaxHeight,
		DateFrom: input.DateFrom, DateTo: input.DateTo,
	})
	if err != nil {
		return nil, mcpErrorFromProblem(err)
	}
	total, err := query.Count(ctx)
	if err != nil {
		return nil, &mcpError{Code: mcpCodeInternal, Message: "failed to count media"}
	}
	var rows []models.MediaAttachment
	query = query.Order("created_at DESC", "id DESC")
	if cursor != nil {
		query = query.Where("(created_at, id) < (?, ?)", cursor.Timestamp, cursor.ID)
	}
	err = query.Limit(int64(limit+1)).Scan(ctx, &rows)
	if err != nil && err != sql.ErrNoRows {
		return nil, &mcpError{Code: -32603, Message: "failed to list media"}
	}
	return h.mcpMediaPage(ctx, input.WorkspaceID, rows, limit, total)
}

func (h *MCPHandler) mcpMediaPage(ctx context.Context, workspaceID string, rows []models.MediaAttachment, limit int, total int64) (any, *mcpError) {
	hasMore := len(rows) > limit
	if hasMore {
		rows = rows[:limit]
	}
	mediaIDs := make([]string, 0, len(rows))
	for _, row := range rows {
		mediaIDs = append(mediaIDs, row.ID)
	}
	summaries, err := mediaUsageSummariesWithDB(ctx, h.db, workspaceID, mediaIDs)
	if err != nil {
		return nil, &mcpError{Code: -32603, Message: "failed to check media usage"}
	}
	media := make([]mcpMedia, 0, len(rows))
	for _, row := range rows {
		usage := summaries[row.ID]
		media = append(media, mcpMediaFromAttachment(row, usage.Total, usage.Blocking == 0))
	}
	nextCursor := ""
	if hasMore && len(rows) > 0 {
		last := rows[len(rows)-1]
		nextCursor = encodeTimestampIDCursor(last.CreatedAt, last.ID)
	}

	text := fmt.Sprintf("Found %d of %d media items.", len(media), total)
	if len(media) == 0 {
		text = "No media attachments found."
	} else if hasMore {
		text = fmt.Sprintf("Found %d of %d media items; more are available. Repeat the request with cursor %q while has_more is true.", len(media), total, nextCursor)
	}
	return map[string]any{
		"content": []mcpContent{{
			Type: "text",
			Text: text,
		}},
		"structuredContent": map[string]any{
			"media":       media,
			"has_more":    hasMore,
			"next_cursor": nextCursor,
			"total_count": total,
		},
	}, nil
}

func (h *MCPHandler) callMediaTool(ctx context.Context, userID, toolName string, args map[string]any) (any, *mcpError) {
	switch toolName {
	case mcpToolGetMedia:
		return h.getMedia(ctx, userID, args)
	case mcpToolUpdateMedia:
		return h.updateMedia(ctx, userID, args)
	case mcpToolPrepareImage:
		return h.prepareMediaImage(ctx, userID, args)
	case mcpToolDeleteMedia:
		return h.deleteMedia(ctx, userID, args)
	default:
		return nil, &mcpError{Code: -32602, Message: "unknown tool"}
	}
}

func (h *MCPHandler) loadMCPMedia(ctx context.Context, userID, mediaID string) (models.MediaAttachment, *mcpError) {
	var media models.MediaAttachment
	if err := h.db.NewSelect().Model(&media).Where("id = ?", strings.TrimSpace(mediaID)).Scan(ctx); err != nil {
		return media, &mcpError{Code: mcpCodeInvalidParams, Kind: problemNotFound, Message: "media not found or unavailable"}
	}
	if rpcErr := h.ensureWorkspaceAccess(ctx, userID, media.WorkspaceID); rpcErr != nil {
		return media, rpcErr
	}
	return media, nil
}

func (h *MCPHandler) mcpMediaResult(ctx context.Context, media models.MediaAttachment, message string) (any, *mcpError) {
	mediaHandler := &MediaHandler{db: h.db}
	usage, err := mediaHandler.mediaUsageSummary(ctx, media.WorkspaceID, media.ID)
	if err != nil {
		return nil, &mcpError{Code: -32603, Message: "failed to check media usage"}
	}
	out := mcpMediaFromAttachment(media, usage.Total, usage.Blocking == 0)
	text := message
	if text == "" {
		text = "Media loaded: " + media.ID
	}
	return map[string]any{
		"content":           []mcpContent{{Type: "text", Text: text}},
		"structuredContent": map[string]any{"media": out},
	}, nil
}

func (h *MCPHandler) getMedia(ctx context.Context, userID string, args map[string]any) (any, *mcpError) {
	var input struct {
		MediaID string `json:"media_id"`
	}
	if err := decodeMCPArguments(args, &input); err != nil || strings.TrimSpace(input.MediaID) == "" {
		return nil, &mcpError{Code: -32602, Message: "invalid get_media arguments"}
	}
	media, rpcErr := h.loadMCPMedia(ctx, userID, input.MediaID)
	if rpcErr != nil {
		return nil, rpcErr
	}
	return h.mcpMediaResult(ctx, media, "")
}

//nolint:gocyclo // Favorite and alt-text updates share one replay boundary and preserve their API errors.
func (h *MCPHandler) updateMedia(ctx context.Context, userID string, args map[string]any) (any, *mcpError) {
	var input struct {
		MediaID        string  `json:"media_id"`
		Favorite       *bool   `json:"favorite"`
		AltText        *string `json:"alt_text"`
		IdempotencyKey string  `json:"idempotency_key"`
	}
	if err := decodeMCPArguments(args, &input); err != nil || strings.TrimSpace(input.MediaID) == "" {
		return nil, &mcpError{Code: -32602, Message: "invalid update_media arguments"}
	}
	if input.Favorite == nil && input.AltText == nil {
		return nil, &mcpError{Code: -32602, Message: "favorite or alt_text is required"}
	}
	media, rpcErr := h.loadMCPMedia(ctx, userID, input.MediaID)
	if rpcErr != nil {
		return nil, rpcErr
	}
	if rpcErr := h.ensureWorkspaceEditAccess(ctx, userID, media.WorkspaceID); rpcErr != nil {
		return nil, rpcErr
	}
	applyWithDB := func(opCtx context.Context, db bun.IDB) (mcpMedia, *mcpError) {
		updated, err := applyMediaUpdateWithDB(opCtx, db, media, input.Favorite, input.AltText, nil)
		if err != nil {
			var statusErr huma.StatusError
			if errors.As(err, &statusErr) && statusErr.GetStatus() < http.StatusInternalServerError {
				return mcpMedia{}, &mcpError{Code: -32602, Message: err.Error()}
			}
			return mcpMedia{}, &mcpError{Code: -32603, Message: "failed to update media"}
		}
		if err := db.NewSelect().Model(&updated).Where("id = ?", updated.ID).Scan(opCtx); err != nil {
			return mcpMedia{}, &mcpError{Code: -32603, Message: "failed to load updated media"}
		}
		summaries, err := mediaUsageSummariesWithDB(opCtx, db, updated.WorkspaceID, []string{updated.ID})
		if err != nil {
			return mcpMedia{}, &mcpError{Code: -32603, Message: "failed to check media usage"}
		}
		usage := summaries[updated.ID]
		return mcpMediaFromAttachment(updated, usage.Total, usage.Blocking == 0), nil
	}
	if strings.TrimSpace(input.IdempotencyKey) != "" {
		request, ok, rpcErr := mcpBuildIdempotencyRequest(ctx, media.WorkspaceID, "update-media", args)
		if rpcErr != nil {
			return nil, rpcErr
		}
		if ok {
			request.ResourceID = media.ID
			request.RequestHash, _ = idempotency.Hash(struct {
				MediaID  string  `json:"media_id"`
				Favorite *bool   `json:"favorite"`
				AltText  *string `json:"alt_text"`
			}{media.ID, input.Favorite, input.AltText})
			var opErr *mcpError
			stored, err := idempotency.Execute(ctx, h.db, request, func(txCtx context.Context, tx bun.Tx) (mcpMedia, error) {
				out, rpcErr := applyWithDB(txCtx, tx)
				if rpcErr != nil {
					opErr = rpcErr
					return mcpMedia{}, errors.New(rpcErr.Message)
				}
				return out, nil
			})
			if err != nil {
				if errors.Is(err, idempotency.ErrConflict) {
					return nil, mcpIdempotencyError(err, "failed to update media")
				}
				if opErr != nil {
					return nil, opErr
				}
				return nil, &mcpError{Code: -32603, Message: "failed to update media"}
			}
			return map[string]any{
				"content":           []mcpContent{{Type: "text", Text: "Media updated: " + stored.Value.ID}},
				"structuredContent": map[string]any{"media": stored.Value},
			}, nil
		}
	}
	out, rpcErr := applyWithDB(ctx, h.db)
	if rpcErr != nil {
		return nil, rpcErr
	}
	return map[string]any{
		"content":           []mcpContent{{Type: "text", Text: "Media updated: " + out.ID}},
		"structuredContent": map[string]any{"media": out},
	}, nil
}

//nolint:gocyclo // Authorization, confirmation, provider errors, and replay have distinct outcomes.
func (h *MCPHandler) deleteMedia(ctx context.Context, userID string, args map[string]any) (any, *mcpError) {
	var input struct {
		MediaID        string `json:"media_id"`
		Confirm        bool   `json:"confirm"`
		IdempotencyKey string `json:"idempotency_key"`
	}
	if err := decodeMCPArguments(args, &input); err != nil || strings.TrimSpace(input.MediaID) == "" {
		return nil, &mcpError{Code: -32602, Message: "invalid delete_media arguments"}
	}
	media, rpcErr := h.loadMCPMedia(ctx, userID, input.MediaID)
	if rpcErr != nil {
		return nil, rpcErr
	}
	// Authorization precedes the irreversible-action gate so viewers always
	// see the workspace role error first.
	if rpcErr := h.ensureWorkspaceEditAccess(ctx, userID, media.WorkspaceID); rpcErr != nil {
		return nil, rpcErr
	}
	if rpcErr := mcpRequireConfirm(args, "delete_media"); rpcErr != nil {
		return nil, rpcErr
	}
	removeInTx := func(txCtx context.Context, tx bun.Tx) *mcpError {
		summaries, err := mediaUsageSummariesWithDB(txCtx, tx, media.WorkspaceID, []string{media.ID})
		if err != nil {
			return &mcpError{Code: -32603, Message: "failed to check usage"}
		}
		if summaries[media.ID].Blocking > 0 {
			return &mcpError{Code: -32602, Message: "cannot delete media while it is used by a draft, design, template, or brand kit"}
		}
		trashed, err := medialifecycle.TrashManualInTx(txCtx, tx, media.ID, media.WorkspaceID)
		if err != nil {
			return &mcpError{Code: -32603, Message: "failed to move media to Trash"}
		}
		if !trashed {
			return &mcpError{Code: -32602, Message: "This media is used by a scheduled or in-progress post. Remove it from those posts, then delete it."}
		}
		return nil
	}
	if strings.TrimSpace(input.IdempotencyKey) != "" {
		request, ok, rpcErr := mcpBuildIdempotencyRequest(ctx, media.WorkspaceID, "delete-media", args)
		if rpcErr != nil {
			return nil, rpcErr
		}
		if ok {
			request.ResourceID = media.ID
			request.RequestHash, _ = idempotency.Hash(struct {
				MediaID string `json:"media_id"`
			}{media.ID})
			var opErr *mcpError
			runSerializable := func(runCtx context.Context, fn func(context.Context, bun.Tx) error) error {
				return medialifecycle.RunSerializable(runCtx, h.db, fn)
			}
			result, err := idempotency.ExecuteWithTxRunner(ctx, h.db, request, runSerializable, func(txCtx context.Context, tx bun.Tx) (string, error) {
				opErr = nil
				if rpcErr := removeInTx(txCtx, tx); rpcErr != nil {
					opErr = rpcErr
					return "", errors.New(rpcErr.Message)
				}
				return media.ID, nil
			}, nil)
			if err != nil {
				if errors.Is(err, idempotency.ErrConflict) {
					return nil, mcpIdempotencyError(err, "failed to delete media")
				}
				if opErr != nil {
					return nil, opErr
				}
				return nil, &mcpError{Code: -32603, Message: "failed to delete media"}
			}
			return map[string]any{
				"content":           []mcpContent{{Type: "text", Text: "Media deleted: " + result.Value}},
				"structuredContent": map[string]any{"message": "Media deleted: " + result.Value, "media_id": result.Value},
			}, nil
		}
	}
	var opErr *mcpError
	if err := medialifecycle.RunSerializable(ctx, h.db, func(txCtx context.Context, tx bun.Tx) error {
		opErr = nil
		if rpcErr := removeInTx(txCtx, tx); rpcErr != nil {
			opErr = rpcErr
			return errors.New(rpcErr.Message)
		}
		return nil
	}); err != nil {
		if opErr != nil {
			return nil, opErr
		}
		return nil, &mcpError{Code: -32603, Message: "failed to delete media"}
	}
	return map[string]any{
		"content":           []mcpContent{{Type: "text", Text: "Media deleted: " + media.ID}},
		"structuredContent": map[string]any{"message": "Media deleted: " + media.ID, "media_id": media.ID},
	}, nil
}

func mcpMediaFromAttachment(media models.MediaAttachment, usageCount int, canDelete bool) mcpMedia {
	thumbnailURL := "/media/" + media.ID + "/thumb"
	if mcpHasSmallThumbnail(media.ThumbnailsJSON) {
		thumbnailURL = "/media/" + media.ID + "/thumb/sm"
	}
	out := mcpMedia{
		ID:               media.ID,
		WorkspaceID:      media.WorkspaceID,
		MimeType:         media.MimeType,
		URL:              "/media/" + media.ID,
		ThumbnailURL:     thumbnailURL,
		Size:             media.Size,
		Filename:         media.OriginalFilename,
		OriginalFilename: media.OriginalFilename,
		AltText:          media.AltText,
		Width:            media.Width,
		Height:           media.Height,
		DurationMS:       media.DurationMS,
		FrameRate:        media.FrameRate,
		AspectRatio:      media.AspectRatio,
		DominantType:     media.DominantType,
		AnalysisStatus:   media.AnalysisStatus,
		AnalysisError:    media.AnalysisError,
		PublicURLReady:   media.PublicURLReady,
		PublicURLStatus:  media.PublicURLStatus,
		PublicURLError:   media.PublicURLError,
		IsFavorite:       media.IsFavorite,
		CreatedAt:        media.CreatedAt.Format(time.RFC3339),
		ProcessingStatus: media.ProcessingStatus,
		UsageCount:       usageCount,
		CanDelete:        canDelete,
	}
	if !media.PublicURLCheckedAt.IsZero() {
		out.PublicURLCheckedAt = media.PublicURLCheckedAt.UTC().Format(time.RFC3339)
	}
	return out
}

func mcpHasSmallThumbnail(raw string) bool {
	if strings.TrimSpace(raw) == "" {
		return false
	}
	var thumbnails Thumbnails
	if err := json.Unmarshal([]byte(raw), &thumbnails); err != nil {
		return false
	}
	return thumbnails.SM != ""
}
