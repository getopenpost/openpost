package handlers

import (
	"context"
	"errors"
	"net/url"
	"path"
	"strings"

	"github.com/openpost/backend/internal/idempotency"
	"github.com/uptrace/bun"
)

func (h *MCPHandler) uploadMediaFromURL(ctx context.Context, userID string, args map[string]any) (any, *mcpError) {
	var input struct {
		WorkspaceID    string `json:"workspace_id"`
		URL            string `json:"url"`
		Filename       string `json:"filename"`
		AltText        string `json:"alt_text"`
		IdempotencyKey string `json:"idempotency_key"`
	}
	if err := decodeMCPArguments(args, &input); err != nil {
		return nil, &mcpError{Code: -32602, Message: "invalid upload_media_from_url arguments"}
	}
	input.WorkspaceID = strings.TrimSpace(input.WorkspaceID)
	if rpcErr := h.ensureWorkspaceEditAccess(ctx, userID, input.WorkspaceID); rpcErr != nil {
		return nil, rpcErr
	}
	if h.mediaStorage == nil || h.mediaHandler == nil {
		return nil, &mcpError{Code: -32603, Message: "media storage is not configured"}
	}
	request, ok, rpcErr := mcpBuildIdempotencyRequest(ctx, strings.TrimSpace(input.WorkspaceID), "upload-media-from-url", args)
	if rpcErr != nil {
		return nil, rpcErr
	}
	if ok {
		request.RequestHash, _ = idempotency.Hash(struct {
			WorkspaceID string `json:"workspace_id"`
			URL         string `json:"url"`
			Filename    string `json:"filename"`
			AltText     string `json:"alt_text"`
		}{strings.TrimSpace(input.WorkspaceID), strings.TrimSpace(input.URL), strings.TrimSpace(input.Filename), strings.TrimSpace(input.AltText)})
		if replay, found, err := idempotency.Replay[mcpMedia](ctx, h.db, request); found || err != nil {
			if err != nil {
				return nil, mcpIdempotencyError(err, "failed to upload media")
			}
			return mcpUploadedMediaResponse(replay.Value), nil
		}
	}
	media, rpcErr := h.fetchAndStoreRemoteMedia(ctx, userID, input.WorkspaceID, input.URL, input.Filename, input.AltText)
	if rpcErr != nil {
		return nil, rpcErr
	}
	if ok {
		request.ResourceID = media.ID
		if result, err := idempotency.Execute(ctx, h.db, request, func(txCtx context.Context, tx bun.Tx) (mcpMedia, error) {
			_ = txCtx
			_ = tx
			return media, nil
		}); err != nil {
			if errors.Is(err, idempotency.ErrConflict) {
				return nil, mcpIdempotencyError(err, "failed to upload media")
			}
			return nil, &mcpError{Code: -32603, Message: "media uploaded but the replay record failed"}
		} else if result.Replayed {
			media = result.Value
		}
	}
	return mcpUploadedMediaResponse(media), nil
}

func (h *MCPHandler) fetchAndStoreRemoteMedia(ctx context.Context, userID, workspaceID, rawURL, filename, altText string) (mcpMedia, *mcpError) {
	var result map[string]any
	var source string
	err := h.mediaHandler.importRemote(ctx, userID, workspaceID, remoteSource{url: rawURL, userAgent: "openpost-mcp-media/" + h.serverVersion}, func(file remoteFile) error {
		source = file.URL.String()
		var uploadErr error
		result, uploadErr = h.mediaHandler.processUploadStream(ctx, workspaceID, remoteMediaFilename(filename, file.URL), file.ContentType, file.Size, file.Body, mediaUploadBytesInput{AltText: altText, reservationID: file.ReservationID})
		return uploadErr
	})
	if err != nil {
		return mcpMedia{}, mcpUploadError(uploadCapacityError(err))
	}
	media, rpcErr := h.loadUploadedMedia(ctx, result)
	media.SourceURL = source
	return media, rpcErr
}

func remoteMediaFilename(requestedFilename string, finalURL *url.URL) string {
	filename := cleanRemoteMediaFilename(requestedFilename)
	if filename == "" {
		filename = cleanRemoteMediaFilename(path.Base(finalURL.Path))
	}
	if filename == "" || filename == "." || filename == "/" {
		filename = "remote-media"
	}
	return filename
}

func cleanRemoteMediaFilename(filename string) string {
	filename = strings.TrimSpace(filename)
	filename = strings.Trim(filename, `/\`)
	if filename == "" || filename == "." {
		return ""
	}
	filename = path.Base(filename)
	filename = strings.ReplaceAll(filename, "\x00", "")
	return filename
}
