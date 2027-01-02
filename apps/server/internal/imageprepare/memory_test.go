//go:build linux || darwin

package imageprepare

import (
	"bytes"
	"context"
	"fmt"
	"image"
	"image/jpeg"
	"image/png"
	"os"
	"os/exec"
	"runtime"
	"syscall"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// Each worker runs for real here, and the system reports its peak. A decoder
// that starts to need more than memory.go reserves for it fails this test.
func TestWorkersStayWithinTheirReservation(t *testing.T) {
	if workerRLimitDataBytes != 3<<30 {
		t.Skip("the race detector multiplies the memory of a worker")
	}
	const width, height = 4000, 3000
	detailed := image.NewNRGBA(image.Rect(0, 0, width, height))
	seed := uint32(1)
	for i := 0; i < len(detailed.Pix); i += 4 {
		seed = seed*1664525 + 1013904223
		shade := uint8(i/64) + uint8(seed>>27)
		detailed.Pix[i], detailed.Pix[i+1], detailed.Pix[i+2], detailed.Pix[i+3] = shade, shade/2, 255-shade, 255
	}
	detailed.Pix[3] = 90
	var photo, drawing bytes.Buffer
	require.NoError(t, jpeg.Encode(&photo, detailed, &jpeg.Options{Quality: 90}))
	require.NoError(t, (&png.Encoder{CompressionLevel: png.BestSpeed}).Encode(&drawing, detailed))
	turnedPhoto := turnedJPEG(photo.Bytes())
	progressive := makeProgressive444JPEG(t, width, height)

	inspect := workerRequest{Op: opInspect, Inspect: &InspectOptions{AutoOrient: true, Thumbnails: true}}
	fit := workerRequest{Op: opFit, Fit: &Limits{MaxWidth: 4096, MaxHeight: 4096, AllowedMIMEs: []string{"image/png", "image/jpeg"}}}
	normalize := workerRequest{Op: opPNG, PNG: &PNGOptions{AutoOrient: true}}

	for name, test := range map[string]struct {
		request workerRequest
		input   []byte
		second  []byte
	}{
		"inspect a photo":            {inspect, photo.Bytes(), nil},
		"inspect a turned photo":     {inspect, turnedPhoto, nil},
		"inspect a progressive JPEG": {inspect, turnedJPEG(progressive), nil},
		"inspect a PNG":              {inspect, drawing.Bytes(), nil},
		"inspect a 16-bit PNG":       {inspect, makeInterlaced16BitPNG(t, width, height), nil},
		"inspect an AVIF":            {inspect, makeGridAVIF(t, 4, 3), nil},
		"fit a turned photo":         {fit, turnedPhoto, nil},
		"fit a progressive JPEG":     {fit, turnedJPEG(progressive), nil},
		"fit a PNG":                  {fit, drawing.Bytes(), nil},
		"normalize a turned photo":   {normalize, turnedPhoto, nil},
		"normalize a PNG":            {normalize, drawing.Bytes(), nil},
		"apply a mask":               {workerRequest{Op: opApplyMask}, photo.Bytes(), drawing.Bytes()},
		"optimize a PNG":             {workerRequest{Op: opOptimizePNG}, drawing.Bytes(), nil},
	} {
		t.Run(name, func(t *testing.T) {
			test.request.InputLen, test.request.SecondLen = len(test.input), len(test.second)
			peak := peakMemory(t, test.request, test.input, test.second)
			reserved := test.request.reservation(test.input, test.second)
			t.Logf("peak %d MiB, reserved %d MiB", peak/mib, reserved)
			require.LessOrEqual(t, peak/mib, reserved)
		})
	}
}

// peakMemory runs one request in a real worker and returns the most memory the
// worker ever held.
func peakMemory(t *testing.T, request workerRequest, input, second []byte) int64 {
	t.Helper()
	report, reportTo, err := os.Pipe()
	require.NoError(t, err)
	defer report.Close()

	runner := newWorkerRunner(budgetWithin(0), 1, 1, 1)
	spawn := runner.spawnCmd
	var worker *exec.Cmd
	runner.spawnCmd = func(ctx context.Context) (*exec.Cmd, error) {
		var err error
		if worker, err = spawn(ctx); err == nil {
			worker.ExtraFiles = []*os.File{reportTo}
		}
		return worker, err
	}
	_, _, _, callErr := runner.call(t.Context(), UserCaller("measure"), request, input, second, ErrDecode) //nolint:dogsled // Only the memory matters here, not the picture.
	require.NoError(t, reportTo.Close())
	require.NoError(t, callErr)

	if runtime.GOOS == "linux" {
		// Here the usage of a child includes the size of the process that
		// started it, so the worker reports its own (reportPeakMemory).
		var kib int64
		_, err := fmt.Fscan(report, &kib)
		require.NoError(t, err)
		return kib << 10
	}
	usage, ok := worker.ProcessState.SysUsage().(*syscall.Rusage)
	require.True(t, ok)
	return usage.Maxrss
}

// turnedJPEG says the camera was held upright, as most phone photos do.
func turnedJPEG(content []byte) []byte {
	exif := []byte{
		0xFF, 0xE1, 0x00, 0x22, 'E', 'x', 'i', 'f', 0, 0,
		'M', 'M', 0, 42, 0, 0, 0, 8, 0, 1,
		0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0,
	}
	return append(append(append([]byte{}, content[:2]...), exif...), content[2:]...)
}

func TestTheBudgetFollowsTheServer(t *testing.T) {
	for name, test := range map[string]struct {
		limitMiB int64
		want     memoryBudget
	}{
		"unknown limit":     {0, memoryBudget{pool: 2048, alone: 2048}},
		"large server":      {8192, memoryBudget{pool: 2048, alone: 2048}},
		"1.5 GiB container": {1536, memoryBudget{pool: 1024, alone: 1344}},
		"1 GiB container":   {1024, memoryBudget{pool: 683, alone: 832}},
		"smallest server":   {256, memoryBudget{pool: 192, alone: 192}},
	} {
		t.Run(name, func(t *testing.T) {
			require.Equal(t, test.want, budgetWithin(test.limitMiB*mib))
		})
	}
}

func TestAPictureThisServerCannotOpenIsRefusedForGood(t *testing.T) {
	runner := newWorkerRunner(budgetWithin(1024*mib), MaxWorkers, 2, 4)
	runner.spawnCmd = func(context.Context) (*exec.Cmd, error) {
		t.Fatal("a picture that cannot fit must not start a worker")
		return nil, nil
	}
	_, err := runner.inspect(t.Context(), UserCaller("small-server"), makeGridAVIF(t, 8, 8), InspectOptions{})
	require.ErrorIs(t, err, ErrNeedsMoreMemory)
	require.ErrorIs(t, err, ErrDimensions, "callers refuse it like any other picture that is too large")
	require.False(t, IsTemporary(err), "trying again would never work")
}

func TestPicturesShareOneMemoryBudget(t *testing.T) {
	runner := newWorkerRunner(budgetWithin(1024*mib), MaxWorkers, 2, 4)
	runner.waitTimeout = 50 * time.Millisecond
	release, err := runner.acquire(t.Context(), UserCaller("first"), 400)
	require.NoError(t, err)

	_, err = runner.acquire(t.Context(), UserCaller("second"), 300)
	require.True(t, IsTemporary(err), "683 MiB cannot hold both: %v", err)
	small, err := runner.acquire(t.Context(), UserCaller("second"), 200)
	require.NoError(t, err)
	small()
	release()

	// More than the pool, but no more than the server can spare: it runs alone.
	large, err := runner.acquire(t.Context(), UserCaller("third"), 800)
	require.NoError(t, err)
	defer large()
	_, err = runner.acquire(t.Context(), UserCaller("fourth"), 50)
	require.True(t, IsTemporary(err), "nothing may run beside it: %v", err)
}
