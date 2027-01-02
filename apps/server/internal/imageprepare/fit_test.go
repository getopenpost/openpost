package imageprepare

import (
	"bytes"
	"context"
	"encoding/binary"
	"hash/crc32"
	"image"
	"image/color"
	"image/png"
	"os"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func fitTestImage(t *testing.T) []byte {
	t.Helper()
	source := image.NewNRGBA(image.Rect(0, 0, 240, 80))
	for y := range 80 {
		for x := range 240 {
			source.Set(x, y, color.NRGBA{R: 220, A: 255})
		}
	}
	var data bytes.Buffer
	require.NoError(t, png.Encode(&data, source))
	return data.Bytes()
}

func TestFitRejectsAnimationUnsafeDimensionsAndImpossibleLimits(t *testing.T) {
	caller := UserCaller("fit-test")
	source := fitTestImage(t)
	chunk := make([]byte, 20)
	binary.BigEndian.PutUint32(chunk, 8)
	copy(chunk[4:], "acTL")
	binary.BigEndian.PutUint32(chunk[8:], 2)
	binary.BigEndian.PutUint32(chunk[16:], crc32.ChecksumIEEE(chunk[4:16]))
	animatedPNG := append(bytes.Clone(source[:33]), chunk...)
	animatedPNG = append(animatedPNG, source[33:]...)
	_, err := Prepare(t.Context(), caller, animatedPNG, Limits{})
	require.ErrorIs(t, err, ErrAnimated)
	huge := bytes.Clone(source)
	binary.BigEndian.PutUint32(huge[16:], 100000)
	binary.BigEndian.PutUint32(huge[20:], 100000)
	binary.BigEndian.PutUint32(huge[29:], crc32.ChecksumIEEE(huge[12:29]))
	_, err = Prepare(t.Context(), caller, huge, Limits{})
	require.ErrorIs(t, err, ErrCannotFit)
	for _, limits := range []Limits{
		{AllowedMIMEs: []string{"video/mp4"}}, {MinWidth: 200, MaxWidth: 100}, {MaxImageSizeBytes: 1},
	} {
		_, err = Prepare(t.Context(), caller, source, limits)
		require.ErrorIs(t, err, ErrCannotFit)
	}
	canceledCtx, cancel := context.WithCancel(t.Context())
	cancel()
	_, err = Prepare(canceledCtx, caller, source, Limits{})
	require.ErrorIs(t, err, context.Canceled)
}

func TestFitNarrowImageRespectsPixelBudget(t *testing.T) {
	var input bytes.Buffer
	require.NoError(t, png.Encode(&input, image.NewNRGBA(image.Rect(0, 0, 10000, 1))))
	prepared, err := Prepare(t.Context(), UserCaller("fit-narrow"), input.Bytes(), Limits{MaxPixels: 1000})
	require.NoError(t, err)
	config, _, err := image.DecodeConfig(bytes.NewReader(prepared.Content))
	require.NoError(t, err)
	require.LessOrEqual(t, config.Width*config.Height, 1000)
}

func TestMain(m *testing.M) {
	if handled, err := RunWorker(os.Args[1:], os.Stdin, os.Stdout); handled {
		reportPeakMemory()
		if err != nil {
			os.Exit(1)
		}
		return
	}
	if handleFaultyTestWorker(os.Args[1:]) {
		return
	}
	os.Exit(m.Run())
}

// reportPeakMemory writes this worker's own peak in KiB to the pipe that
// TestWorkersStayWithinTheirReservation passes as its first extra file. Other
// tests pass none, and the write fails.
func reportPeakMemory() {
	status, _ := os.ReadFile("/proc/self/status")
	if _, peak, ok := strings.Cut(string(status), "VmHWM:"); ok {
		_, _ = os.NewFile(3, "peak memory").WriteString(strings.Fields(peak)[0] + "\n")
	}
}

func TestFitKeepsUnscaledPixelsCentered(t *testing.T) {
	source := image.NewNRGBA(image.Rect(0, 0, 3, 2))
	pixel := color.NRGBA{R: 170, G: 15, B: 61, A: 100}
	source.SetNRGBA(1, 0, pixel)
	var input bytes.Buffer
	require.NoError(t, png.Encode(&input, source))
	for _, size := range []int{3, 5} {
		data, _, err := fit(t.Context(), input.Bytes(), Limits{MinWidth: size, AspectRatios: []string{"1:1"}})
		require.NoError(t, err)
		decoded, err := png.Decode(bytes.NewReader(data))
		require.NoError(t, err)
		require.Equal(t, image.Rect(0, 0, size, size), decoded.Bounds())
		require.Equal(t, pixel, decoded.At(size/2, size/2-1))
		require.Equal(t, color.NRGBA{}, decoded.At(0, size-1))
	}
}
