package handlers

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net/http"
	"path/filepath"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/google/uuid"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/idempotency"
	"github.com/openpost/backend/internal/inflight"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/mediaanalysis"
	"github.com/openpost/backend/internal/services/medialifecycle"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/services/mediauploadverify"
	"github.com/openpost/backend/internal/services/videoprojects"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

func (h *MediaHandler) createMediaUploadSession(ctx context.Context, input *CreateMediaUploadSessionInput) (*CreateMediaUploadSessionOutput, error) {
	userID := middleware.GetUserID(ctx)
	actor := workspaceActor(ctx, userID)

	workspaceID := strings.TrimSpace(input.Body.WorkspaceID)
	if workspaceID == "" {
		return nil, huma.Error400BadRequest(errWorkspaceIDRequired)
	}
	if err := requireWorkspaceLevel(ctx, h.db, workspaceID, userID, workspaceaccess.LevelEdit); err != nil {
		return nil, err
	}
	var idempotencyRequest *idempotency.Request
	if strings.TrimSpace(input.IdempotencyKey) != "" {
		request, requestErr := mutationIdempotencyRequest(ctx, workspaceID, "create-media-upload-session", input.IdempotencyKey)
		if requestErr != nil {
			return nil, requestErr
		}
		request.RequestHash, requestErr = idempotency.Hash(input.Body)
		if requestErr != nil {
			return nil, huma.Error400BadRequest("The upload request could not be read. Choose the file again and retry.")
		}
		if replay, found, replayErr := idempotency.Replay[CreateMediaUploadSessionResponse](ctx, h.db, request); found || replayErr != nil {
			if replayErr != nil {
				return nil, publicationMutationHTTPError(replayErr, "failed to replay media upload session")
			}
			return &CreateMediaUploadSessionOutput{Body: replay.Value}, nil
		}
		idempotencyRequest = &request
	}
	params, err := h.resolveCreateMediaUploadParams(ctx, actor, workspaceID, input)
	if err != nil {
		return nil, err
	}
	params.idempotencyRequest = idempotencyRequest
	// Prepared images need their own input lineage, even when encoded bytes match
	// an unrelated library asset.
	clientHash := input.Body.ClientSHA256
	if params.source == "image_optimization" || params.source == "image_fit" {
		clientHash = ""
	}
	reusable, err := h.reusableMediaForClientHash(ctx, params.workspaceID, clientHash, input.Body.Size, params.mimeType, params.assetKind)
	if err != nil {
		return nil, err
	}
	if reusable != nil {
		return h.createMediaUploadSessionFromReuse(ctx, actor, params, reusable, input)
	}
	return h.reserveNewMediaUploadSession(ctx, actor, params, input)
}

type createMediaUploadParams struct {
	workspaceID        string
	filename           string
	source             string
	assetKind          string
	projectAssetID     string
	tagID              string
	retentionClass     string
	mimeType           string
	idempotencyRequest *idempotency.Request
}

func (h *MediaHandler) resolveCreateMediaUploadParams(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID string, input *CreateMediaUploadSessionInput) (*createMediaUploadParams, error) {
	filename := cleanUploadFilename(input.Body.Filename)
	if filename == "" {
		return nil, huma.Error400BadRequest("The upload has no file name. Choose the file again.")
	}
	if input.Body.Size <= 0 {
		return nil, huma.Error400BadRequest("The selected file is empty. Choose a file that has content.")
	}
	source, assetKind, err := normalizeMediaProvenance(input.Body.Source, input.Body.AssetKind)
	if err != nil {
		return nil, huma.Error400BadRequest(err.Error())
	}
	projectAssetID := strings.TrimSpace(input.Body.ProjectAssetID)
	if assetKind == "project_asset" && projectAssetID == "" {
		return nil, huma.Error400BadRequest("project_asset_id is required for Project Asset uploads")
	}
	if assetKind != "project_asset" && projectAssetID != "" {
		return nil, huma.Error400BadRequest("project_asset_id is allowed only for Project Asset uploads")
	}
	tagID, retentionClass, err := h.resolveMediaUploadStoragePolicy(ctx, workspaceID, input, source, assetKind)
	if err != nil {
		return nil, err
	}
	mimeType := strings.TrimSpace(input.Body.MimeType)
	if mimeType == "" {
		mimeType = defaultMediaMimeType
	}
	if err := validateMediaUploadDeclaration(filename, input.Body.MimeType); err != nil {
		return nil, huma.Error400BadRequest(err.Error())
	}
	sizeLimit := mediaUploadSizeLimit(assetKind, filename, mimeType)
	if input.Body.Size > sizeLimit {
		return nil, huma.Error400BadRequest(mediaUploadSizeError(sizeLimit))
	}
	if !isInternalMediaAssetKind(assetKind) {
		if err := h.checkUploadQuota(ctx, workspaceID, input.Body.Size); err != nil {
			return nil, h.markMediaUploadQuotaExceeded(ctx, actor, workspaceID, projectAssetID, err)
		}
	}
	if err := h.validateMediaProvenanceReferences(
		ctx,
		workspaceID,
		input.Body.ParentMediaID,
		input.Body.DesignDocumentID,
		input.Body.DesignPageID,
	); err != nil {
		return nil, err
	}

	return &createMediaUploadParams{workspaceID: workspaceID, filename: filename, source: source, assetKind: assetKind, projectAssetID: projectAssetID, tagID: tagID, retentionClass: retentionClass, mimeType: mimeType}, nil
}

func (h *MediaHandler) resolveMediaUploadStoragePolicy(ctx context.Context, workspaceID string, input *CreateMediaUploadSessionInput, source, assetKind string) (string, string, error) {
	tagID, err := h.resolveMediaUploadTag(ctx, workspaceID, input.Body.TagID, assetKind)
	if err != nil {
		return "", "", err
	}
	retentionClass, err := medialifecycle.NormalizeRetention(input.Body.RetentionClass, assetKind, tagID != "")
	if err != nil {
		return "", "", huma.Error400BadRequest(err.Error())
	}
	if err := validateStockUploadProvenance(source, input.Body.StockProvenance); err != nil {
		return "", "", huma.Error400BadRequest(err.Error())
	}
	return tagID, retentionClass, nil
}

