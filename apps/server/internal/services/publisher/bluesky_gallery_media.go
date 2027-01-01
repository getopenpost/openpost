package publisher

import (
	"context"
	"errors"
	"fmt"
	"io"
	"strings"

	"github.com/openpost/backend/internal/bounded"
	"github.com/openpost/backend/internal/imageprepare"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/providerlimits"
	"github.com/openpost/backend/internal/services/mediastore"
)

type openMediaFunc = func(context.Context, models.MediaAttachment) (io.ReadCloser, error)

func storedMediaOpener(storage mediastore.BlobStorage) openMediaFunc {
	return func(ctx context.Context, media models.MediaAttachment) (io.ReadCloser, error) {
		return mediastore.OpenMedia(ctx, storage, media)
	}
}

// preflightBlueskyGalleryMedia validates the provider media combination before
// any blob upload. Gallery images are inspected from their actual storage
// objects, never trusted solely from previously persisted image metadata.
func (s *Service) preflightBlueskyGalleryMedia(ctx context.Context, media []models.MediaAttachment) error {
	var open openMediaFunc
	if s.storage != nil {
		open = storedMediaOpener(s.storage)
	}
	return checkBlueskyGalleryMedia(ctx, media, open)
}

func checkBlueskyGalleryMedia(
	ctx context.Context,
	media []models.MediaAttachment,
	open openMediaFunc,
) error {
	if len(media) > providerlimits.BlueskyImageMaxCount {
		return fmt.Errorf("bluesky supports up to %d images per post", providerlimits.BlueskyImageMaxCount)
	}
	if len(media) == 0 {
		return nil
	}

	// This also protects 1-4-image posts and single-video posts. The retired
	// provider-wide media validator is deliberately not reintroduced.
	for i := range media {
		mimeType := strings.ToLower(strings.TrimSpace(strings.SplitN(media[i].MimeType, ";", 2)[0]))
		switch mimeType {
		case "video/mp4", "image/gif":
			// The adapter transcodes a GIF to MP4 and publishes it as a video
			// embed with gif presentation, so both share the video limits.
			return checkBlueskyExclusiveMedia(mimeType, media[i].Size, len(media))
		case "image/jpeg", "image/png", "image/webp":
			media[i].MimeType = mimeType
		default:
			return fmt.Errorf("bluesky attachment %d must be JPEG, PNG, WebP, a single GIF, or a single MP4 video", i+1)
		}
	}
	if len(media) <= providerlimits.BlueskyLegacyImageMaxCount {
		for i := range media {
			correctBlueskyImageOrientation(ctx, &media[i], open)
		}
		return nil
	}
	for i := range media {
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := verifyBlueskyGalleryObject(ctx, &media[i], open); err != nil {
			return fmt.Errorf("bluesky gallery image %d: %w", i+1, err)
		}
	}
	return nil
}

// correctBlueskyImageOrientation sets a JPEG's displayed dimensions from its
// stored header. Bluesky's CDN applies EXIF orientation, so the aspect ratio
// must too, including for rows recorded before uploads did. It is best effort:
// 1-4 image posts never fail on this read and keep recorded metadata instead.
func correctBlueskyImageOrientation(
	ctx context.Context,
	media *models.MediaAttachment,
	open openMediaFunc,
) {
	if media.MimeType != "image/jpeg" || open == nil {
		return
	}
	reader, err := open(ctx, *media)
	if err != nil {
		return
	}
	defer reader.Close()
	// EXIF and the frame header precede the image data.
	header, err := bounded.Prefix(reader, 512*1024)
	if err != nil {
		return
	}
	if width, height, err := imageprepare.DisplaySize(header); err == nil && width > 0 && height > 0 {
		media.Width, media.Height = width, height
	}
}

