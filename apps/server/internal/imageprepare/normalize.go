package imageprepare

import (
	"bytes"
	"context"
	"image"
	"image/png"
	"slices"

	"github.com/disintegration/imaging"
	"github.com/openpost/backend/internal/imageorient"
	"github.com/openpost/backend/internal/imagethumbnail"
)

const maxBoundedDecodePixels int64 = 2160 * 2160

// PNGOptions constrains worker-side decoding and optional PNG re-encoding.
type PNGOptions struct {
	AllowedFormats   []string `json:"allowed_formats,omitempty"`
	AllowICO         bool     `json:"allow_ico,omitempty"`
	AutoOrient       bool     `json:"auto_orient,omitempty"`
	MinWidth         int      `json:"min_width,omitempty"`
	MinHeight        int      `json:"min_height,omitempty"`
	MaxWidth         int      `json:"max_width,omitempty"`
	MaxHeight        int      `json:"max_height,omitempty"`
	MaxPixels        int64    `json:"max_pixels,omitempty"`
	SquareOnly       bool     `json:"square_only,omitempty"`
	MaxAspectNum     int      `json:"max_aspect_num,omitempty"`
	MaxAspectDen     int      `json:"max_aspect_den,omitempty"`
	FitWidth         int      `json:"fit_width,omitempty"`
	FitHeight        int      `json:"fit_height,omitempty"`
	SquareSize       int      `json:"square_size,omitempty"`
	MaxOutputBytes   int      `json:"max_output_bytes,omitempty"`
	RequireAlphaMask bool     `json:"require_alpha_mask,omitempty"`
	SkipEncode       bool     `json:"skip_encode,omitempty"`
}

// NormalizedPNG is a worker-validated image re-encoded as PNG (or dimensions
// only when SkipEncode is set).
type NormalizedPNG struct {
	PNG    []byte
	Width  int
	Height int
}

// ToPNG decodes input in a bounded worker, enforces opts, optionally fits or
// square-crops it, and returns the re-encoded PNG bytes and dimensions.
func ToPNG(ctx context.Context, caller Caller, input []byte, opts PNGOptions) (NormalizedPNG, error) {
	return defaultRunner.toPNG(ctx, caller, input, opts)
}

func (r *workerRunner) toPNG(ctx context.Context, caller Caller, input []byte, opts PNGOptions) (NormalizedPNG, error) {
	resp, payload, _, err := r.call(ctx, caller, workerRequest{Op: opPNG, InputLen: len(input), PNG: &opts}, input, nil, ErrDecode)
	if err != nil {
		return NormalizedPNG{}, err
	}
	if resp.Width <= 0 || resp.Height <= 0 || (!opts.SkipEncode && len(payload) == 0) {
		return NormalizedPNG{}, ErrUnavailable
	}
	return NormalizedPNG{PNG: payload, Width: resp.Width, Height: resp.Height}, nil
}

// DecodeBounded decodes untrusted bytes inside a worker, re-encodes a
// size-bounded PNG (at most 2160x2160 pixels), and decodes only that trusted
// bounded PNG for callers that need an image.Image in-process.
func DecodeBounded(ctx context.Context, caller Caller, input []byte, opts PNGOptions) (image.Image, []byte, error) {
	return defaultRunner.decodeBounded(ctx, caller, input, opts)
}

func (r *workerRunner) decodeBounded(ctx context.Context, caller Caller, input []byte, opts PNGOptions) (image.Image, []byte, error) {
	if opts.SkipEncode || !boundedPNGOptions(opts) {
		return nil, nil, ErrDimensions
	}
	normalized, err := r.toPNG(ctx, caller, input, opts)
	if err != nil {
		return nil, nil, err
	}
	cfg, format, err := DecodeHeader(normalized.PNG)
	if err != nil || format != "png" || !dimensionsWithin(cfg.Width, cfg.Height, 0, 0, maxBoundedDecodePixels) {
		return nil, nil, ErrUnavailable
	}
	img, err := png.Decode(bytes.NewReader(normalized.PNG))
	if err != nil {
		return nil, nil, ErrUnavailable
	}
	return img, normalized.PNG, nil
}

func boundedPNGOptions(opts PNGOptions) bool {
	if opts.SquareSize > 0 {
		return int64(opts.SquareSize)*int64(opts.SquareSize) <= maxBoundedDecodePixels
	}
	if opts.FitWidth > 0 && opts.FitHeight > 0 {
		return int64(opts.FitWidth)*int64(opts.FitHeight) <= maxBoundedDecodePixels
	}
	return opts.MaxPixels > 0 && opts.MaxPixels <= maxBoundedDecodePixels
}

// ValidateAlphaMask validates a PNG mask inside a worker and confirms that at
// least one pixel has alpha < 65535 (selected for edit/fill).
func ValidateAlphaMask(ctx context.Context, caller Caller, maskPNG []byte, maxPixels int64) (int, int, error) {
	result, err := ToPNG(ctx, caller, maskPNG, PNGOptions{
		AllowedFormats: []string{"png"}, MaxPixels: maxPixels, RequireAlphaMask: true, SkipEncode: true,
	})
	if err != nil {
		return 0, 0, err
	}
	return result.Width, result.Height, nil
}

// ApplyAlphaMask clips outputImage to the inverse alpha of maskPNG inside a
// worker process and returns the resulting PNG bytes.
func ApplyAlphaMask(ctx context.Context, caller Caller, outputImage, maskPNG []byte, maxPixels int64) ([]byte, error) {
	if len(maskPNG) == 0 {
		return nil, ErrDecode
	}
	_, payload, _, err := defaultRunner.call(ctx, caller, workerRequest{
		Op: opApplyMask, InputLen: len(outputImage), SecondLen: len(maskPNG), PNG: &PNGOptions{MaxPixels: maxPixels},
	}, outputImage, maskPNG, ErrDecode)
	if err != nil {
		return nil, err
	}
	if len(payload) == 0 {
		return nil, ErrUnavailable
	}
	return payload, nil
}