func (h *MediaHandler) markMediaUploadQuotaExceeded(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID, projectAssetID string, quotaErr error) error {
	if projectAssetID != "" {
		if markErr := videoprojects.MarkAssetNeedsStorage(ctx, h.db, actor, workspaceID, projectAssetID, quotaErr.Error()); markErr != nil {
			return videoProjectError(markErr, "mark asset storage state for")
		}
	}
	return huma.Error400BadRequest(quotaErr.Error())
}

func (h *MediaHandler) createMediaUploadSessionFromReuse(ctx context.Context, actor workspaceaccess.ActorFacts, params *createMediaUploadParams, reusable *models.MediaAttachment, input *CreateMediaUploadSessionInput) (*CreateMediaUploadSessionOutput, error) {
	response := CreateMediaUploadSessionResponse{MediaID: reusable.ID, Deduped: true, ProjectAssetID: params.projectAssetID}
	apply := func(txCtx context.Context, tx bun.Tx) (CreateMediaUploadSessionResponse, error) {
		if params.projectAssetID != "" {
			if err := videoprojects.BindAssetMediaWithDB(txCtx, tx, actor, params.workspaceID, params.projectAssetID, reusable.ID, models.ProjectAssetStatusReady, input.Body.ClientSHA256); err != nil {
				return CreateMediaUploadSessionResponse{}, videoProjectError(err, "reuse media for")
			}
		}
		if err := h.persistStockMediaProvenanceWithDB(txCtx, tx, reusable.ID, input.Body.StockProvenance); err != nil {
			return CreateMediaUploadSessionResponse{}, huma.Error500InternalServerError("failed to save stock media provenance")
		}
		if err := h.addMediaTagWithDB(txCtx, tx, params.tagID, reusable.ID); err != nil {
			return CreateMediaUploadSessionResponse{}, err
		}
		if params.assetKind == "library" {
			if err := retainUpload(txCtx, tx, reusable, params.retentionClass, false); err != nil {
				return CreateMediaUploadSessionResponse{}, err
			}
		}
		return response, nil
	}
	if params.idempotencyRequest != nil {
		params.idempotencyRequest.ResourceID = reusable.ID
		result, err := idempotency.Execute(ctx, h.db, *params.idempotencyRequest, apply)
		if err != nil {
			return nil, publicationMutationHTTPError(err, "failed to reserve media upload")
		}
		return &CreateMediaUploadSessionOutput{Body: result.Value}, nil
	}
	if err := h.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		_, err := apply(ctx, tx)
		return err
	}); err != nil {
		return nil, err
	}
	return &CreateMediaUploadSessionOutput{Body: response}, nil
}

func (h *MediaHandler) reserveNewMediaUploadSession(ctx context.Context, actor workspaceaccess.ActorFacts, params *createMediaUploadParams, input *CreateMediaUploadSessionInput) (*CreateMediaUploadSessionOutput, error) {
	id := uuid.New()
	mediaID := id.String()
	sessionTTL := mediaUploadSessionTTL(input.Body.Size)
	session, multipartPlan, multipartUploadID, err := h.createMediaUploadTarget(ctx, input, params, id, sessionTTL)
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	media := &models.MediaAttachment{
		ID:                 mediaID,
		WorkspaceID:        params.workspaceID,
		FilePath:           session.Key,
		StorageType:        h.storage.Driver(),
		MimeType:           params.mimeType,
		ProcessingStatus:   mediaProcessingStatus,
		ProcessingProgress: 0,
		Size:               input.Body.Size,
		OriginalFilename:   params.filename,
		FileHash:           "pending:" + mediaID,
		MultipartUploadID:  multipartUploadID,
		Source:             params.source,
		AssetKind:          params.assetKind,
		RetentionClass:     params.retentionClass,
		ParentMediaID:      strings.TrimSpace(input.Body.ParentMediaID),
		DesignDocumentID:   strings.TrimSpace(input.Body.DesignDocumentID),
		DesignPageID:       strings.TrimSpace(input.Body.DesignPageID),
		AltText:            input.Body.AltText,
		AnalysisStatus:     mediaanalysis.AnalysisStatusPending,
		LastUsedAt:         now,
		CreatedAt:          now,
	}
	response := CreateMediaUploadSessionResponse{
		MediaID: mediaID, ProjectAssetID: params.projectAssetID,
		Upload: DirectMediaUploadTarget{
			Mode:      uploadModeSingle,
			Multipart: multipartPlan,
			Method:    session.Method,
			URL:       session.URL,
			Headers:   session.Headers,
			ExpiresAt: session.ExpiresAt.Format(time.RFC3339),
			ObjectKey: session.Key,
		},
		CompleteURL: "/api/v1/media/upload-session/" + mediaID + "/complete",
		Deduped:     false,
	}
	persist := func(persistCtx context.Context, db bun.IDB) error {
		if err := h.serializeMediaAdmission(persistCtx, db, *media, "", false); err != nil {
			return mediaAdmissionHTTPError(err, "failed to reserve media upload")
		}
		if _, err := db.NewInsert().Model(media).Exec(persistCtx); err != nil {
			return huma.Error500InternalServerError("failed to reserve media upload")
		}
		if params.projectAssetID != "" {
			if err := videoprojects.BindAssetMediaWithDB(persistCtx, db, actor, params.workspaceID, params.projectAssetID, media.ID, models.ProjectAssetStatusUploading, input.Body.ClientSHA256); err != nil {
				return videoProjectError(err, "bind media to")
			}
		}
		if err := h.addMediaTagWithDB(persistCtx, db, params.tagID, media.ID); err != nil {
			return err
		}
		if err := h.persistStockMediaProvenanceWithDB(persistCtx, db, media.ID, input.Body.StockProvenance); err != nil {
			return huma.Error500InternalServerError("failed to save stock media provenance")
		}
		return nil
	}
	if multipartPlan != nil {
		response.Upload.Mode = uploadModeMultipart
	}
	if params.idempotencyRequest != nil {
		params.idempotencyRequest.ResourceID = media.ID
		result, executeErr := idempotency.Execute(ctx, h.db, *params.idempotencyRequest, func(txCtx context.Context, tx bun.Tx) (CreateMediaUploadSessionResponse, error) {
			return response, persist(txCtx, tx)
		})
		if executeErr != nil || result.Value.MediaID != media.ID {
			// A failed or replayed reservation never records this upload ID.
			h.abortMultipartUploadBestEffort(ctx, session.Key, multipartUploadID)
		}
		if executeErr != nil {
			return nil, publicationMutationHTTPError(executeErr, "failed to reserve media upload")
		}
		return &CreateMediaUploadSessionOutput{Body: result.Value}, nil
	}
	if err := h.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		return persist(txCtx, tx)
	}); err != nil {
		h.abortMultipartUploadBestEffort(ctx, session.Key, multipartUploadID)
		var statusError huma.StatusError
		if errors.As(err, &statusError) {
			return nil, err
		}
		return nil, mediaAdmissionHTTPError(err, "failed to reserve media upload")
	}
	return &CreateMediaUploadSessionOutput{Body: response}, nil
}

