package imageprepare

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/gif"
	"image/jpeg"
	"image/png"
	"slices"
	"strings"

	"github.com/disintegration/imaging"
	"github.com/gen2brain/avif"
	"github.com/openpost/backend/internal/imageorient"
	"github.com/openpost/backend/internal/imagethumbnail"
	"github.com/openpost/backend/internal/mediacodec/ico"
	"golang.org/x/image/bmp"
	"golang.org/x/image/webp"
)

const (
	// MaxInputBytes is the largest compressed image accepted by the worker.
	MaxInputBytes = 50 * 1024 * 1024
	// MaxPixels is the largest decoded pixel count admitted for uploads.
	MaxPixels int64 = 64_000_000

	maxWorkerInput    = MaxInputBytes
	maxWorkerOutput   = MaxInputBytes
	maxFitOutput      = 32 * 1024 * 1024
	maxThumbnailBytes = 1024 * 1024
)

var (
	ErrTIFF           = errors.New("TIFF images are not supported; convert the image to JPEG or PNG")
	ErrBadHeader      = errors.New("image header could not be read")
	ErrFormat         = errors.New("image format is not allowed")
	ErrDimensions     = errors.New("image dimensions are out of bounds")
	ErrDecode         = errors.New("image file could not be decoded")
	ErrOutputTooLarge = errors.New("encoded image exceeds maximum size")
	ErrInvalidMask    = errors.New("image mask is invalid")
)

const (
	errCodeTIFF           = "tiff"
	errCodeBadHeader      = "bad_header"
	errCodeFormat         = "format"
	errCodeDimensions     = "dimensions"
	errCodeDecode         = "decode"
	errCodeAnimated       = "animated"
	errCodeCannotFit      = "cannot_fit"
	errCodeOutputTooLarge = "output_too_large"
	errCodeInvalidMask    = "invalid_mask"
)

var workerErrorByCode = map[string]error{
	errCodeTIFF:           ErrTIFF,
	errCodeBadHeader:      ErrBadHeader,
	errCodeFormat:         ErrFormat,
	errCodeDimensions:     ErrDimensions,
	errCodeDecode:         ErrDecode,
	errCodeAnimated:       ErrAnimated,
	errCodeCannotFit:      ErrCannotFit,
	errCodeOutputTooLarge: ErrOutputTooLarge,
	errCodeInvalidMask:    ErrInvalidMask,
}

func errorFromCode(code string, fallback error) error {
	if err, ok := workerErrorByCode[code]; ok {
		return err
	}
	return fallback
}

// InspectOptions configures bounded single-decode validation and thumbnail
// generation in the worker process.
type InspectOptions struct {
	DeclaredMIME   string   `json:"declared_mime,omitempty"`
	AllowedFormats []string `json:"allowed_formats,omitempty"`
	MaxWidth       int      `json:"max_width,omitempty"`
	MaxHeight      int      `json:"max_height,omitempty"`
	MaxPixels      int64    `json:"max_pixels,omitempty"`
	AutoOrient     bool     `json:"auto_orient,omitempty"`
	Thumbnails     bool     `json:"thumbnails,omitempty"`
}

// Inspected carries validated dimensions and optional thumbnails from one
// worker decode.
type Inspected struct {
	RawWidth   int
	RawHeight  int
	Width      int
	Height     int
	Thumbnails []Thumbnail
}

// Inspect validates content in a bounded worker process and returns its
// dimensions and optional thumbnails from a single decode.
func Inspect(ctx context.Context, caller Caller, input []byte, opts InspectOptions) (*Inspected, error) {
	return defaultRunner.inspect(ctx, caller, input, opts)
}

func (r *workerRunner) inspect(ctx context.Context, caller Caller, input []byte, opts InspectOptions) (*Inspected, error) {
	resp, _, thumbs, err := r.call(ctx, caller, workerRequest{
		Op: opInspect, InputLen: len(input), Inspect: &opts,
	}, input, nil, ErrDecode)
	if err != nil {
		return nil, err
	}
	if resp.Width <= 0 || resp.Height <= 0 || resp.RawWidth <= 0 || resp.RawHeight <= 0 || (opts.Thumbnails && len(thumbs) != 2) {
		return nil, ErrUnavailable
	}
	return &Inspected{RawWidth: resp.RawWidth, RawHeight: resp.RawHeight, Width: resp.Width, Height: resp.Height, Thumbnails: thumbs}, nil
}

func handleInspect(input []byte, opts InspectOptions) (workerResponse, []Thumbnail) {
	config, format, errCode := readWorkerImageConfig(input, opts.DeclaredMIME)
	if errCode != "" {
		return workerResponse{ErrorCode: errCode}, nil
	}
	if len(opts.AllowedFormats) > 0 && !slices.Contains(opts.AllowedFormats, format) {
		return workerResponse{ErrorCode: errCodeFormat}, nil
	}
	if !dimensionsWithin(config.Width, config.Height, opts.MaxWidth, opts.MaxHeight, opts.MaxPixels) {
		return workerResponse{ErrorCode: errCodeDimensions}, nil
	}

	decoded, err := decodeWorkerImage(input, format, opts.AutoOrient, imageorient.Orientation(input))
	if err != nil {
		return workerResponse{ErrorCode: errCodeDecode}, nil
	}
	width, height := decoded.Bounds().Dx(), decoded.Bounds().Dy()
	if !opts.AutoOrient {
		if width != config.Width || height != config.Height {
			return workerResponse{ErrorCode: errCodeDecode}, nil
		}
		width, height = imageorient.Apply(input, config.Width, config.Height)
	}
	if width <= 0 || height <= 0 {
		return workerResponse{ErrorCode: errCodeDecode}, nil
	}

	var thumbs []Thumbnail
	if opts.Thumbnails {
		if thumbs, err = encodeThumbnails(decoded, imageHasTransparency(decoded)); err != nil {
			return workerResponse{ErrorCode: errCodeDecode}, nil
		}
	}
	return workerResponse{RawWidth: config.Width, RawHeight: config.Height, Width: width, Height: height}, thumbs
}

