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
	"log"
	"mime/multipart"
	"net"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/google/uuid"
	"github.com/labstack/echo/v4"
	echoMiddleware "github.com/labstack/echo/v4/middleware"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/imageprepare"
	"github.com/openpost/backend/internal/inflight"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/services/mediaanalysis"
	"github.com/openpost/backend/internal/services/medialifecycle"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/services/usage"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

type countingReader struct {
	reader io.Reader
	count  int64
}

func (r *countingReader) Read(buffer []byte) (int, error) {
	read, err := r.reader.Read(buffer)
	r.count += int64(read)
	return read, err
}

func (h *MediaHandler) deleteMediaFiles(ctx context.Context, media *models.MediaAttachment) error {
	if err := h.storage.Delete(ctx, filepath.Base(media.FilePath)); err != nil {
		return err
	}

	var thumbs Thumbnails
	if media.ThumbnailsJSON != "" {
		_ = json.Unmarshal([]byte(media.ThumbnailsJSON), &thumbs)
	}

	if thumbs.SM != "" {
		_ = mediastore.DeleteForCleanup(ctx, h.storage, thumbs.SM)
	}
	if thumbs.MD != "" {
		_ = mediastore.DeleteForCleanup(ctx, h.storage, thumbs.MD)
	}
	if media.ThumbnailObjectKey != "" {
		_ = mediastore.DeleteForCleanup(ctx, h.storage, media.ThumbnailObjectKey)
	}

	return nil
}

// A failed insert may have left no row. After a confirmed insert, delete the
// files only if this rollback removed the row.
func (h *MediaHandler) rollbackMediaRecord(ctx context.Context, media *models.MediaAttachment, allowMissing bool) error {
	rollbackCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), mediaUploadCleanupTimeout)
	defer cancel()
	result, err := h.db.NewDelete().Model(media).WherePK().Exec(rollbackCtx)
	if err != nil {
		return err
	}
	deleted, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if deleted == 1 || (allowMissing && deleted == 0) {
		return h.deleteMediaFiles(rollbackCtx, media)
	}
	return fmt.Errorf("roll back media record deleted %d rows", deleted)
}

func (h *MediaHandler) RegisterLegacyRoutes(e *echo.Echo) {
	singleUploadLimit := strconv.FormatInt(MaxMediaUploadBytes+512*1024, 10)
	batchUploadLimit := strconv.FormatInt((MaxBufferedMediaUploadBytes*10)+(10*1024*1024), 10)
	// Legacy upload routes support both web (JWT) and CLI (op_cli_...)
	// credentials via the unified Authenticator. AuthMiddleware cannot
	// be used here because these are raw Echo handlers, not Huma ops.
	uploadAuth := middleware.BearerMiddleware(h.authn)
	uploadSessionContentAuth := middleware.BearerMiddleware(
		h.authn,
		middleware.RESTOperationUploadMediaSessionContent,
	)
	e.POST("/api/v1/media/upload", h.uploadMedia, echoMiddleware.BodyLimit(singleUploadLimit), uploadAuth)
	e.POST("/api/v1/media/batch-upload", h.batchUploadMedia, echoMiddleware.BodyLimit(batchUploadLimit), uploadAuth)
	e.PUT(
		"/api/v1/media/upload-session/:id/content",
		h.uploadMediaSessionContent,
		echoMiddleware.BodyLimit(singleUploadLimit),
		uploadSessionContentAuth,
	)
	e.GET("/api/v1/media/metadata", h.mediaMetadata, uploadAuth)
	read := []string{http.MethodGet, http.MethodHead}
	e.Match(read, "/media/:id", h.mediaFileHandler(false, h.serveMedia), h.optionalMediaAuth())
	e.Match(read, "/media/:id/thumb/:size", h.mediaFileHandler(true, h.serveThumbnailSize), h.optionalMediaAuth())
	e.Match(read, "/media/:id/poster", h.mediaFileHandler(true, h.serveVideoPoster), h.optionalMediaAuth())
	e.Match(read, "/api/v1/review-links/:link/media/:id", h.serveReviewLinkMedia)
}