//nolint:gocyclo // One validation and normalization boundary inside the worker.
func handlePNG(input []byte, opts PNGOptions) (workerResponse, []byte) {
	config, format, errCode := readWorkerImageConfig(input, "")
	if errCode != "" {
		return workerResponse{ErrorCode: errCode}, nil
	}
	if (format == "ico" && !opts.AllowICO) || (len(opts.AllowedFormats) > 0 && !slices.Contains(opts.AllowedFormats, format)) {
		return workerResponse{ErrorCode: errCodeFormat}, nil
	}
	if !pngDimensionsAllowed(config.Width, config.Height, opts) {
		return workerResponse{ErrorCode: errCodeDimensions}, nil
	}

	decoded, err := decodeWorkerImage(input, format, opts.AutoOrient, imageorient.Orientation(input))
	if err != nil {
		return workerResponse{ErrorCode: errCodeDecode}, nil
	}
	if opts.RequireAlphaMask && !imageHasTransparentPixel(decoded) {
		return workerResponse{ErrorCode: errCodeInvalidMask}, nil
	}
	if opts.SkipEncode {
		return workerResponse{Width: decoded.Bounds().Dx(), Height: decoded.Bounds().Dy()}, nil
	}

	bounds := decoded.Bounds()
	switch {
	case opts.SquareSize > 0:
		decoded = imagethumbnail.Square(decoded, opts.SquareSize)
	case opts.FitWidth > 0 && opts.FitHeight > 0 && (bounds.Dx() > opts.FitWidth || bounds.Dy() > opts.FitHeight):
		decoded = imaging.Fit(decoded, opts.FitWidth, opts.FitHeight, imaging.Lanczos)
	}

	var encoded bytes.Buffer
	if err := png.Encode(&encoded, decoded); err != nil {
		return workerResponse{ErrorCode: errCodeDecode}, nil
	}
	if (opts.MaxOutputBytes > 0 && encoded.Len() > opts.MaxOutputBytes) || encoded.Len() > maxWorkerOutput {
		return workerResponse{ErrorCode: errCodeOutputTooLarge}, nil
	}
	return workerResponse{Width: decoded.Bounds().Dx(), Height: decoded.Bounds().Dy()}, encoded.Bytes()
}

func pngDimensionsAllowed(w, h int, opts PNGOptions) bool {
	if !dimensionsWithin(w, h, opts.MaxWidth, opts.MaxHeight, opts.MaxPixels) {
		return false
	}
	if (opts.MinWidth > 0 && w < opts.MinWidth) || (opts.MinHeight > 0 && h < opts.MinHeight) || (opts.SquareOnly && w != h) {
		return false
	}
	if opts.MaxAspectNum > 0 && opts.MaxAspectDen > 0 {
		return int64(max(w, h))*int64(opts.MaxAspectDen) <= int64(min(w, h))*int64(opts.MaxAspectNum)
	}
	return true
}

func imageHasTransparentPixel(img image.Image) bool {
	bounds := img.Bounds()
	for y := bounds.Min.Y; y < bounds.Max.Y; y++ {
		for x := bounds.Min.X; x < bounds.Max.X; x++ {
			if _, _, _, alpha := img.At(x, y).RGBA(); alpha < 65535 {
				return true
			}
		}
	}
	return false
}

func handleApplyMask(outputBytes, maskBytes []byte, maxPixels int64) (workerResponse, []byte) {
	if maxPixels <= 0 || maxPixels > MaxPixels {
		maxPixels = 16_000_000
	}
	outputImg, errCode := decodeBoundedRaster(outputBytes, []string{"png", "jpeg", "webp"}, maxPixels, errCodeDecode)
	if errCode != "" {
		return workerResponse{ErrorCode: errCode}, nil
	}
	maskImg, errCode := decodeBoundedRaster(maskBytes, []string{"png"}, maxPixels, errCodeInvalidMask)
	if errCode != "" || !imageHasTransparentPixel(maskImg) {
		return workerResponse{ErrorCode: errCodeInvalidMask}, nil
	}
	size, maskMin := maskImg.Bounds().Size(), maskImg.Bounds().Min
	result := imaging.Resize(outputImg, size.X, size.Y, imaging.Lanczos)
	for y := range size.Y {
		for x := range size.X {
			_, _, _, protected := maskImg.At(maskMin.X+x, maskMin.Y+y).RGBA()
			offset := result.PixOffset(x, y)
			result.Pix[offset+3] = uint8(uint32(result.Pix[offset+3]) * (65535 - protected) / 65535)
		}
	}
	var encoded bytes.Buffer
	if err := png.Encode(&encoded, result); err != nil {
		return workerResponse{ErrorCode: errCodeDecode}, nil
	}
	if encoded.Len() > maxWorkerOutput {
		return workerResponse{ErrorCode: errCodeOutputTooLarge}, nil
	}
	return workerResponse{Width: size.X, Height: size.Y}, encoded.Bytes()
}

func decodeBoundedRaster(data []byte, allowed []string, maxPixels int64, failCode string) (image.Image, string) {
	cfg, format, errCode := readWorkerImageConfig(data, "")
	if errCode != "" || !slices.Contains(allowed, format) || !dimensionsWithin(cfg.Width, cfg.Height, 0, 0, maxPixels) {
		return nil, failCode
	}
	decoded, err := decodeWorkerImage(data, format, false, 0)
	if err != nil {
		return nil, failCode
	}
	return decoded, ""
}
