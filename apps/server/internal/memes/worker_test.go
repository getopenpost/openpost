package memes

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/png"
	"os"
	"testing"

	"github.com/disintegration/imaging"
	"github.com/openpost/backend/internal/imageprepare"
	"github.com/stretchr/testify/require"
)

func TestMain(m *testing.M) {
	if handled, err := imageprepare.RunWorker(os.Args[1:], os.Stdin, os.Stdout); handled {
		if err != nil {
			os.Exit(1)
		}
		return
	}
	os.Exit(m.Run())
}

func TestBuiltinOverlayPixelParityAndTemporaryErrors(t *testing.T) {
	provider, err := NewBuiltinProvider()
	require.NoError(t, err)

	// Find a template that accepts at least one overlay image.
	var templateID string
	var textCount int
	for id, tmpl := range provider.byID {
		if len(tmpl.Overlay) > 0 {
			templateID = id
			textCount = len(tmpl.Text)
			break
		}
	}
	require.NotEmpty(t, templateID)

	src := image.NewNRGBA(image.Rect(0, 0, 240, 180))
	for y := range 180 {
		for x := range 240 {
			src.SetNRGBA(x, y, color.NRGBA{R: uint8(x), G: uint8(y), B: 90, A: 200})
		}
	}
	var overlayBuf bytes.Buffer
	require.NoError(t, png.Encode(&overlayBuf, src))

	// Decode via DecodeBounded (production path) and directly via imaging.Decode.
	workerOverlays, err := decodeBuiltinOverlays(t.Context(), imageprepare.UserCaller("meme-parity"), []OverlayImage{{Data: overlayBuf.Bytes(), MIMEType: "image/png"}})
	require.NoError(t, err)
	directOverlay, err := imaging.Decode(bytes.NewReader(overlayBuf.Bytes()), imaging.AutoOrientation(true))
	require.NoError(t, err)

	template := provider.byID[templateID]
	assetPath := "catalog/templates/" + template.ID + "/" + selectBuiltinAsset(template, nil, false)
	lines := make([]string, textCount)

	canvasWant, err := provider.staticBaseCanvas(assetPath, builtinRenderHeight)
	require.NoError(t, err)
	frameWant, err := provider.renderBuiltinCanvas(t.Context(), template, canvasWant, lines, []image.Image{directOverlay}, 1)
	require.NoError(t, err)

	canvasGot, err := provider.staticBaseCanvas(assetPath, builtinRenderHeight)
	require.NoError(t, err)
	frameGot, err := provider.renderBuiltinCanvas(t.Context(), template, canvasGot, lines, workerOverlays, 1)
	require.NoError(t, err)

	require.Equal(t, imaging.Clone(frameWant).Pix, imaging.Clone(frameGot).Pix, "meme overlay pixels must match direct decoding")

	// Temporary cancellation must map to ErrUnavailable, not ErrInvalidRequest.
	canceled, cancel := context.WithCancel(t.Context())
	cancel()
	_, err = decodeBuiltinOverlays(canceled, imageprepare.UserCaller("meme-cancel"), []OverlayImage{{Data: overlayBuf.Bytes(), MIMEType: "image/png"}})
	require.ErrorIs(t, err, ErrUnavailable)
	require.NotErrorIs(t, err, ErrInvalidRequest)
}
