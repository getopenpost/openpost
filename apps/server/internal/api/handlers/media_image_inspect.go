package handlers

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	"path/filepath"
	"strings"

	"github.com/disintegration/imaging"
	"github.com/gen2brain/avif"
	"github.com/openpost/backend/internal/imageorient"
	"github.com/openpost/backend/internal/imagethumbnail"
	"github.com/openpost/backend/internal/mediacodec/ico"
	"github.com/openpost/backend/internal/services/mediastore"
)

// decodeMediaImageConfig reads image dimensions with the decoder admission
// uses for the declared type. ICO keeps its dedicated seekable driver.
func decodeMediaImageConfig(mimeType string, content []byte) (image.Config, error) {
	switch mimeType {
	case "image/x-icon", "image/vnd.microsoft.icon":
		return ico.DecodeConfig(content)
	case "image/avif":
		return avif.DecodeConfig(bytes.NewReader(content))
	default:
		config, _, err := image.DecodeConfig(bytes.NewReader(content))
		return config, err
	}
}

func validateMediaImageContent(mimeType string, content []byte) error {
	if !strings.HasPrefix(mimeType, "image/") {
		return nil
	}
	config, err := decodeMediaImageConfig(mimeType, content)
	if err != nil {
		return errors.New("image file could not be decoded")
	}
	if config.Width <= 0 || config.Height <= 0 || int64(config.Width) > mediaUploadMaxImagePixels/int64(config.Height) {
		return fmt.Errorf("image cannot exceed %d pixels", mediaUploadMaxImagePixels)
	}
	// Keep the seekable reader for ICO; its directory offsets must not cause
	// allocation from untrusted entry-size fields before pixel validation.
	switch mimeType {
	case "image/x-icon", "image/vnd.microsoft.icon":
		_, err = ico.Decode(content)
	case "image/avif":
		_, err = avif.Decode(bytes.NewReader(content))
	default:
		_, err = imaging.Decode(bytes.NewReader(content))
	}
	if err != nil {
		return errors.New("image file could not be decoded")
	}
	return nil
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
	return bytes.HasPrefix(content, []byte("II*\x00")) || bytes.HasPrefix(content, []byte("MM\x00*"))
}

func (h *MediaHandler) processImage(ctx context.Context, content []byte, mediaID, mimeType string) (int, int, Thumbnails, error) {
	reader := bytes.NewReader(content)

	var img image.Image
	var err error

	switch strings.ToLower(mimeType) {
	case "image/x-icon", "image/vnd.microsoft.icon":
		img, err = ico.Decode(content)
	case "image/avif":
		img, err = avif.Decode(reader)
	case "image/jpeg", "image/jpg", "image/png", "image/gif", "image/webp", "image/bmp":
		// Apply EXIF orientation so dimensions and thumbnails match what
		// viewers and provider CDNs display (camera photos store rotated pixels).
		img, err = imaging.Decode(reader, imaging.AutoOrientation(true))
	default:
		return 0, 0, Thumbnails{}, errors.New("unsupported image format")
	}

	if err != nil {
		return 0, 0, Thumbnails{}, err
	}

	bounds := img.Bounds()
	width := bounds.Dx()
	height := bounds.Dy()

	thumbnails := Thumbnails{}
	thumbFormat := imaging.JPEG
	thumbExtension := ".jpg"
	thumbContentType := "image/jpeg"
	if imageHasTransparency(img) {
		thumbFormat = imaging.PNG
		thumbExtension = ".png"
		thumbContentType = "image/png"
	}

	smThumb := imagethumbnail.Square(img, ThumbnailSizeSM)
	smFilename := "sm_" + mediaID + thumbExtension
	if err := h.saveThumbnail(ctx, smFilename, smThumb, thumbFormat, thumbContentType); err == nil {
		thumbnails.SM = smFilename
	}

	mdThumb := imagethumbnail.Square(img, ThumbnailSizeMD)
	mdFilename := "md_" + mediaID + thumbExtension
	if err := h.saveThumbnail(ctx, mdFilename, mdThumb, thumbFormat, thumbContentType); err == nil {
		thumbnails.MD = mdFilename
	}

	return width, height, thumbnails, nil
}

// imageHasTransparency decides whether a thumbnail needs PNG encoding. JPEG
// would flatten transparent uploads onto black, so transparency has to survive
// into every derived size.
func imageHasTransparency(img image.Image) bool {
	opaque, ok := img.(interface{ Opaque() bool })
	return ok && !opaque.Opaque()
}

func thumbnailContentType(filename string) string {
	if strings.EqualFold(filepath.Ext(filename), ".png") {
		return "image/png"
	}
	return "image/jpeg"
}

func (h *MediaHandler) saveThumbnail(ctx context.Context, filename string, img image.Image, format imaging.Format, contentType string) error {
	var buf bytes.Buffer
	if err := imaging.Encode(&buf, img, format); err != nil {
		return err
	}
	if _, err := mediastore.SaveWithContentType(ctx, h.storage, filename, &buf, contentType); err != nil {
		_ = mediastore.DeleteForCleanup(ctx, h.storage, filename)
		return err
	}
	return nil
}

func (h *MediaHandler) getImageDimensions(content []byte) (int, int) {
	width, height, err := imageorient.DisplaySize(content)
	if err != nil {
		return 0, 0
	}
	return width, height
}
