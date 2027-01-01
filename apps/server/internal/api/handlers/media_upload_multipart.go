package handlers

import (
	"context"
	"database/sql"
	"errors"
	"io/fs"
	"log"
	"net/http"
	"path/filepath"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/services/workspaceaccess"
)

const (
	// MultipartMediaUploadThreshold is the size above which a client that
	// accepts multipart uploads sends parts directly to storage. Parts retry
	// independently, so a dropped connection on a large file costs one part
	// rather than the whole transfer. Above MaxDirectMediaUploadBytes a single
	// PUT is impossible, so multipart is the only path that avoids the server.
	MultipartMediaUploadThreshold int64 = 64 * 1024 * 1024
	maxSignedPartsPerRequest            = 100
	maxSignedPartLifetime               = time.Hour
	uploadModeSingle                    = "single"
	uploadModeMultipart                 = "multipart"
)

func (h *MediaHandler) multipartUploadStorage(input *CreateMediaUploadSessionInput) (mediastore.MultipartUploadStorage, bool) {
	if !input.Body.AcceptMultipart || input.Body.Size <= MultipartMediaUploadThreshold {
		return nil, false
	}
	storage, ok := h.storage.(mediastore.MultipartUploadStorage)
	return storage, ok
}

// createMultipartUploadSession starts the storage upload. The caller records
// its ID with the media reservation and aborts it if that reservation fails.
func createMultipartUploadSession(ctx context.Context, storage mediastore.MultipartUploadStorage, mediaID string, objectKey mediastore.SealedKey, mimeType string, size int64, ttl time.Duration) (*mediastore.DirectUploadSession, *MultipartMediaUploadPlan, string, error) {
	layout, err := mediastore.NewMultipartLayout(size)
	if err != nil {
		return nil, nil, "", huma.Error400BadRequest(mediaUploadSizeError(MaxMediaUploadBytes))
	}
	uploadID, err := storage.CreateMultipartUpload(ctx, objectKey, mimeType)
	if err != nil {
		return nil, nil, "", huma.Error500InternalServerError("failed to create media upload session")
	}
	sessionPath := "/api/v1/media/upload-session/" + mediaID
	session := &mediastore.DirectUploadSession{
		Method:    http.MethodPost,
		URL:       sessionPath + "/parts",
		Headers:   map[string]string{},
		Key:       objectKey.String(),
		ExpiresAt: time.Now().UTC().Add(ttl),
	}
	plan := &MultipartMediaUploadPlan{
		PartSize:           layout.PartSize,
		PartCount:          layout.PartCount(),
		PartsURL:           sessionPath + "/parts",
		AbortURL:           sessionPath + "/abort",
		MaxPartsPerRequest: maxSignedPartsPerRequest,
	}
	return session, plan, uploadID, nil
}

func (h *MediaHandler) abortMultipartUploadBestEffort(ctx context.Context, objectKey, uploadID string) {
	storage, ok := h.storage.(mediastore.MultipartUploadStorage)
	if !ok || uploadID == "" {
		return
	}
	cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), mediaUploadCleanupTimeout)
	defer cancel()
	if err := storage.AbortMultipartUpload(cleanupCtx, objectKey, uploadID); err != nil {
		// The retained reservation, the lifecycle sweep, and the bucket's
		// incomplete-upload rule each abort it again later.
		log.Printf("failed to abort multipart upload for %s: %v", objectKey, err)
	}
}

func (h *MediaHandler) signMediaUploadSessionParts(ctx context.Context, input *SignMediaUploadPartsInput) (*SignMediaUploadPartsOutput, error) {
	storage, media, layout, remaining, err := h.loadMultipartPartSigning(ctx, input)
	if err != nil {
		return nil, err
	}
	expiresIn := min(remaining, maxSignedPartLifetime)
	output := &SignMediaUploadPartsOutput{}
	output.Body.Parts = make([]SignedMediaUploadPart, 0, len(input.Body.PartNumbers))
	seen := make(map[int32]struct{}, len(input.Body.PartNumbers))
	for _, partNumber := range input.Body.PartNumbers {
		size, valid := layout.PartLength(partNumber)
		if _, duplicate := seen[partNumber]; !valid || duplicate {
			return nil, huma.Error400BadRequest("part_numbers must be distinct numbers from 1 to the session's part_count")
		}
		seen[partNumber] = struct{}{}
		signed, err := storage.PresignUploadPart(ctx, mediastore.PresignUploadPartInput{
			Key:        filepath.Base(media.FilePath),
			UploadID:   media.MultipartUploadID,
			PartNumber: partNumber,
			Size:       size,
			ExpiresIn:  expiresIn,
		})
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to sign media upload parts")
		}
		output.Body.Parts = append(output.Body.Parts, SignedMediaUploadPart{
			PartNumber: partNumber,
			Method:     signed.Method,
			URL:        signed.URL,
			Headers:    signed.Headers,
			Size:       size,
			ExpiresAt:  signed.ExpiresAt.Format(time.RFC3339),
		})
	}
	return output, nil
}

