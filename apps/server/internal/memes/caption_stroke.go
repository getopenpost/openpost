package memes

import (
	"image"
	"image/color"
	"image/draw"
)

// captionScratch reuses glyph and coverage buffers across lines of a caption
// to avoid allocating fresh RGBA and Alpha images for every line.
type captionScratch struct {
	glyphPix []uint8
	covPix   []uint8
}

// captionLine is one caption line rasterized once, in its fill color with
// full alpha, into a buffer positioned at Min on the caption layer.
type captionLine struct {
	glyphs   *image.RGBA
	coverage *image.Alpha
	at       image.Point
}

func (s *captionScratch) line(bounds image.Rectangle) captionLine {
	w, h := bounds.Dx(), bounds.Dy()
	rgbaSize := w * h * 4
	if cap(s.glyphPix) < rgbaSize {
		s.glyphPix = make([]uint8, rgbaSize)
	}
	glyphPix := s.glyphPix[:rgbaSize]
	clear(glyphPix)

	alphaSize := w * h
	if cap(s.covPix) < alphaSize {
		s.covPix = make([]uint8, alphaSize)
	}
	covPix := s.covPix[:alphaSize]

	rect := image.Rect(0, 0, w, h)
	return captionLine{
		glyphs:   &image.RGBA{Pix: glyphPix, Stride: w * 4, Rect: rect},
		coverage: &image.Alpha{Pix: covPix, Stride: w, Rect: rect},
		at:       bounds.Min,
	}
}

// composite paints the stroke through the line's coverage at every integer
// offset within radius, then the line itself. Integer offsets keep sub-pixel
// glyph positions, so this matches drawing the text once per offset while
// rasterizing the glyphs only once.
func (line captionLine) composite(layer *image.RGBA, radius int, stroke, fill color.Color) {
	bounds := line.glyphs.Bounds().Add(line.at)
	if _, _, _, a := stroke.RGBA(); a > 0 && radius > 0 {
		coverage := line.coverage
		if coverage == nil {
			coverage = image.NewAlpha(line.glyphs.Bounds())
		}
		pix := line.glyphs.Pix
		cov := coverage.Pix
		for i, j := 3, 0; i < len(pix); i, j = i+4, j+1 {
			cov[j] = pix[i]
		}
		source := image.NewUniform(stroke)
		for dy := -radius; dy <= radius; dy++ {
			for dx := -radius; dx <= radius; dx++ {
				if dx*dx+dy*dy > radius*radius {
					continue
				}
				draw.DrawMask(layer, bounds.Add(image.Pt(dx, dy)), source, image.Point{}, coverage, image.Point{}, draw.Over)
			}
		}
	}
	// The buffer holds opaque fill; a translucent fill scales it uniformly.
	if _, _, _, a := fill.RGBA(); a == 0xffff {
		draw.Draw(layer, bounds, line.glyphs, image.Point{}, draw.Over)
	} else {
		draw.DrawMask(layer, bounds, line.glyphs, image.Point{}, image.NewUniform(color.Alpha16{A: uint16(a)}), image.Point{}, draw.Over)
	}
}

func opaque(c color.Color) color.NRGBA {
	n := color.NRGBAModel.Convert(c).(color.NRGBA)
	n.A = 255
	return n
}
