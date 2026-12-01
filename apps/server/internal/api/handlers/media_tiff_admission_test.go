package handlers

import (
	"bytes"
	"image"
	"testing"

	"github.com/stretchr/testify/require"
	"golang.org/x/image/tiff"
)

// TIFF decoding goes through an unmaintained library with a known crash on
// crafted files (GHSA-q7pp-wcgr-pffx), and no destination accepts TIFF, so
// uploads that would be decoded as images refuse TIFF content by signature.
func TestMediaAdmissionRefusesTIFFImages(t *testing.T) {
	var encoded bytes.Buffer
	require.NoError(t, tiff.Encode(&encoded, image.NewGray(image.Rect(0, 0, 4, 4)), nil))
	content := encoded.Bytes()

	for _, declared := range []string{"image/tiff", "image/png", "image/jpeg"} {
		err := validateMediaAssetContent("library", "photo.tif", declared, content)
		require.ErrorContains(t, err, "TIFF", declared)
	}
	// Raw camera files share the TIFF signature but are stored, never decoded.
	require.NoError(t, validateMediaAssetContent("library", "photo.dng", "application/octet-stream", content))
}