// Multipart fields may follow the file. Bound parsing before FormValue can
// spool it, using the largest allowance the credential can legitimately use.
// Internal previews retain their existing buffered-media ceiling.
func (h *MediaHandler) boundLegacyUploadBody(c echo.Context, userID string, batch bool) error {
	ctx := c.Request().Context()
	var workspaceIDs []string
	if err := h.db.NewSelect().Model((*models.WorkspaceMember)(nil)).Column("workspace_id").Where("user_id = ? AND status = ? AND role IN (?)", userID, models.WorkspaceMemberStatusActive, bun.List([]string{models.WorkspaceRoleAdmin, models.WorkspaceRoleEditor})).Scan(ctx, &workspaceIDs); err != nil {
		return err
	}
	maximum := MaxMediaUploadBytes
	if batch {
		maximum = MaxBufferedMediaUploadBytes * 10
	}
	// Bound metadata and multipart framing too, independently of the media limit.
	const envelopeBytes = 512 * 1024
	contentLength := c.Request().ContentLength
	needed := contentLength - envelopeBytes
	if contentLength < 0 {
		needed = maximum
	}
	allowance, err := h.uploadAllowance(ctx, userID, workspaceIDs, maximum, needed)
	if err != nil {
		return err
	}
	capBytes := min(maximum, allowance) + envelopeBytes
	if contentLength > capBytes {
		return huma.NewError(http.StatusRequestEntityTooLarge, "upload exceeds available media capacity")
	}
	c.Request().Body = http.MaxBytesReader(c.Response(), c.Request().Body, capBytes)
	// File parts go to disk. Only validation can reserve a full file in memory.
	err = c.Request().ParseMultipartForm(0)
	var sizeErr *http.MaxBytesError
	if errors.As(err, &sizeErr) {
		return huma.NewError(http.StatusRequestEntityTooLarge, "upload exceeds available media capacity")
	}
	return err
}

// uploadAllowance returns how much one request may upload into the caller's
// roomiest Workspace. Every upload may be as large as a buffered file, because
// the quota of the Workspace it names is checked after parsing. It stops
// counting stored files as soon as the needed size is covered.
func (h *MediaHandler) uploadAllowance(ctx context.Context, userID string, workspaceIDs []string, maximum, needed int64) (int64, error) {
	allowance := min(maximum, MaxBufferedMediaUploadBytes)
	// Nothing makes room for a request above the ceiling.
	counts := needed > allowance && needed <= maximum
	editable := false
	now := time.Now().UTC()
	for _, workspaceID := range workspaceIDs {
		allowed, err := h.userCanEditWorkspace(ctx, workspaceID, userID)
		if err != nil {
			return 0, err
		}
		if !allowed {
			continue
		}
		editable = true
		if !counts || allowance >= needed {
			break
		}
		remaining, err := h.workspaceUploadAllowance(ctx, workspaceID, maximum, allowance, now)
		if err != nil {
			return 0, err
		}
		allowance = max(allowance, remaining)
	}
	if !editable {
		return 0, huma.Error403Forbidden(errWorkspaceAccessDenied)
	}
	return allowance, nil
}

func (h *MediaHandler) workspaceUploadAllowance(ctx context.Context, workspaceID string, maximum, currentBest int64, now time.Time) (int64, error) {
	remaining := maximum
	for _, metric := range []entitlements.LimitKey{entitlements.LimitMediaBytesStored, entitlements.LimitMediaBytesUploadedMonthly} {
		decision, err := h.quota.Check(ctx, entitlements.Request{WorkspaceID: workspaceID, Limit: metric, Current: 0, Amount: 1})
		if err != nil {
			return 0, err
		}
		if decision.Unlimited {
			continue
		}
		if decision.Limit <= currentBest {
			return 0, nil
		}
		var current int64
		if metric == entitlements.LimitMediaBytesStored {
			current, err = medialifecycle.StoredBytes(ctx, h.db, workspaceID, "")
		} else {
			current, err = h.usage.CurrentMonthly(ctx, workspaceID, metric, now)
		}
		if err != nil {
			return 0, err
		}
		remaining = min(remaining, max(int64(0), decision.Limit-current))
		if remaining <= currentBest {
			return remaining, nil
		}
	}
	return remaining, nil
}