// createMediaUploadTarget picks where the client sends the bytes: storage
// parts, one presigned storage PUT, or the instance-hosted content route.
func (h *MediaHandler) createMediaUploadTarget(ctx context.Context, input *CreateMediaUploadSessionInput, params *createMediaUploadParams, id uuid.UUID, sessionTTL time.Duration) (*mediastore.DirectUploadSession, *MultipartMediaUploadPlan, string, error) {
	if multipartStorage, ok := h.multipartUploadStorage(input); ok {
		return createMultipartUploadSession(ctx, multipartStorage, id.String(), mediastore.NewSealedKey(params.filename), params.mimeType, input.Body.Size, sessionTTL)
	}
	objectKey := mediastore.NewIncomingKey(id, params.filename)
	if directStorage, ok := h.storage.(mediastore.DirectUploadStorage); ok && input.Body.Size <= MaxDirectMediaUploadBytes {
		session, err := directStorage.CreateDirectUploadSession(ctx, mediastore.DirectUploadInput{
			Key:         objectKey,
			ContentType: params.mimeType,
			Size:        input.Body.Size,
			ExpiresIn:   sessionTTL,
		})
		if err != nil {
			return nil, nil, "", huma.Error500InternalServerError("failed to create media upload session")
		}
		return session, nil, "", nil
	}
	if h.storage == nil {
		return nil, nil, "", huma.Error400BadRequest("streaming media upload sessions are unavailable")
	}
	return &mediastore.DirectUploadSession{
		Method: http.MethodPut,
		URL:    "/api/v1/media/upload-session/" + id.String() + "/content",
		Headers: map[string]string{
			"Content-Type": params.mimeType,
		},
		Key:       objectKey.String(),
		ExpiresAt: time.Now().UTC().Add(sessionTTL),
	}, nil, "", nil
}

func (h *MediaHandler) completeMediaUploadSession(ctx context.Context, input *CompleteMediaUploadSessionInput) (*CompleteMediaUploadSessionOutput, error) {
	userID := middleware.GetUserID(ctx)
	workspaceID := strings.TrimSpace(input.Body.WorkspaceID)
	if workspaceID == "" {
		return nil, huma.Error400BadRequest(errWorkspaceIDRequired)
	}

	result, err := h.completeDirectMediaUpload(ctx, userID, workspaceID, input.PathID, input.Body.AcceptPending)
	if errors.Is(err, errDirectUploadVerifying) {
		return &CompleteMediaUploadSessionOutput{Status: http.StatusAccepted, RetryAfter: directUploadVerifyRetryAfterSeconds, Body: result}, nil
	}
	if err != nil {
		return nil, err
	}
	return &CompleteMediaUploadSessionOutput{Status: http.StatusOK, Body: result}, nil
}

func mediaUploadSessionTTL(size int64) time.Duration {
	if size <= 0 {
		return MediaUploadSessionTTL
	}
	estimated := 10*time.Minute + time.Duration(size/(1024*1024))*time.Second
	if estimated < MediaUploadSessionTTL {
		return MediaUploadSessionTTL
	}
	if estimated > maxMediaUploadSessionTTL {
		return maxMediaUploadSessionTTL
	}
	return estimated
}

func (h *MediaHandler) supportsUploadSessions() bool {
	if h.storage == nil {
		return false
	}
	return h.storage.Driver() == "local" || h.storage.Driver() == "s3"
}

func (h *MediaHandler) completeDirectMediaUpload(ctx context.Context, userID, workspaceID, mediaID string, acceptPending bool) (MediaUploadResult, error) {
	media, err := h.loadDirectMediaUpload(ctx, userID, workspaceID, mediaID)
	if err != nil {
		return MediaUploadResult{}, err
	}
	result, err := h.finishDirectMediaUpload(ctx, userID, media, acceptPending)
	if err == nil || errors.Is(err, errDirectUploadVerifying) {
		return result, err
	}
	// Another completion or the verification job can seal the upload while this
	// call works on the incoming object. Continue from what that one recorded.
	current, loadErr := h.loadDirectMediaUpload(ctx, userID, workspaceID, mediaID)
	if loadErr != nil || current.FilePath == media.FilePath {
		return result, err
	}
	return h.finishDirectMediaUpload(ctx, userID, current, acceptPending)
}

