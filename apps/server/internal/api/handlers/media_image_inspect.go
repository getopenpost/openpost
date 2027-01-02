package handlers

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"strings"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/imageprepare"
	"github.com/openpost/backend/internal/inflight"
)

// imageCaller binds a fair-use identity from the authenticated user (never a
// token ID, so multiple API tokens of one user share one quota) or workspace.
func imageCaller(ctx context.Context, workspaceID string) imageprepare.Caller {
	return imageprepare.CallerFor(middleware.GetUserID(ctx), workspaceID)
}

// inspectMediaImage validates an uploaded image and optionally generates its
// thumbnails in one decode inside a bounded worker process.
func (h *MediaHandler) inspectMediaImage(
	ctx context.Context,
	workspaceID string,
	mimeType string,
	content []byte,
	withThumbnails bool,
) (*imageprepare.Inspected, error) {
	if !strings.HasPrefix(mimeType, "image/") {
		return nil, nil
	}
	inspected, err := imageprepare.Inspect(ctx, imageCaller(ctx, workspaceID), content, imageprepare.InspectOptions{
		DeclaredMIME: mimeType,
		MaxPixels:    mediaUploadMaxImagePixels,
		AutoOrient:   true,
		Thumbnails:   withThumbnails,
	})
	if err != nil {
		return nil, mapMediaImageInspectError(err)
	}
	return inspected, nil
}

func (h *MediaHandler) validateMediaImageContent(ctx context.Context, workspaceID, mimeType string, content []byte) error {
	_, err := h.inspectMediaImage(ctx, workspaceID, mimeType, content, false)
	return err
}

func (h *MediaHandler) inspectMediaImageDimensions(ctx context.Context, workspaceID, mimeType string, content []byte) (int, int, error) {
	if mimeType != "image/x-icon" && mimeType != "image/vnd.microsoft.icon" {
		if width, height, err := imageprepare.DisplaySize(content); err == nil && width > 0 && height > 0 {
			return width, height, nil
		}
	}
	inspected, err := h.inspectMediaImage(ctx, workspaceID, mimeType, content, false)
	if err != nil {
		if isTemporaryMediaImageError(err) {
			return 0, 0, err
		}
		return 0, 0, errors.New("image file could not be decoded")
	}
	if inspected == nil {
		return 0, 0, errors.New("image file could not be decoded")
	}
	return inspected.Width, inspected.Height, nil
}

func mediaImageTemporaryHTTPError(err error) error {
	if errors.Is(err, inflight.ErrBusy) {
		return huma.Error429TooManyRequests("image processing is busy; try again shortly")
	}
	return huma.Error503ServiceUnavailable("image processing is temporarily unavailable; try again shortly")
}

func isTemporaryMediaImageError(err error) bool {
	if imageprepare.IsTemporary(err) {
		return true
	}
	var statusErr huma.StatusError
	if errors.As(err, &statusErr) {
		status := statusErr.GetStatus()
		return status == http.StatusTooManyRequests || status == http.StatusServiceUnavailable
	}
	return false
}

func mapMediaImageInspectError(err error) error {
	switch {
	case imageprepare.IsTemporary(err):
		return mediaImageTemporaryHTTPError(err)
	case errors.Is(err, imageprepare.ErrTIFF):
		return errors.New("TIFF images are not supported; convert the image to JPEG or PNG")
	case errors.Is(err, imageprepare.ErrNeedsMoreMemory):
		return errors.New("this picture is too large for this server to open; make it smaller or save it as a JPEG")
	case errors.Is(err, imageprepare.ErrDimensions):
		return fmt.Errorf("image cannot exceed %d pixels", mediaUploadMaxImagePixels)
	default:
		return errors.New("image file could not be decoded")
	}
}

// decodedAsImage reports whether an upload declared as this type is decoded as
// an image. The sniffer cannot name TIFF, so the declaration decides.
func decodedAsImage(declaredMimeType string) bool {
	return strings.HasPrefix(strings.ToLower(strings.TrimSpace(declaredMimeType)), "image/")
}

// hasTIFFSignature matches TIFF content, which the image decoders would accept
// under any declared image type. The TIFF path runs through an unmaintained
// library with a known crash on crafted files (GHSA-q7pp-wcgr-pffx), and no
// destination accepts TIFF.
func hasTIFFSignature(content []byte) bool {
	return imageprepare.HasTIFFSignature(content)
}

func thumbnailContentType(filename string) string {
	if strings.EqualFold(filepath.Ext(filename), ".png") {
		return "image/png"
	}
	return "image/jpeg"
}