// loadMultipartPartSigning authorizes a part-signing request and returns the
// upload's layout and remaining session lifetime.
func (h *MediaHandler) loadMultipartPartSigning(ctx context.Context, input *SignMediaUploadPartsInput) (mediastore.MultipartUploadStorage, models.MediaAttachment, mediastore.MultipartLayout, time.Duration, error) {
	var layout mediastore.MultipartLayout
	workspaceID := strings.TrimSpace(input.Body.WorkspaceID)
	if workspaceID == "" {
		return nil, models.MediaAttachment{}, layout, 0, huma.Error400BadRequest(errWorkspaceIDRequired)
	}
	media, err := h.loadDirectMediaUpload(ctx, middleware.GetUserID(ctx), workspaceID, input.PathID)
	if err != nil {
		return nil, media, layout, 0, err
	}
	storage, ok := h.storage.(mediastore.MultipartUploadStorage)
	if !ok || media.MultipartUploadID == "" || directMediaUploadFinalized(media) || media.ProcessingStatus != mediaProcessingStatus {
		return nil, media, layout, 0, huma.Error400BadRequest("This upload does not accept parts. Start the upload again.")
	}
	remaining := time.Until(media.CreatedAt.Add(mediaUploadSessionTTL(media.Size)))
	if media.CreatedAt.IsZero() || remaining <= 0 {
		h.markMediaUploadFailed(ctx, media.ID)
		return nil, media, layout, 0, huma.Error410Gone("media upload session expired")
	}
	if layout, err = mediastore.NewMultipartLayout(media.Size); err != nil {
		return nil, media, layout, 0, huma.Error400BadRequest(mediaUploadSizeError(MaxMediaUploadBytes))
	}
	if len(input.Body.PartNumbers) == 0 || len(input.Body.PartNumbers) > maxSignedPartsPerRequest {
		return nil, media, layout, 0, huma.Error400BadRequest("part_numbers must list 1 to 100 parts")
	}
	return storage, media, layout, remaining, nil
}

// completeMultipartStorageUpload assembles the object from the parts storage
// lists, then clears the upload ID so the ordinary inspection reads it.
func (h *MediaHandler) completeMultipartStorageUpload(ctx context.Context, media *models.MediaAttachment) error {
	storage, ok := h.storage.(mediastore.MultipartUploadStorage)
	if !ok {
		return huma.Error400BadRequest("media upload session does not use this instance's storage")
	}
	layout, err := mediastore.NewMultipartLayout(media.Size)
	if err != nil {
		return huma.Error400BadRequest(mediaUploadSizeError(MaxMediaUploadBytes))
	}
	objectKey := filepath.Base(media.FilePath)
	err = storage.CompleteMultipartUpload(ctx, objectKey, media.MultipartUploadID, layout)
	switch {
	case errors.Is(err, mediastore.ErrMultipartUploadIncomplete):
		return huma.Error400BadRequest("Some parts of this upload are missing. Upload them, then finish the upload again.")
	case errors.Is(err, mediastore.ErrMultipartUploadNotFound):
		// A concurrent completion may have assembled the object already.
		if !h.storedObjectExists(ctx, objectKey) {
			h.discardInvalidDirectUpload(ctx, media)
			return huma.Error400BadRequest("This upload already finished or expired. Start the upload again.")
		}
	case err != nil:
		return huma.Error500InternalServerError("failed to complete media upload")
	}
	if _, err := h.db.NewUpdate().Model((*models.MediaAttachment)(nil)).
		Set("multipart_upload_id = ''").
		Where("id = ? AND multipart_upload_id = ?", media.ID, media.MultipartUploadID).
		Exec(ctx); err != nil {
		return huma.Error500InternalServerError("failed to complete media upload")
	}
	media.MultipartUploadID = ""
	return nil
}

func (h *MediaHandler) storedObjectExists(ctx context.Context, objectKey string) bool {
	seekable, ok := h.storage.(mediastore.SeekableBlobStorage)
	if !ok {
		return false
	}
	object, err := seekable.OpenSeeker(ctx, objectKey)
	if err != nil {
		if !errors.Is(err, fs.ErrNotExist) {
			log.Printf("failed to check uploaded media %s: %v", objectKey, err)
		}
		return false
	}
	_ = object.Close()
	return true
}

// abortMediaUploadSession cancels a pending upload. It retires the
// reservation and releases any stored bytes or parts. Repeating it is safe.
func (h *MediaHandler) abortMediaUploadSession(ctx context.Context, input *AbortMediaUploadSessionInput) (*struct{}, error) {
	userID := middleware.GetUserID(ctx)
	workspaceID := strings.TrimSpace(input.Body.WorkspaceID)
	if workspaceID == "" {
		return nil, huma.Error400BadRequest(errWorkspaceIDRequired)
	}
	var media models.MediaAttachment
	if err := h.db.NewSelect().Model(&media).Where("id = ?", strings.TrimSpace(input.PathID)).Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, huma.Error404NotFound(errMediaNotFound)
		}
		return nil, huma.Error500InternalServerError("failed to fetch media")
	}
	if media.WorkspaceID != workspaceID {
		return nil, huma.Error403Forbidden(errWorkspaceAccessDenied)
	}
	if err := requireWorkspaceLevel(ctx, h.db, workspaceID, userID, workspaceaccess.LevelEdit); err != nil {
		return nil, err
	}
	if directMediaUploadFinalized(media) {
		return nil, huma.Error409Conflict("This upload already finished.")
	}
	if err := h.retirePendingDirectUpload(ctx, &media); err != nil {
		return nil, huma.Error500InternalServerError("failed to cancel media upload")
	}
	return nil, nil
}