func (h *MediaHandler) finishDirectMediaUpload(ctx context.Context, userID string, media models.MediaAttachment, acceptPending bool) (MediaUploadResult, error) {
	var result MediaUploadResult
	workspaceID := media.WorkspaceID
	if directMediaUploadFinalized(media) {
		if err := h.completeProjectAssetForMedia(ctx, workspaceID, media.ID, media.FileHash); err != nil {
			return result, err
		}
		return mediaUploadResultFromAttachment(media, false), nil
	}

	ctx, release, err := reserveInspectionBuffer(ctx, userID, media.Size)
	if err != nil {
		return result, err
	}
	defer release()
	object, inspection, err := h.inspectStoredDirectUpload(ctx, &media, acceptPending)
	defer object.Discard(ctx, h.db, h.storage)
	if errors.Is(err, errDirectUploadVerifying) {
		result = mediaUploadResultFromAttachment(media, false)
		result.ProcessingStatus = directUploadVerifyingStatus
		result.ProcessingProgress = 0
		return result, err
	}
	if err != nil {
		return result, err
	}

	if err := h.checkDirectUploadQuota(ctx, workspaceID, media, inspection.Size); err != nil {
		return result, err
	}

	validationContent := inspection.Content
	if len(validationContent) == 0 {
		validationContent = inspection.Prefix
	}
	if err := validateMediaAssetContent(media.AssetKind, media.OriginalFilename, media.MimeType, validationContent); err != nil {
		h.discardInvalidDirectUpload(ctx, &media)
		return result, huma.Error400BadRequest(err.Error())
	}

	inspected, err := h.inspectMediaImage(ctx, workspaceID, detectedMediaMimeType(inspection.Prefix, media.MimeType, media.OriginalFilename), validationContent, true)
	if err != nil {
		if isTemporaryMediaImageError(err) {
			return result, err
		}
		h.discardInvalidDirectUpload(ctx, &media)
		return result, huma.Error400BadRequest(err.Error())
	}
	inspection.InspectedImage = inspected

	if duplicate, found, err := h.deduplicateDirectMediaUpload(ctx, media, object, inspection); err != nil {
		return result, err
	} else if found {
		return duplicate, nil
	}

	finished, err := h.finalizeDirectMediaUploadRecord(ctx, media, object, inspection)
	if err != nil {
		return h.recoverDirectUploadFinalization(ctx, media, object, inspection, err)
	}
	return h.completeProjectAssetUpload(ctx, workspaceID, finished, finished.FileHash)
}

// DeferredUploadVerificationBytes is the stored size above which a completion
// call that accepts a pending answer hands hashing to a background job. Reading
// a cold object takes longer than a proxy waits for a response.
var DeferredUploadVerificationBytes int64 = 512 << 20

const (
	directUploadVerifyingStatus         = "verifying"
	directUploadVerifyRetryAfterSeconds = "2"
)

// errDirectUploadVerifying means a background job is still verifying the upload.
var errDirectUploadVerifying = errors.New("media upload verification is pending")

// inspectStoredDirectUpload assembles a multipart upload when needed, then
// inspects the stored object: from a recorded background verification, by
// requesting one, or by sealing and reading it inline. Invalid content retires
// the reservation. The caller discards the returned object, also after an
// error, unless its row adopted it.
func (h *MediaHandler) inspectStoredDirectUpload(ctx context.Context, media *models.MediaAttachment, acceptPending bool) (*medialifecycle.UploadObject, mediaUploadInspection, error) {
	if media.MultipartUploadID != "" {
		if err := h.completeMultipartStorageUpload(ctx, media); err != nil {
			return nil, mediaUploadInspection{}, err
		}
	}
	object := &medialifecycle.UploadObject{Path: media.FilePath}
	var inspection mediaUploadInspection
	var err error
	switch {
	case mediauploadverify.Recorded(h.storage, *media):
		inspection, err = h.recordedDirectUploadInspection(*media)
	case acceptPending && media.Size > DeferredUploadVerificationBytes:
		sizeLimit := mediaUploadSizeLimit(media.AssetKind, media.OriginalFilename, media.MimeType)
		if err := mediauploadverify.Enqueue(ctx, h.db, media.ID, sizeLimit); err != nil {
			log.Printf("failed to enqueue verification of media upload %s: %v", media.ID, err)
			return nil, mediaUploadInspection{}, huma.Error500InternalServerError("failed to verify media upload")
		}
		return nil, mediaUploadInspection{}, errDirectUploadVerifying
	default:
		object, inspection, err = h.inspectDirectMediaUpload(ctx, *media)
	}
	if err != nil {
		var validation huma.StatusError
		if errors.As(err, &validation) && validation.GetStatus() == http.StatusBadRequest {
			h.discardInvalidDirectUpload(ctx, media)
		}
	}
	return object, inspection, err
}

// errDirectUploadImageDimensions marks an image whose bytes decode without
// usable dimensions. Such an upload is discarded instead of becoming ready.
var errDirectUploadImageDimensions = errors.New("uploaded image dimensions could not be determined")

func (h *MediaHandler) recoverDirectUploadFinalization(
	ctx context.Context,
	media models.MediaAttachment,
	object *medialifecycle.UploadObject,
	inspection mediaUploadInspection,
	err error,
) (MediaUploadResult, error) {
	if errors.Is(err, errDirectUploadImageDimensions) {
		h.discardInvalidDirectUpload(ctx, &media)
		return MediaUploadResult{}, huma.Error400BadRequest(err.Error())
	}
	if duplicate, deduped, _ := h.deduplicateDirectMediaUpload(ctx, media, object, inspection); deduped {
		return duplicate, nil
	}
	return MediaUploadResult{}, err
}

// Retain the failed reservation until the lifecycle sweep, which runs after
// every issued upload capability has expired. A late PUT then still has a
// durable object key and remains included in stored-byte accounting.
func (h *MediaHandler) discardInvalidDirectUpload(ctx context.Context, media *models.MediaAttachment) {
	if err := h.retirePendingDirectUpload(ctx, media); err != nil {
		log.Printf("failed to invalidate direct upload %s: %v", media.ID, err)
	}
}

