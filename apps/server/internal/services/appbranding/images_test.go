package appbranding

import (
	"bytes"
	"context"
	"image"
	"image/jpeg"
	"image/png"
	"os"
	"testing"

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

func TestNormalizeImageValidatesAndReencodesInWorker(t *testing.T) {
	caller := imageprepare.UserCaller("user-1")
	var sqJPEG bytes.Buffer
	require.NoError(t, jpeg.Encode(&sqJPEG, image.NewRGBA(image.Rect(0, 0, 64, 64)), nil))
	out, err := normalizeImage(t.Context(), caller, sqJPEG.Bytes())
	require.NoError(t, err)
	cfg, format, err := image.DecodeConfig(bytes.NewReader(out))
	require.NoError(t, err)
	require.Equal(t, "png", format)
	require.Equal(t, 64, cfg.Width)
	require.Equal(t, 64, cfg.Height)

	var rectPNG bytes.Buffer
	require.NoError(t, png.Encode(&rectPNG, image.NewRGBA(image.Rect(0, 0, 64, 32))))
	_, err = normalizeImage(t.Context(), caller, rectPNG.Bytes())
	require.ErrorIs(t, err, ErrInvalid)
	require.ErrorContains(t, err, "square logo")

	_, err = normalizeImage(t.Context(), caller, []byte("not-an-image"))
	require.ErrorIs(t, err, ErrInvalid)

	// Temporary failure must not be wrapped as ErrInvalid (400).
	canceled, cancel := context.WithCancel(t.Context())
	cancel()
	_, err = normalizeImage(canceled, caller, sqJPEG.Bytes())
	require.ErrorIs(t, err, context.Canceled)
	require.NotErrorIs(t, err, ErrInvalid)
}