func dimensionsWithin(w, h, maxW, maxH int, maxPixels int64) bool {
	if maxPixels <= 0 || maxPixels > MaxPixels {
		maxPixels = MaxPixels
	}
	return w > 0 && h > 0 && (maxW <= 0 || w <= maxW) && (maxH <= 0 || h <= maxH) && int64(w) <= maxPixels/int64(h)
}

func readWorkerImageConfig(input []byte, declaredMIME string) (image.Config, string, string) {
	declared := strings.ToLower(strings.TrimSpace(strings.Split(declaredMIME, ";")[0]))
	switch {
	case HasTIFFSignature(input):
		return image.Config{}, "", errCodeTIFF
	case declared == "image/x-icon" || declared == "image/vnd.microsoft.icon" || (declared == "" && isICOSignature(input)):
		cfg, err := ico.DecodeConfig(input)
		if err != nil {
			return image.Config{}, "", errCodeBadHeader
		}
		return cfg, "ico", ""
	case isAVIFSignature(input) || declared == "image/avif":
		cfg, err := avif.DecodeConfig(bytes.NewReader(input))
		if err != nil {
			return image.Config{}, "", errCodeBadHeader
		}
		return cfg, "avif", ""
	default:
		cfg, format, err := DecodeHeader(input)
		if err != nil {
			if errors.Is(err, ErrTIFF) {
				return image.Config{}, "", errCodeTIFF
			}
			return image.Config{}, "", errCodeBadHeader
		}
		return cfg, format, ""
	}
}

func decodeWorkerImage(input []byte, format string, autoOrient bool, orientation int) (image.Image, error) {
	var img image.Image
	var err error
	switch format {
	case "ico":
		img, err = ico.Decode(input)
	case "avif":
		img, err = avif.Decode(bytes.NewReader(input))
	case "png":
		img, err = png.Decode(bytes.NewReader(input))
	case "jpeg":
		img, err = jpeg.Decode(bytes.NewReader(input))
	case "gif":
		img, err = gif.Decode(bytes.NewReader(input))
	case "webp":
		img, err = webp.Decode(bytes.NewReader(input))
	case "bmp":
		img, err = bmp.Decode(bytes.NewReader(input))
	default:
		return nil, ErrFormat
	}
	if err != nil || img == nil {
		return nil, ErrDecode
	}
	if autoOrient && format == "jpeg" {
		img = applyEXIFOrientation(img, orientation)
	}
	return img, nil
}

// applyEXIFOrientation transforms a decoded JPEG according to its EXIF
// Orientation tag (1-8), matching imaging.AutoOrientation(true).
func applyEXIFOrientation(img image.Image, orientation int) image.Image {
	switch orientation {
	case 2:
		return imaging.FlipH(img)
	case 3:
		return imaging.Rotate180(img)
	case 4:
		return imaging.FlipV(img)
	case 5:
		return imaging.Transpose(img)
	case 6:
		return imaging.Rotate270(img)
	case 7:
		return imaging.Transverse(img)
	case 8:
		return imaging.Rotate90(img)
	default:
		return img
	}
}

func imageHasTransparency(img image.Image) bool {
	opaque, ok := img.(interface{ Opaque() bool })
	return ok && !opaque.Opaque()
}

func encodeThumbnails(decoded image.Image, transparent bool) ([]Thumbnail, error) {
	thumbnailFormat, thumbnailMIME := imaging.JPEG, "image/jpeg"
	if transparent {
		thumbnailFormat, thumbnailMIME = imaging.PNG, "image/png"
	}
	md := imagethumbnail.Square(decoded, ThumbnailSizeMD)
	// Derive the 150px preview from the 400px square when the source is at
	// least 400px on its short side, avoiding a second full-frame pass.
	smSource := decoded
	if bounds := decoded.Bounds(); min(bounds.Dx(), bounds.Dy()) >= ThumbnailSizeMD {
		smSource = md
	}
	sm := imagethumbnail.Square(smSource, ThumbnailSizeSM)

	thumbnails := make([]Thumbnail, 0, 2)
	for _, variant := range []struct {
		name string
		img  *image.NRGBA
	}{{"sm", sm}, {"md", md}} {
		var encoded bytes.Buffer
		if err := imaging.Encode(&encoded, variant.img, thumbnailFormat); err != nil {
			return nil, err
		}
		thumbnails = append(thumbnails, Thumbnail{Size: variant.name, MIME: thumbnailMIME, Data: encoded.Bytes()})
	}
	return thumbnails, nil
}