func (h *MediaHandler) retirePendingDirectUpload(ctx context.Context, media *models.MediaAttachment) error {
	cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), mediaUploadCleanupTimeout)
	defer cancel()
	// The verification job can have sealed the upload since the caller read it,
	// so the row says which object to delete.
	var retired []models.MediaAttachment
	if err := h.db.NewUpdate().Model((*models.MediaAttachment)(nil)).Set("processing_status = ?", mediaFailedStatus).
		Where("id = ? AND workspace_id = ? AND file_hash LIKE ? AND processing_status IN (?, ?)", media.ID, media.WorkspaceID, "pending:%", mediaProcessingStatus, mediaUploadingStatus).
		Returning("file_path").Scan(cleanupCtx, &retired); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if media.MultipartUploadID != "" && mediastore.Unfinished(*media) {
		h.abortMultipartUploadBestEffort(cleanupCtx, filepath.Base(media.FilePath), media.MultipartUploadID)
	}
	if len(retired) == 0 {
		return nil
	}
	// Immediate cleanup is best effort. The retained tombstone causes another
	// durable deletion after the capability lifetime, including any later PUT.
	if err := h.deleteMediaFiles(cleanupCtx, &retired[0]); err != nil {
		log.Printf("failed to remove retired direct upload %s: %v", media.ID, err)
	}
	return nil
}

func (h *MediaHandler) checkDirectUploadQuota(ctx context.Context, workspaceID string, media models.MediaAttachment, size int64) error {
	if isInternalMediaAssetKind(media.AssetKind) {
		return nil
	}
	if err := h.checkUploadQuotaExcludingMedia(ctx, workspaceID, size, media.ID); err != nil {
		if media.AssetKind == "project_asset" {
			_ = videoprojects.MarkAssetNeedsStorageForMedia(ctx, h.db, workspaceID, media.ID, err.Error())
		}
		return huma.Error400BadRequest(err.Error())
	}
	return nil
}

func (h *MediaHandler) deduplicateDirectMediaUpload(ctx context.Context, media models.MediaAttachment, object *medialifecycle.UploadObject, inspection mediaUploadInspection) (MediaUploadResult, bool, error) {
	if !mediaUploadSupportsDeduplication(media.Source, media.AssetKind) {
		return MediaUploadResult{}, false, nil
	}
	verified := media
	verified.FileHash, verified.FilePath = inspection.FileHash, object.Path
	existing, found, err := h.reuseVerifiedUpload(ctx, verified, inspection.Content)
	if err != nil || !found {
		return MediaUploadResult{}, false, err
	}
	if err := h.repairDimensionlessDirectUploadDuplicate(ctx, &existing, inspection.Content); err != nil {
		return MediaUploadResult{}, false, huma.Error500InternalServerError("failed to prepare duplicate image metadata")
	}
	if err := h.transferMediaTagAssignments(ctx, media.ID, existing.ID); err != nil {
		return MediaUploadResult{}, false, err
	}
	if err := h.retirePendingDirectUpload(ctx, &media); err != nil {
		return MediaUploadResult{}, false, huma.Error500InternalServerError("failed to deduplicate media upload")
	}
	return mediaUploadResultFromAttachment(existing, true), true, nil
}

func (h *MediaHandler) completeProjectAssetUpload(ctx context.Context, workspaceID string, media models.MediaAttachment, fileHash string) (MediaUploadResult, error) {
	var result MediaUploadResult
	if err := h.completeProjectAssetForMedia(ctx, workspaceID, media.ID, fileHash); err != nil {
		return result, err
	}

	return mediaUploadResultFromAttachment(media, false), nil
}

func (h *MediaHandler) completeProjectAssetForMedia(ctx context.Context, workspaceID, mediaID, fileHash string) error {
	if err := videoprojects.CompleteAssetForMedia(ctx, h.db, workspaceID, mediaID, fileHash); err != nil {
		return huma.Error500InternalServerError("failed to complete Project Asset")
	}
	return nil
}

// repairDimensionlessDirectUploadDuplicate prevents a newly validated image
// upload from resolving to a legacy ready row without usable dimensions.
// The uploaded bytes have already passed validation and are hash-identical to
// the existing row. Update its metadata before retiring the new reservation.
func (h *MediaHandler) repairDimensionlessDirectUploadDuplicate(
	ctx context.Context,
	existing *models.MediaAttachment,
	inspectedContent []byte,
) error {
	if !strings.HasPrefix(strings.ToLower(existing.MimeType), "image/") ||
		(existing.Width > 0 && existing.Height > 0) {
		return nil
	}
	if len(inspectedContent) == 0 {
		return fmt.Errorf("validated image bytes are unavailable")
	}
	mimeType := strings.ToLower(strings.TrimSpace(strings.Split(existing.MimeType, ";")[0]))
	width, height, err := h.inspectMediaImageDimensions(ctx, existing.WorkspaceID, mimeType, inspectedContent)
	if err != nil || width <= 0 || height <= 0 {
		return fmt.Errorf("duplicate image dimensions are invalid")
	}
	_, err = h.db.NewUpdate().Model((*models.MediaAttachment)(nil)).
		Set("width = ?", width).
		Set("height = ?", height).
		Set("aspect_ratio = ?", mediaAspectRatio(width, height)).
		Where("id = ? AND workspace_id = ? AND file_hash = ? AND processing_status = ?",
			existing.ID, existing.WorkspaceID, existing.FileHash, mediaReadyStatus).
		Exec(ctx)
	if err != nil {
		return err
	}
	if err := h.db.NewSelect().Model(existing).
		Where("id = ? AND workspace_id = ?", existing.ID, existing.WorkspaceID).Scan(ctx); err != nil {
		return err
	}
	if existing.ProcessingStatus != mediaReadyStatus || existing.Width <= 0 || existing.Height <= 0 {
		return fmt.Errorf("duplicate image is no longer publishable")
	}
	return nil
}