func (h *MediaHandler) uploadMedia(c echo.Context) error {
	userID := c.Get(string(middleware.UserIDKey)).(string)
	defer func() {
		if form := c.Request().MultipartForm; form != nil {
			_ = form.RemoveAll()
		}
	}()
	if err := h.boundLegacyUploadBody(c, userID, false); err != nil {
		status := http.StatusBadRequest
		if typed, ok := err.(huma.StatusError); ok {
			status = typed.GetStatus()
		}
		return writeProblem(c, status, "", "upload exceeds available media capacity or has invalid multipart data")
	}

	workspaceID := c.FormValue("workspace_id")
	if workspaceID == "" {
		return writeProblem(c, http.StatusBadRequest, "", errWorkspaceIDRequired)
	}

	if err := requireWorkspaceLevel(c.Request().Context(), h.db, workspaceID, userID, workspaceaccess.LevelEdit); err != nil {
		return writeProblemError(c, err)
	}

	fileHeader, err := c.FormFile("file")
	if err != nil {
		return writeProblem(c, http.StatusBadRequest, "", "file is required")
	}

	stockProvenance, err := parseStockMediaProvenance(c.FormValue("stock_provenance"))
	if err != nil {
		return writeProblem(c, http.StatusBadRequest, "", err.Error())
	}

	result, err := h.processUpload(c.Request().Context(), workspaceID, fileHeader, mediaUploadBytesInput{
		AltText:          c.FormValue("alt_text"),
		Source:           c.FormValue("source"),
		AssetKind:        c.FormValue("asset_kind"),
		RetentionClass:   c.FormValue("retention_class"),
		TagID:            c.FormValue("tag_id"),
		ParentMediaID:    c.FormValue("parent_media_id"),
		DesignDocumentID: c.FormValue("design_document_id"),
		DesignPageID:     c.FormValue("design_page_id"),
		StockProvenance:  stockProvenance,
	})
	if err != nil {
		var status huma.StatusError
		if errors.As(err, &status) {
			return writeProblemError(c, err)
		}
		return writeProblem(c, http.StatusBadRequest, "", err.Error())
	}

	return c.JSON(http.StatusOK, result)
}

func (h *MediaHandler) batchUploadMedia(c echo.Context) error {
	userID := c.Get(string(middleware.UserIDKey)).(string)
	defer func() {
		if form := c.Request().MultipartForm; form != nil {
			_ = form.RemoveAll()
		}
	}()
	if err := h.boundLegacyUploadBody(c, userID, true); err != nil {
		status := http.StatusBadRequest
		if typed, ok := err.(huma.StatusError); ok {
			status = typed.GetStatus()
		}
		return writeProblem(c, status, "", "upload exceeds available media capacity or has invalid multipart data")
	}

	workspaceID := c.FormValue("workspace_id")
	if workspaceID == "" {
		return writeProblem(c, http.StatusBadRequest, "", errWorkspaceIDRequired)
	}

	if err := requireWorkspaceLevel(c.Request().Context(), h.db, workspaceID, userID, workspaceaccess.LevelEdit); err != nil {
		return writeProblemError(c, err)
	}

	form, err := c.MultipartForm()
	if err != nil {
		return writeProblem(c, http.StatusBadRequest, "", "failed to parse multipart form")
	}

	files := form.File["files"]
	if len(files) == 0 {
		return writeProblem(c, http.StatusBadRequest, "", "no files provided")
	}

	if len(files) > 10 {
		return writeProblem(c, http.StatusBadRequest, "", "max 10 files at once")
	}

	results := []map[string]interface{}{}
	uploadErrors := []string{}

	for _, fileHeader := range files {
		result, err := h.processUpload(c.Request().Context(), workspaceID, fileHeader, mediaUploadBytesInput{})
		if err != nil {
			uploadErrors = append(uploadErrors, fileHeader.Filename+": "+err.Error())
			continue
		}
		results = append(results, result)
	}

	return c.JSON(http.StatusOK, map[string]interface{}{
		"uploaded": results,
		"errors":   uploadErrors,
	})
}

func (h *MediaHandler) normalizeUploadMetadata(ctx context.Context, input *mediaUploadBytesInput) error {
	var err error
	input.Source, input.AssetKind, err = normalizeMediaProvenance(input.Source, input.AssetKind)
	if err != nil {
		return err
	}
	input.TagID, err = h.resolveMediaUploadTag(ctx, input.WorkspaceID, input.TagID, input.AssetKind)
	if err != nil {
		return errors.New(err.Error())
	}
	input.RetentionClass, err = medialifecycle.NormalizeRetention(input.RetentionClass, input.AssetKind, input.TagID != "")
	return err
}

func (h *MediaHandler) prepareReaderUpload(ctx context.Context, input *mediaUploadBytesInput) (int64, error) {
	input.Filename = cleanUploadFilename(input.Filename)
	if input.Filename == "" {
		return 0, errors.New("filename is required")
	}
	if err := h.normalizeUploadMetadata(ctx, input); err != nil {
		return 0, err
	}
	if err := validateStockUploadProvenance(input.Source, input.StockProvenance); err != nil {
		return 0, err
	}
	limit := mediaUploadSizeLimit(input.AssetKind, input.Filename, input.DeclaredMimeType)
	if input.Size > limit {
		return 0, errors.New(mediaUploadSizeError(limit))
	}
	return limit, nil
}

