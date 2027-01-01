package snapchat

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

func TestEncryptJPEGValidatesInWorker(t *testing.T) {
	caller := imageprepare.WorkspaceCaller("ws-snapchat")
	var valid bytes.Buffer
	require.NoError(t, jpeg.Encode(&valid, image.NewGray(image.Rect(0, 0, 90, 160)), nil))
	encrypted, err := EncryptJPEG(t.Context(), caller, bytes.NewReader(valid.Bytes()), int64(valid.Len()))
	require.NoError(t, err)
	require.Len(t, encrypted.Key, 32)
	require.Len(t, encrypted.IV, 16)

	var wrongAspect bytes.Buffer
	require.NoError(t, jpeg.Encode(&wrongAspect, image.NewGray(image.Rect(0, 0, 100, 100)), nil))
	_, err = EncryptJPEG(t.Context(), caller, bytes.NewReader(wrongAspect.Bytes()), int64(wrongAspect.Len()))
	require.ErrorContains(t, err, "9:16 JPEG")

	var wrongFormat bytes.Buffer
	require.NoError(t, png.Encode(&wrongFormat, image.NewGray(image.Rect(0, 0, 90, 160))))
	_, err = EncryptJPEG(t.Context(), caller, bytes.NewReader(wrongFormat.Bytes()), int64(wrongFormat.Len()))
	require.ErrorContains(t, err, "9:16 JPEG")

	// Temporary cancellation must not be mislabeled as an invalid JPEG.
	canceled, cancel := context.WithCancel(t.Context())
	cancel()
	_, err = EncryptJPEG(canceled, caller, bytes.NewReader(valid.Bytes()), int64(valid.Len()))
	require.ErrorIs(t, err, context.Canceled)
	require.NotContains(t, err.Error(), "invalid Snapchat JPEG")
}