func (h *MediaHandler) loadDirectMediaUpload(ctx context.Context, userID, workspaceID, mediaID string) (models.MediaAttachment, error) {
	var media models.MediaAttachment
	if strings.TrimSpace(mediaID) == "" {
		return media, huma.Error400BadRequest("media id is required")
	}
	if err := h.db.NewSelect().Model(&media).Where("id = ?", mediaID).Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return media, huma.Error404NotFound(errMediaNotFound)
		}
		return media, huma.Error500InternalServerError("failed to fetch media")
	}
	if media.WorkspaceID != workspaceID {
		return media, huma.Error403Forbidden(errWorkspaceAccessDenied)
	}
	if err := requireWorkspaceLevel(ctx, h.db, workspaceID, userID, workspaceaccess.LevelEdit); err != nil {
		return media, err
	}
	if !directMediaUploadFinalized(media) &&
		media.ProcessingStatus != mediaReadyStatus &&
		media.ProcessingStatus != mediaProcessingStatus {
		return media, huma.Error400BadRequest("This upload already finished or expired. Start the upload again.")
	}
	if media.StorageType != h.storage.Driver() {
		return media, huma.Error400BadRequest("The server's storage changed during this upload. Start the upload again.")
	}
	return media, nil
}

func directMediaUploadFinalized(media models.MediaAttachment) bool {
	return media.ProcessingStatus == mediaReadyStatus ||
		(strings.TrimSpace(media.FileHash) != "" && !mediastore.Unfinished(media))
}

// inspectDirectMediaUpload seals the upload and reads the sealed object, so
// what it checks is what the media row will name.
func (h *MediaHandler) inspectDirectMediaUpload(ctx context.Context, media models.MediaAttachment) (*medialifecycle.UploadObject, mediaUploadInspection, error) {
	sizeLimit := mediaUploadSizeLimit(media.AssetKind, media.OriginalFilename, media.MimeType)
	object, err := mediauploadverify.Seal(ctx, h.db, h.storage, media, sizeLimit)
	if err != nil {
		return nil, mediaUploadInspection{}, directUploadReadError(media.ID, err, sizeLimit)
	}
	inspection, err := h.readDirectMediaUpload(ctx, object, media, sizeLimit)
	return object, inspection, err
}

func directUploadReadError(mediaID string, err error, sizeLimit int64) error {
	var validation *mediauploadverify.ValidationError
	if !errors.As(err, &validation) {
		log.Printf("failed to read uploaded media %s: %v", mediaID, err)
	}
	if errors.Is(err, fs.ErrNotExist) {
		return huma.Error400BadRequest("The uploaded file could not be found. Start the upload again.")
	}
	return directUploadVerificationError(err, sizeLimit)
}

func (h *MediaHandler) readDirectMediaUpload(ctx context.Context, object *medialifecycle.UploadObject, media models.MediaAttachment, sizeLimit int64) (mediaUploadInspection, error) {
	var inspection mediaUploadInspection
	file, err := h.storage.Open(ctx, filepath.Base(object.Path))
	if err != nil {
		return inspection, directUploadReadError(media.ID, err, sizeLimit)
	}
	defer file.Close()

	if media.Size <= MaxBufferedMediaUploadBytes {
		content, readErr := inflight.ReadUpload(ctx, file, media.Size)
		if errors.Is(readErr, inflight.ErrTooLarge) {
			return inspection, directUploadVerificationError(mediauploadverify.CheckRead(media.Size+1, media.Size, sizeLimit), sizeLimit)
		}
		if readErr != nil {
			return inspection, directUploadReadError(media.ID, readErr, sizeLimit)
		}
		inspection.Content = content
		inspection.Size = int64(len(content))
		if len(content) > 512 {
			inspection.Prefix = content[:512]
		} else {
			inspection.Prefix = content
		}
		hash := sha256.Sum256(content)
		inspection.FileHash = hex.EncodeToString(hash[:])
		if err := mediauploadverify.CheckRead(inspection.Size, media.Size, sizeLimit); err != nil {
			return mediaUploadInspection{}, directUploadVerificationError(err, sizeLimit)
		}
		return inspection, nil
	}
	streamed, err := mediauploadverify.Stream(file, media.Size, sizeLimit)
	if err != nil {
		return mediaUploadInspection{}, directUploadReadError(media.ID, err, sizeLimit)
	}
	return mediaUploadInspection{Prefix: streamed.Prefix, Size: streamed.Size, FileHash: streamed.FileHash}, nil
}

// recordedDirectUploadInspection rebuilds the inspection a background job
// recorded, so completion does not read the object again.
func (h *MediaHandler) recordedDirectUploadInspection(media models.MediaAttachment) (mediaUploadInspection, error) {
	sizeLimit := mediaUploadSizeLimit(media.AssetKind, media.OriginalFilename, media.MimeType)
	if media.UploadVerificationError != "" {
		return mediaUploadInspection{}, directUploadVerificationError(&mediauploadverify.ValidationError{Code: media.UploadVerificationError}, sizeLimit)
	}
	return mediaUploadInspection{Prefix: media.UploadVerifiedPrefix, Size: media.UploadVerifiedSize, FileHash: media.UploadVerifiedHash}, nil
}

// directUploadVerificationError gives a verification failure the response the
// inline inspection has always returned.
func directUploadVerificationError(err error, sizeLimit int64) error {
	var validation *mediauploadverify.ValidationError
	if !errors.As(err, &validation) {
		return huma.Error503ServiceUnavailable("OpenPost couldn’t read the uploaded file. Try again.")
	}
	switch validation.Code {
	case mediauploadverify.CodeEmpty:
		return huma.Error400BadRequest("The uploaded file is empty. Choose the file again and retry the upload.")
	case mediauploadverify.CodeTooLarge:
		return huma.Error400BadRequest(mediaUploadSizeError(sizeLimit))
	default:
		return huma.Error400BadRequest("The file changed while it was uploading. Upload it again.")
	}
}