func (h *MediaHandler) processUpload(ctx context.Context, workspaceID string, fileHeader *multipart.FileHeader, metadata mediaUploadBytesInput) (map[string]interface{}, error) {
	file, err := fileHeader.Open()
	if err != nil {
		return nil, errors.New("failed to open file")
	}
	defer file.Close()

	return h.processUploadStream(ctx, workspaceID, fileHeader.Filename, fileHeader.Header.Get("Content-Type"), fileHeader.Size, file, metadata)
}

func (h *MediaHandler) processUploadStream(
	ctx context.Context,
	workspaceID string,
	filename string,
	declaredMimeType string,
	size int64,
	reader io.Reader,
	metadata mediaUploadBytesInput,
) (map[string]interface{}, error) {
	metadata.WorkspaceID = workspaceID
	metadata.Filename = filename
	metadata.DeclaredMimeType = declaredMimeType
	metadata.Size = size
	sizeLimit, err := h.prepareReaderUpload(ctx, &metadata)
	if err != nil {
		return nil, err
	}
	if metadata.Size == 0 {
		return nil, errors.New("file is empty")
	}
	if metadata.AssetKind == "brand_font" {
		ctx, release, err := reserveUploadBuffer(ctx, middleware.GetUserID(ctx), metadata.Size)
		if err != nil {
			return nil, err
		}
		defer release()
		content, err := inflight.ReadUpload(ctx, reader, metadata.Size)
		if err != nil {
			return nil, errors.New("failed to read font")
		}
		if int64(len(content)) != metadata.Size {
			return nil, errors.New("uploaded media size does not match declared size")
		}
		metadata.Content = content
		return h.processUploadBytes(ctx, metadata)
	}
	return h.processStreamUpload(ctx, metadata, reader, sizeLimit)
}

// A small multipart file is already spooled locally. At quota, check its
// digest without consuming the stream. Only a potential duplicate needs to
// continue through validation and repair. New inserts still require quota.
func (h *MediaHandler) multipartDuplicate(ctx context.Context, input mediaUploadBytesInput, reader io.Reader) bool {
	file, ok := reader.(multipart.File)
	if !ok || input.Size > MaxBufferedMediaUploadBytes || !mediaUploadSupportsDeduplication(input.Source, input.AssetKind) {
		return false
	}
	hash := sha256.New()
	if n, err := io.Copy(hash, io.NewSectionReader(file, 0, input.Size)); err != nil || n != input.Size {
		return false
	}
	exists, err := h.db.NewSelect().Model((*models.MediaAttachment)(nil)).
		Where("workspace_id = ? AND file_hash = ?", input.WorkspaceID, hex.EncodeToString(hash.Sum(nil))).Exists(ctx)
	return err == nil && exists
}