func checkBlueskyExclusiveMedia(mimeType string, size int64, count int) error {
	kind := "video"
	if mimeType == "image/gif" {
		kind = "gif"
		if count != 1 {
			return fmt.Errorf("bluesky supports only one gif per post and cannot mix it with other attachments")
		}
	}
	if count != 1 {
		return fmt.Errorf("bluesky does not support mixing video with other attachments")
	}
	if size > providerlimits.BlueskyVideoMaxBytes {
		return fmt.Errorf("bluesky %s exceeds the supported size limit", kind)
	}
	return nil
}

// verifyBlueskyGalleryObject reads at most one byte beyond the 2 MB provider
// limit and validates the stored object inside the isolated image worker.
func verifyBlueskyGalleryObject(
	ctx context.Context,
	media *models.MediaAttachment,
	open openMediaFunc,
) error {
	if open == nil {
		return fmt.Errorf("stored object is unavailable")
	}
	reader, err := open(ctx, *media)
	if err != nil {
		return &galleryStorageError{message: "stored object cannot be opened", cause: err}
	}
	defer reader.Close()

	const maxBytes = int64(providerlimits.BlueskyImageMaxBytes)
	content, err := bounded.Prefix(reader, maxBytes+1)
	if err != nil {
		return &galleryStorageError{message: "stored object cannot be read", cause: err}
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	size := int64(len(content))
	if size == 0 {
		return fmt.Errorf("stored object is empty")
	}
	if size > maxBytes {
		return fmt.Errorf("stored object exceeds %d bytes", maxBytes)
	}
	if media.Size > 0 && media.Size != size {
		return fmt.Errorf("stored object size does not match recorded metadata")
	}

	inspected, err := inspectStoredBlueskyGalleryImage(ctx, *media, content)
	if err != nil {
		return err
	}
	// Rows recorded before uploads applied EXIF orientation hold the raw
	// pixel size; either orientation of the actual size is consistent.
	if (media.Width > 0 || media.Height > 0) &&
		[2]int{media.Width, media.Height} != [2]int{inspected.Width, inspected.Height} &&
		[2]int{media.Width, media.Height} != [2]int{inspected.RawWidth, inspected.RawHeight} {
		return fmt.Errorf("stored image dimensions do not match recorded metadata")
	}
	media.Width = inspected.Width
	media.Height = inspected.Height
	media.Size = size
	return nil
}

func inspectStoredBlueskyGalleryImage(ctx context.Context, media models.MediaAttachment, content []byte) (*imageprepare.Inspected, error) {
	var format string
	switch media.MimeType {
	case "image/jpeg":
		format = "jpeg"
	case "image/png":
		format = "png"
	case "image/webp":
		format = "webp"
	default:
		return nil, fmt.Errorf("unsupported image MIME type")
	}
	inspected, err := imageprepare.Inspect(ctx, imageprepare.WorkspaceCaller(media.WorkspaceID), content, imageprepare.InspectOptions{
		DeclaredMIME:   media.MimeType,
		AllowedFormats: []string{format},
		MaxPixels:      64_000_000,
		AutoOrient:     false,
	})
	if err != nil {
		switch {
		case imageprepare.IsTemporary(err):
			return nil, fmt.Errorf("image processing is temporarily unavailable: %w", err)
		case errors.Is(err, imageprepare.ErrBadHeader), errors.Is(err, imageprepare.ErrFormat), errors.Is(err, imageprepare.ErrTIFF):
			return nil, fmt.Errorf("invalid image header or MIME/content mismatch")
		case errors.Is(err, imageprepare.ErrDimensions):
			return nil, fmt.Errorf("dimensions exceed the supported pixel limit")
		default:
			return nil, fmt.Errorf("stored image is corrupt or truncated")
		}
	}
	return inspected, nil
}

// galleryStorageError keeps storage details out of the visible message while
// preserving the cause, so a transient network failure stays retryable.
type galleryStorageError struct {
	message string
	cause   error
}

func (e *galleryStorageError) Error() string { return e.message }
func (e *galleryStorageError) Unwrap() error { return e.cause }