func (h *MediaHandler) reuseVerifiedUpload(ctx context.Context, upload models.MediaAttachment, content []byte) (models.MediaAttachment, bool, error) {
	var existing models.MediaAttachment
	err := h.db.NewSelect().Model(&existing).
		Where("workspace_id = ? AND file_hash = ? AND id != ?", upload.WorkspaceID, upload.FileHash, upload.ID).
		Where("(source = ? OR source = '' OR source IS NULL)", "upload").
		Where("(asset_kind = ? OR asset_kind = '' OR asset_kind IS NULL)", "library").
		Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return existing, false, nil
	}
	if err != nil {
		return existing, false, huma.Error500InternalServerError("failed to check duplicate media")
	}
	err = mediastore.CheckMedia(ctx, h.storage, existing)
	if errors.Is(err, fs.ErrNotExist) {
		err = h.restoreMissingObject(ctx, existing, upload, content)
	}
	if err != nil {
		return existing, false, huma.Error503ServiceUnavailable("OpenPost couldn’t access the file. Try uploading it again.")
	}
	reanalyze := existing.ProcessingStatus == mediaFailedStatus && mediaanalysis.IsTimeBased(existing.MimeType) && h.video != nil
	if err := retainUpload(ctx, h.db, &existing, upload.RetentionClass, reanalyze); err != nil {
		return existing, false, err
	}
	if reanalyze {
		h.enqueueVideoAnalysis(ctx, existing.ID)
	}
	return existing, true, nil
}

// Only server-verified uploads reach this path. Repair the original key before
// retiring the duplicate so existing posts and signed links still work.
func (h *MediaHandler) restoreMissingObject(ctx context.Context, existing, upload models.MediaAttachment, content []byte) error {
	var source io.Reader = bytes.NewReader(content)
	if len(content) == 0 {
		file, err := mediastore.OpenMedia(ctx, h.storage, upload)
		if err != nil {
			return err
		}
		defer file.Close()
		source = file
	}
	_, err := mediastore.SaveWithContentType(ctx, h.storage, filepath.Base(existing.FilePath), source, existing.MimeType)
	return err
}

// directUploadImageMetadata measures an uploaded image. A ready image with
// zero dimensions cannot be used in a Bluesky gallery, so such an upload is
// never finalized as publishable.
func (h *MediaHandler) directUploadImageMetadata(ctx context.Context, workspaceID, mediaID, mimeType string, inspection mediaUploadInspection) (int, int, Thumbnails, error) {
	if !strings.HasPrefix(mimeType, "image/") {
		return 0, 0, Thumbnails{}, nil
	}
	inspected := inspection.InspectedImage
	if inspected == nil {
		var err error
		inspected, err = h.inspectMediaImage(ctx, workspaceID, mimeType, inspection.Content, true)
		if err != nil {
			if isTemporaryMediaImageError(err) {
				return 0, 0, Thumbnails{}, err
			}
			return 0, 0, Thumbnails{}, errDirectUploadImageDimensions
		}
	}
	if inspected == nil || inspected.Width <= 0 || inspected.Height <= 0 {
		return 0, 0, Thumbnails{}, errDirectUploadImageDimensions
	}
	return inspected.Width, inspected.Height, h.persistImageThumbnails(ctx, mediaID, inspected.Thumbnails), nil
}

func (h *MediaHandler) finalizeDirectMediaUploadRecord(ctx context.Context, media models.MediaAttachment, object *medialifecycle.UploadObject, inspection mediaUploadInspection) (models.MediaAttachment, error) {
	mimeType := detectedMediaMimeType(inspection.Prefix, media.MimeType, media.OriginalFilename)
	width, height, thumbnails, err := h.directUploadImageMetadata(ctx, media.WorkspaceID, media.ID, mimeType, inspection)
	if err != nil {
		return media, err
	}
	thumbsJSON := ""
	if encoded, err := json.Marshal(thumbnails); err == nil {
		thumbsJSON = string(encoded)
	}

	reservedPath := media.FilePath
	media.FilePath = object.Path
	media.MimeType = mimeType
	media.ProcessingStatus = mediaReadyStatus
	media.ProcessingProgress = 100
	media.Size = inspection.Size
	media.FileHash = inspection.FileHash
	media.Width = width
	media.Height = height
	media.ThumbnailsJSON = thumbsJSON
	media.DominantType = dominantMediaType(mimeType)
	media.AspectRatio = mediaAspectRatio(width, height)
	media.AnalysisStatus = mediaanalysis.AnalysisStatusReady
	if mediaanalysis.IsTimeBased(mimeType) && h.video != nil {
		media.ProcessingStatus = mediaProcessingStatus
		media.ProcessingProgress = 0
		media.AnalysisStatus = mediaanalysis.AnalysisStatusPending
		media.AnalysisError = ""
	}
	err = h.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		// Take the same workspace lock as reservation and insert before the CAS.
		if err := lockWorkspaceRow(ctx, tx, media.WorkspaceID); err != nil {
			return err
		}
		res, err := tx.NewUpdate().
			Model(&media).
			Column("file_path", "mime_type", "processing_status", "processing_progress", "size", "file_hash", "width", "height", "duration_ms", "frame_rate", "thumbnails", "dominant_type", "aspect_ratio", "analysis_status", "analysis_error", "thumbnail_object_key").
			Where("id = ? AND workspace_id = ? AND file_path = ? AND file_hash LIKE ? AND processing_status = ?", media.ID, media.WorkspaceID, reservedPath, "pending:%", mediaProcessingStatus).
			Exec(ctx)
		if err != nil {
			return err
		}
		changed, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if changed == 0 {
			if err := tx.NewSelect().Model(&media).Where("id = ? AND workspace_id = ?", media.ID, media.WorkspaceID).Scan(ctx); err != nil {
				return err
			}
			if !directMediaUploadFinalized(media) {
				return huma.Error400BadRequest("This upload already finished or expired. Start the upload again.")
			}
			return nil
		}
		if err := object.Adopt(ctx, tx); err != nil {
			return err
		}
		return h.serializeMediaAdmission(ctx, tx, media, media.ID, true)
	})
	if err != nil {
		return media, mediaAdmissionHTTPError(err, "failed to finalize media upload")
	}
	h.checkFinishedPublicURL(ctx, &media)

	if mediaanalysis.IsTimeBased(mimeType) && h.video != nil {
		h.enqueueVideoAnalysis(ctx, media.ID)
	}
	return media, nil
}

