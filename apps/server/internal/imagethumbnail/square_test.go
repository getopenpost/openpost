package imagethumbnail

import (
	"image"
	"image/color"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestSquareCentersOffsetImageAndKeepsSourceIndependent(t *testing.T) {
	source := image.NewNRGBA(image.Rect(3, 5, 8, 7))
	for y := 5; y < 7; y++ {
		for x := 3; x < 8; x++ {
			source.SetNRGBA(x, y, color.NRGBA{R: uint8(x), G: uint8(y), A: 127})
		}
	}
	preview := Square(source, 2)
	require.Equal(t, image.Rect(0, 0, 2, 2), preview.Bounds())
	require.Equal(t, color.NRGBA{R: 4, G: 5, A: 127}, preview.NRGBAAt(0, 0))
	require.Equal(t, color.NRGBA{R: 5, G: 6, A: 127}, preview.NRGBAAt(1, 1))
	preview.SetNRGBA(0, 0, color.NRGBA{})
	require.Equal(t, uint8(4), source.NRGBAAt(4, 5).R)
}

func BenchmarkSquare(b *testing.B) {
	source := image.NewNRGBA(image.Rect(0, 0, 3072, 2048))
	b.ReportAllocs()
	for b.Loop() {
		Square(source, 150)
	}
}