//nolint:gocyclo // Streaming validation, hashing, deduplication, analysis, persistence, and usage accounting form one ordered pipeline.
func (h *MediaHandler) processStreamUpload(
	ctx context.Context,
	input mediaUploadBytesInput,
	reader io.Reader,
	sizeLimit int64,
) (map[string]interface{}, error) {
	if input.Size <= 0 && (input.Size != -1 || input.reservationID == "") {
		return nil, errors.New("file size is invalid")
	}
	if err := h.validateMediaProvenanceReferences(ctx, input.WorkspaceID, input.ParentMediaID, input.DesignDocumentID, input.DesignPageID); err != nil {
		return nil, errors.New(err.Error())
	}
	if input.reservationID == "" && !isInternalMediaAssetKind(input.AssetKind) {
		if err := h.checkUploadQuota(ctx, input.WorkspaceID, input.Size); err != nil && !h.multipartDuplicate(ctx, input, reader) {
			return nil, err
		}
	}

	if input.Size > 0 {
		sizeLimit = min(sizeLimit, input.Size)
	}
	prefix := make([]byte, min(int64(512), sizeLimit+1))
	prefixBytes, readErr := io.ReadFull(reader, prefix)
	if readErr != nil && !errors.Is(readErr, io.EOF) && !errors.Is(readErr, io.ErrUnexpectedEOF) {
		return nil, streamUploadError(readErr, input.Size, "failed to read file")
	}
	prefix = prefix[:prefixBytes]
	if len(prefix) == 0 {
		return nil, errors.New("file is empty")
	}
	if err := validateMediaAssetContent(input.AssetKind, input.Filename, input.DeclaredMimeType, prefix); err != nil {
		return nil, err
	}
	mimeType := detectedMediaMimeType(prefix, input.DeclaredMimeType, input.Filename)

	mediaID := uuid.New().String()
	objectKey := mediaID + filepath.Ext(input.Filename)
	counter := &countingReader{reader: io.MultiReader(bytes.NewReader(prefix), reader)}
	hasher := sha256.New()
	limited := io.LimitReader(counter, sizeLimit+1)
	var scan svgScan
	if inspectSVGContent(prefix) {
		limited = io.TeeReader(limited, &scan)
	}
	savedPath, err := mediastore.SaveWithContentType(ctx, h.storage, objectKey, io.TeeReader(limited, hasher), mimeType)
	if err != nil {
		_ = mediastore.DeleteForCleanup(ctx, h.storage, objectKey)
		return nil, streamUploadError(err, input.Size, "failed to save media")
	}
	keep := false
	defer func() {
		if !keep {
			_ = mediastore.DeleteForCleanup(ctx, h.storage, objectKey)
		}
	}()
	if scan.found {
		return nil, errors.New("SVG upload could not be processed")
	}
	if counter.count > sizeLimit || (input.Size >= 0 && counter.count != input.Size) {
		return nil, errors.New("uploaded media size does not match declared size")
	}
	input.Size = counter.count
	var inspected *imageprepare.Inspected
	if strings.HasPrefix(mimeType, "image/") {
		if input.Size > MaxBufferedMediaUploadBytes {
			return nil, userMessageError("The image is larger than 50 MB. Upload a smaller image.")
		}
		var release func()
		ctx, release, err = reserveUploadBuffer(ctx, middleware.GetUserID(ctx), input.Size)
		if err != nil {
			return nil, err
		}
		defer release()
		input.Content, err = h.readStoredUpload(ctx, objectKey, input.Size)
		if err != nil {
			return nil, err
		}
		if inspected, err = h.inspectMediaImage(ctx, input.WorkspaceID, mimeType, input.Content, true); err != nil {
			return nil, err
		}
	}
	fileHash := hex.EncodeToString(hasher.Sum(nil))
	media := h.newUploadedMedia(input, mediaID, savedPath, mimeType, fileHash)
	if mediaUploadSupportsDeduplication(input.Source, input.AssetKind) {
		if existing, found, duplicateErr := h.reuseVerifiedUpload(ctx, *media, input.Content); duplicateErr != nil {
			return nil, duplicateErr
		} else if found {
			if len(input.Content) > 0 {
				if err := h.repairDimensionlessDirectUploadDuplicate(ctx, &existing, input.Content); err != nil {
					return nil, errors.New("failed to prepare duplicate image metadata")
				}
			}
			return h.reuseUploadedMedia(ctx, input, existing)
		}
	}
	keep = true // saveUploadedMedia owns rollback from this point.
	return h.finishUpload(ctx, input, media, inspected)
}

// Keep retryable failures typed through streaming and storage cleanup without
// exposing errors from the storage backend in an upload response.
func temporaryUploadError(err error) huma.StatusError {
	if status, ok := errors.AsType[huma.StatusError](uploadCapacityError(err)); ok {
		switch status.GetStatus() {
		case http.StatusTooManyRequests, http.StatusServiceUnavailable:
			return status
		}
	}
	timeout, ok := errors.AsType[net.Error](err)
	if errors.Is(err, context.Canceled) || (ok && timeout.Timeout()) {
		return huma.Error503ServiceUnavailable("Upload interrupted. Try again shortly.")
	}
	return nil
}

func streamUploadError(err error, size int64, fallback string) error {
	if temporary := temporaryUploadError(err); temporary != nil {
		return temporary
	}
	if limit, ok := errors.AsType[*http.MaxBytesError](err); ok {
		if size >= 0 {
			return errors.New("uploaded media size does not match declared size")
		}
		if limit.Limit < maxRemoteMediaBytes {
			return errors.New("media quota limit exceeded")
		}
		return errors.New(mediaUploadSizeError(limit.Limit))
	}
	return errors.New(fallback)
}

func (h *MediaHandler) readStoredUpload(ctx context.Context, key string, size int64) ([]byte, error) {
	stored, err := h.storage.Open(ctx, key)
	if err != nil {
		return nil, streamUploadError(err, size, "failed to read uploaded image")
	}
	return readUploadBuffer(ctx, stored, size)
}

func readUploadBuffer(ctx context.Context, stored io.ReadCloser, size int64) ([]byte, error) {
	defer stored.Close()
	data, err := inflight.ReadUpload(ctx, stored, size)
	if err != nil || int64(len(data)) != size {
		return nil, streamUploadError(err, size, "failed to read uploaded image")
	}
	return data, nil
}

