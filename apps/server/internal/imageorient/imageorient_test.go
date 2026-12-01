package imageorient_test

import (
	"testing"

	_ "image/jpeg"

	"github.com/openpost/backend/internal/imageorient"
	"github.com/openpost/backend/internal/imageorient/imageorienttest"
	"github.com/stretchr/testify/require"
)

func TestDisplaySizeAppliesQuarterTurnOrientations(t *testing.T) {
	for orientation, want := range map[int][2]int{0: {60, 40}, 1: {60, 40}, 3: {60, 40}, 5: {40, 60}, 6: {40, 60}, 8: {40, 60}} {
		content := imageorienttest.JPEG(t, 60, 40, orientation)
		width, height, err := imageorient.DisplaySize(content)
		require.NoError(t, err)
		require.Equal(t, want, [2]int{width, height}, "orientation %d", orientation)
	}
}

func TestOrientationIgnoresTruncatedOrForeignContent(t *testing.T) {
	content := imageorienttest.JPEG(t, 8, 8, 6)
	for cut := range 40 {
		require.NotPanics(t, func() { imageorient.Orientation(content[:cut]) })
	}
	require.Zero(t, imageorient.Orientation([]byte("\x89PNG\r\n\x1a\n")))
}
