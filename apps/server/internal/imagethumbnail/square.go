package imagethumbnail

import (
	"image"

	"github.com/disintegration/imaging"
)

// Square creates a centered square preview without changing the source image.
func Square(source image.Image, size int) *image.NRGBA {
	if size <= 0 {
		return &image.NRGBA{}
	}
	bounds := source.Bounds()
	side := min(bounds.Dx(), bounds.Dy())
	if side <= 0 {
		return &image.NRGBA{}
	}
	// Crop before enlarging, including sources with a one-pixel short side.
	// Resizing a full strip first can allocate hundreds of megabytes.
	// The standard decoders can share the original pixels until resizing.
	// Resize always produces an independent result, even at the same size.
	if sub, ok := source.(interface {
		SubImage(image.Rectangle) image.Image
	}); ok {
		offset := bounds.Min.Add(image.Pt((bounds.Dx()-side)/2, (bounds.Dy()-side)/2))
		source = sub.SubImage(image.Rect(0, 0, side, side).Add(offset))
	} else {
		source = imaging.CropCenter(source, side, side)
	}
	// An opaque RGBA shares the exact byte layout of NRGBA (every alpha byte
	// is 255). Passing an NRGBA view avoids a full-frame copy inside Resize,
	// halving peak worker memory for large opaque PNGs.
	if rgba, ok := source.(*image.RGBA); ok && rgba.Opaque() {
		source = &image.NRGBA{Pix: rgba.Pix, Stride: rgba.Stride, Rect: rgba.Rect}
	}
	return imaging.Resize(source, size, size, imaging.Lanczos)
}