//nolint:gocyclo // Upload validation, analysis, storage, and deduplication form one ordered pipeline.
func (h *MediaHandler) processUploadBytes(ctx context.Context, input mediaUploadBytesInput) (map[string]interface{}, error) {
	input.Filename = cleanUploadFilename(input.Filename)
	if input.Filename == "" {
		return nil, errors.New("filename is required")
	}
	if input.Size < 0 {
		return nil, errors.New("file size is invalid")
	}
	input.Size = int64(len(input.Content))
	if err := inflight.CheckUploadBuffer(ctx, input.Size); err != nil {
		return nil, err
	}

	if err := h.normalizeUploadMetadata(ctx, &input); err != nil {
		return nil, err
	}
	sizeLimit := mediaUploadSizeLimit(input.AssetKind, input.Filename, input.DeclaredMimeType)
	if input.Size > sizeLimit {
		return nil, errors.New(mediaUploadSizeError(sizeLimit))
	}
	if err := validateMediaAssetContent(input.AssetKind, input.Filename, input.DeclaredMimeType, input.Content); err != nil {
		return nil, err
	}
	if err := h.validateMediaProvenanceReferences(ctx, input.WorkspaceID, input.ParentMediaID, input.DesignDocumentID, input.DesignPageID); err != nil {
		return nil, errors.New(err.Error())
	}
	hash := sha256.Sum256(input.Content)
	fileHash := hex.EncodeToString(hash[:])

	mimeType := detectedMediaMimeType(input.Content, input.DeclaredMimeType, input.Filename)
	var inspected *imageprepare.Inspected
	if input.PreparedImage != nil {
		if input.Source != "image_fit" || !input.PreparedImage.Matches(input.Content, mimeType) {
			return nil, errors.New("invalid image preparation receipt")
		}
	} else if strings.HasPrefix(mimeType, "image/") {
		var inspectErr error
		inspected, inspectErr = h.inspectMediaImage(ctx, input.WorkspaceID, mimeType, input.Content, true)
		if inspectErr != nil {
			return nil, inspectErr
		}
	}

	var existing models.MediaAttachment
	if input.StableID != "" {
		if _, err := uuid.Parse(input.StableID); err != nil || input.Source != "image_generation" || input.TagID != "" || input.StockProvenance != nil {
			return nil, errors.New("invalid durable image import")
		}
		err := h.db.NewSelect().Model(&existing).Where("id = ?", input.StableID).Scan(ctx)
		if err == nil {
			if existing.WorkspaceID != input.WorkspaceID || existing.Source != input.Source || existing.FileHash != fileHash || !existing.TrashedAt.IsZero() {
				return nil, errors.New("durable image import conflicts with stored media")
			}
			return mediaUploadMap(existing, true), nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
	}
	if mediaUploadSupportsDeduplication(input.Source, input.AssetKind) {
		upload := h.newUploadedMedia(input, "", "", mimeType, fileHash)
		if existing, found, duplicateErr := h.reuseVerifiedUpload(ctx, *upload, input.Content); duplicateErr != nil {
			return nil, duplicateErr
		} else if found {
			if err := h.repairDimensionlessDirectUploadDuplicate(ctx, &existing, input.Content); err != nil {
				return nil, errors.New("failed to prepare duplicate image metadata")
			}
			return h.reuseUploadedMedia(ctx, input, existing)
		}
	}
	if input.reservationID == "" && !isInternalMediaAssetKind(input.AssetKind) {
		if err := h.checkUploadQuota(ctx, input.WorkspaceID, input.Size); err != nil {
			return nil, err
		}
	}

	mediaID := input.StableID
	if mediaID == "" {
		mediaID = uuid.NewString()
	}
	ext := filepath.Ext(input.Filename)
	filename := mediaID + ext

	savedPath, err := mediastore.SaveWithContentType(ctx, h.storage, filename, bytes.NewReader(input.Content), mimeType)
	if err != nil {
		_ = mediastore.DeleteForCleanup(ctx, h.storage, filename)
		return nil, errors.New("failed to save media")
	}

	media := h.newUploadedMedia(input, mediaID, savedPath, mimeType, fileHash)
	return h.finishUpload(ctx, input, media, inspected)
}

func (h *MediaHandler) finishUpload(ctx context.Context, input mediaUploadBytesInput, media *models.MediaAttachment, inspected *imageprepare.Inspected) (map[string]interface{}, error) {
	mediaID, mimeType := media.ID, media.MimeType
	width, height := 0, 0
	var thumbnails Thumbnails

	if strings.HasPrefix(mimeType, "image/") {
		if input.PreparedImage != nil {
			width, height = input.PreparedImage.Width, input.PreparedImage.Height
			thumbnails = h.persistPreparedThumbnails(ctx, mediaID, input.PreparedImage)
		} else if inspected != nil {
			width, height = inspected.Width, inspected.Height
			thumbnails = h.persistImageThumbnails(ctx, mediaID, inspected.Thumbnails)
		}
		media.Width = width
		media.Height = height
		if thumbsJSON, err := json.Marshal(thumbnails); err == nil {
			media.ThumbnailsJSON = string(thumbsJSON)
		}
	}
	return h.saveUploadedMedia(ctx, input, media)
}

func (h *MediaHandler) newUploadedMedia(input mediaUploadBytesInput, mediaID, savedPath, mimeType, fileHash string) *models.MediaAttachment {
	return &models.MediaAttachment{
		ID:                 mediaID,
		WorkspaceID:        input.WorkspaceID,
		FilePath:           savedPath,
		StorageType:        h.storage.Driver(),
		MimeType:           mimeType,
		ProcessingStatus:   mediaReadyStatus,
		ProcessingProgress: 100,
		Size:               input.Size,
		OriginalFilename:   input.Filename,
		FileHash:           fileHash,
		AltText:            input.AltText,
		Source:             input.Source,
		AssetKind:          input.AssetKind,
		RetentionClass:     input.RetentionClass,
		ParentMediaID:      strings.TrimSpace(input.ParentMediaID),
		DesignDocumentID:   strings.TrimSpace(input.DesignDocumentID),
		DesignPageID:       strings.TrimSpace(input.DesignPageID),
		LastUsedAt:         time.Now().UTC(),
	}
}

func (h *MediaHandler) reuseUploadedMedia(ctx context.Context, input mediaUploadBytesInput, existing models.MediaAttachment) (map[string]interface{}, error) {
	if err := h.persistStockMediaProvenance(ctx, existing.ID, input.StockProvenance); err != nil {
		return nil, err
	}
	if err := h.addMediaTag(ctx, input.TagID, existing.ID); err != nil {
		return nil, errors.New(err.Error())
	}
	return mediaUploadMap(existing, true), nil
}

func (h *MediaHandler) recoverFailedMediaInsert(ctx context.Context, input mediaUploadBytesInput, media *models.MediaAttachment) (map[string]interface{}, error) {
	var existing models.MediaAttachment
	var found bool
	var lookupErr error
	if mediaUploadSupportsDeduplication(media.Source, media.AssetKind) {
		existing, found, lookupErr = h.reuseVerifiedUpload(ctx, *media, input.Content)
	}
	cleanupErr := h.rollbackMediaRecord(ctx, media, true)
	if cleanupErr != nil {
		log.Printf("failed to reconcile media insertion failure for %s: %v", media.ID, cleanupErr)
	}
	if lookupErr != nil || !found {
		return nil, errors.New("failed to save media record")
	}
	if cleanupErr != nil {
		return nil, errors.New("failed to reconcile media record")
	}
	return h.reuseUploadedMedia(ctx, input, existing)
}

func (h *MediaHandler) saveUploadedMedia(ctx context.Context, input mediaUploadBytesInput, media *models.MediaAttachment) (map[string]interface{}, error) {
	media.DominantType = dominantMediaType(media.MimeType)
	media.AspectRatio = mediaAspectRatio(media.Width, media.Height)
	media.AnalysisStatus = mediaanalysis.AnalysisStatusReady
	analyze := mediaanalysis.IsTimeBased(media.MimeType) && h.video != nil
	if analyze {
		media.ProcessingStatus = mediaProcessingStatus
		media.ProcessingProgress = 0
		media.AnalysisStatus = mediaanalysis.AnalysisStatusPending
	}

	if err := h.insertAdmittedMedia(ctx, media, input.reservationID); err != nil {
		return h.recoverFailedMediaInsert(ctx, input, media)
	}
	if input.OnCreated != nil {
		input.OnCreated(*media)
	}
	if err := h.addMediaTag(ctx, input.TagID, media.ID); err != nil {
		if rollbackErr := h.rollbackMediaRecord(ctx, media, false); rollbackErr != nil {
			log.Printf("failed to roll back media after tag assignment failure for %s: %v", media.ID, rollbackErr)
		}
		return nil, errors.New(err.Error())
	}
	if err := h.persistStockMediaProvenance(ctx, media.ID, input.StockProvenance); err != nil {
		if rollbackErr := h.rollbackMediaRecord(ctx, media, false); rollbackErr != nil {
			log.Printf("failed to roll back media after provenance persistence failure for %s: %v", media.ID, rollbackErr)
		}
		return nil, errors.New("failed to save stock media provenance")
	}
	if err := refreshPublicMediaState(ctx, h.db, h.publicMedia, media); err != nil {
		log.Printf("failed to persist public URL verification for media %s: %v", media.ID, err)
	}
	if analyze {
		h.enqueueVideoAnalysis(ctx, media.ID)
	}

	return mediaUploadMap(*media, false), nil
}

func mediaAdmissionHTTPError(err error, detail string) error {
	var statusError huma.StatusError
	if errors.As(err, &statusError) {
		return err
	}
	if errors.Is(err, usage.ErrQuotaExceeded) {
		return huma.Error400BadRequest("Your media storage is full. Delete unused media or upgrade your plan, then upload again.")
	}
	return huma.Error500InternalServerError(detail)
}

// serializeMediaAdmission locks the workspace row before observing its stored
// bytes. Pending sessions reserve their declared size.
func (h *MediaHandler) serializeMediaAdmission(ctx context.Context, db bun.IDB, media models.MediaAttachment, excludeID string, meter bool) error {
	if isInternalMediaAssetKind(media.AssetKind) {
		return nil
	}
	if err := lockWorkspaceRow(ctx, db, media.WorkspaceID); err != nil {
		return err
	}
	stored, err := medialifecycle.StoredBytes(ctx, db, media.WorkspaceID, excludeID)
	if err != nil {
		return err
	}
	decision, err := entitlements.CheckWithDB(ctx, h.quota, db, entitlements.Request{WorkspaceID: media.WorkspaceID, Limit: entitlements.LimitMediaBytesStored, Current: stored, Amount: media.Size})
	if err != nil {
		return err
	}
	if !decision.Allowed {
		return usage.ErrQuotaExceeded
	}
	if !meter {
		return nil
	}
	decision, err = entitlements.CheckWithDB(ctx, h.quota, db, entitlements.Request{WorkspaceID: media.WorkspaceID, Limit: entitlements.LimitMediaBytesUploadedMonthly, Amount: media.Size})
	if err != nil {
		return err
	}
	if !decision.Unlimited {
		held, err := pendingRemoteBytes(ctx, db, media.WorkspaceID, excludeID)
		if err != nil {
			return err
		}
		decision.Limit -= held
	}
	_, err = usage.IncrementMonthlyLimitedInTransaction(ctx, db, media.WorkspaceID, entitlements.LimitMediaBytesUploadedMonthly, media.Size, time.Now().UTC(), decision)
	return err
}

func (h *MediaHandler) insertAdmittedMedia(ctx context.Context, media *models.MediaAttachment, reservationID string) error {
	return h.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if err := h.serializeMediaAdmission(ctx, tx, *media, reservationID, true); err != nil {
			return err
		}
		if reservationID != "" {
			if err := deleteRemoteReservation(ctx, tx, media.WorkspaceID, reservationID, true); err != nil {
				return err
			}
		}
		_, err := tx.NewInsert().Model(media).Exec(ctx)
		return err
	})
}

