package imageprepare

import (
	"bytes"
	"context"
	"image"
	"image/png"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestOptimizeLeavesOtherFormatsAndRejectsInvalidData(t *testing.T) {
	caller := UserCaller("png-test")
	data := []byte("GIF89a original animated image")
	got, err := OptimizePNG(t.Context(), caller, data)
	require.NoError(t, err)
	require.Equal(t, data, got)
	_, err = OptimizePNG(t.Context(), caller, append(signature, 1, 2))
	require.Error(t, err)
	canceledCtx, cancel := context.WithCancel(t.Context())
	cancel()
	var source bytes.Buffer
	require.NoError(t, png.Encode(&source, image.NewNRGBA(image.Rect(0, 0, 4, 4))))
	_, err = OptimizePNG(canceledCtx, caller, source.Bytes())
	require.ErrorIs(t, err, context.Canceled)
}