// checkFinishedPublicURL runs after the upload is committed: the check fetches
// /media/, which serves the file only once it is finished.
func (h *MediaHandler) checkFinishedPublicURL(ctx context.Context, media *models.MediaAttachment) {
	h.applyPublicURLVerification(ctx, media)
	if _, err := h.db.NewUpdate().Model(media).
		Column("public_url_ready", "public_url_checked_at", "public_url_status", "public_url_error").
		WherePK().Exec(ctx); err != nil {
		log.Printf("failed to record the public link check of media %s: %v", media.ID, err)
	}
}

//nolint:gocyclo // Auth, session claiming, bounded streaming, storage cleanup, and retry recovery form one ordered transaction boundary.
func (h *MediaHandler) uploadMediaSessionContent(c echo.Context) error {
	userID, _ := c.Get(string(middleware.UserIDKey)).(string)
	mediaID := strings.TrimSpace(c.Param("id"))
	var media models.MediaAttachment
	if err := h.db.NewSelect().Model(&media).Where("id = ?", mediaID).Scan(c.Request().Context()); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return writeProblem(c, http.StatusNotFound, "", errMediaNotFound)
		}
		return writeProblem(c, http.StatusInternalServerError, "", "failed to load media upload session")
	}
	if err := requireWorkspaceLevel(c.Request().Context(), h.db, media.WorkspaceID, userID, workspaceaccess.LevelEdit); err != nil {
		return writeProblemError(c, err)
	}
	if h.storage == nil || media.StorageType != h.storage.Driver() {
		return writeProblem(c, http.StatusBadRequest, "", "media upload session does not use this instance's storage")
	}
	// Finalized videos also use "processing" while awaiting analysis.
	// Only a pending reservation may accept bytes or clean up a failed PUT.
	if media.ProcessingStatus != mediaProcessingStatus || !mediastore.Unfinished(media) {
		return writeProblem(c, http.StatusBadRequest, "", "This upload already finished or expired. Start the upload again.")
	}
	if media.MultipartUploadID != "" {
		return writeProblem(c, http.StatusBadRequest, "", "This upload sends its parts directly to storage.")
	}
	if media.CreatedAt.IsZero() || time.Since(media.CreatedAt) > mediaUploadSessionTTL(media.Size) {
		h.markMediaUploadFailed(c.Request().Context(), media.ID)
		return writeProblem(c, http.StatusGone, "", "media upload session expired")
	}

	sizeLimit := mediaUploadSizeLimit(media.AssetKind, media.OriginalFilename, media.MimeType)
	if media.Size <= 0 || media.Size > sizeLimit {
		return writeProblem(c, http.StatusBadRequest, "", mediaUploadSizeError(sizeLimit))
	}
	if contentLength := c.Request().ContentLength; contentLength >= 0 && contentLength != media.Size {
		return writeProblem(c, http.StatusBadRequest, "", "The file changed while it was uploading. Upload it again.")
	}
	ctx := c.Request().Context()
	claimResult, err := h.db.NewUpdate().
		Model(&media).
		Set("processing_status = ?", mediaUploadingStatus).
		Where("id = ? AND file_hash = ? AND processing_status = ?", media.ID, media.FileHash, mediaProcessingStatus).
		Exec(ctx)
	if err != nil {
		return writeProblem(c, http.StatusInternalServerError, "", "failed to claim media upload session")
	}
	claimed, err := claimResult.RowsAffected()
	if err != nil || claimed != 1 {
		return writeProblem(c, http.StatusConflict, "", "media upload session is already in use")
	}
	var object *medialifecycle.UploadObject
	// A failed attempt gives up its own object and lets the client send again.
	abandon := func() {
		cleanupCtx, cancelCleanup := context.WithTimeout(context.WithoutCancel(ctx), mediaUploadCleanupTimeout)
		defer cancelCleanup()
		object.Discard(cleanupCtx, h.db, h.storage)
		if _, err := h.db.NewUpdate().Model((*models.MediaAttachment)(nil)).
			Set("processing_status = ?", mediaProcessingStatus).
			Where("id = ? AND file_hash = ? AND processing_status = ?", media.ID, media.FileHash, mediaUploadingStatus).
			Exec(cleanupCtx); err != nil {
			log.Printf("failed to reopen media upload session %s: %v", media.ID, err)
		}
	}
	key, object, err := medialifecycle.ReserveUploadObject(ctx, h.db, h.storage, media)
	if err != nil {
		abandon()
		return writeProblem(c, http.StatusInternalServerError, "", "failed to save media upload session")
	}

	counter := &countingReader{
		reader: io.LimitReader(c.Request().Body, sizeLimit+1),
	}
	savedPath, err := mediastore.SaveWithContentType(ctx, h.storage, key.String(), counter, media.MimeType)
	if err != nil {
		abandon()
		return writeProblem(c, http.StatusBadRequest, "", "failed to stream media upload")
	}
	if counter.count > sizeLimit {
		abandon()
		return writeProblem(c, http.StatusRequestEntityTooLarge, "", mediaUploadSizeError(sizeLimit))
	}
	if counter.count != media.Size {
		abandon()
		return writeProblem(c, http.StatusBadRequest, "", "The file changed while it was uploading. Upload it again.")
	}
	object.Path = savedPath
	saved := false
	err = h.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		result, err := tx.NewUpdate().
			Model((*models.MediaAttachment)(nil)).
			Set("file_path = ?, processing_status = ?", object.Path, mediaProcessingStatus).
			// An earlier check read the object this one replaces.
			Set("upload_verified_size = 0, upload_verified_hash = '', upload_verified_prefix = NULL, upload_verification_error = ''").
			Where("id = ? AND file_hash = ? AND processing_status = ?", media.ID, media.FileHash, mediaUploadingStatus).
			Exec(ctx)
		if err != nil {
			return err
		}
		updated, err := result.RowsAffected()
		if err != nil || updated != 1 {
			return err
		}
		saved = true
		return object.Adopt(ctx, tx)
	})
	if err != nil {
		abandon()
		return writeProblem(c, http.StatusInternalServerError, "", "failed to save media upload session")
	}
	if !saved {
		abandon()
		return writeProblem(c, http.StatusConflict, "", "This upload already finished or expired. Start the upload again.")
	}
	return c.NoContent(http.StatusNoContent)
}