func (h *MediaHandler) checkUploadQuota(ctx context.Context, workspaceID string, size int64) error {
	return h.checkUploadQuotaExcludingMedia(ctx, workspaceID, size, "")
}

func (h *MediaHandler) checkUploadQuotaExcludingMedia(ctx context.Context, workspaceID string, size int64, excludeMediaID string) error {
	uploaded, err := h.usage.CurrentMonthly(ctx, workspaceID, entitlements.LimitMediaBytesUploadedMonthly, time.Now().UTC())
	if err != nil {
		return errors.New("failed to load upload usage")
	}
	if err := h.checkQuota(ctx, workspaceID, entitlements.LimitMediaBytesUploadedMonthly, uploaded, size); err != nil {
		return err
	}

	stored, err := medialifecycle.StoredBytes(ctx, h.db, workspaceID, excludeMediaID)
	if err != nil {
		return errors.New("failed to load stored media usage")
	}
	return h.checkQuota(ctx, workspaceID, entitlements.LimitMediaBytesStored, stored, size)
}

func (h *MediaHandler) checkQuota(ctx context.Context, workspaceID string, limit entitlements.LimitKey, current, amount int64) error {
	decision, err := h.quota.Check(ctx, entitlements.Request{
		WorkspaceID: workspaceID,
		Limit:       limit,
		Current:     current,
		Amount:      amount,
	})
	if err != nil {
		return errors.New("failed to check quota")
	}
	if !decision.Allowed {
		if decision.Reason != "" {
			return errors.New(decision.Reason)
		}
		return errors.New("quota exceeded")
	}
	return nil
}

func reserveInspectionBuffer(ctx context.Context, userID string, size int64) (context.Context, func(), error) {
	if size <= 0 || size > MaxBufferedMediaUploadBytes {
		return ctx, func() {}, nil
	}
	return reserveUploadBuffer(ctx, userID, size)
}
