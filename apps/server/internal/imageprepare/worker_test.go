package imageprepare

import (
	"bytes"
	"compress/zlib"
	"context"
	"encoding/binary"
	"hash/crc32"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sync"
	"testing"
	"time"

	"github.com/disintegration/imaging"
	"github.com/openpost/backend/internal/imageorient/imageorienttest"
	"github.com/openpost/backend/internal/inflight"
	"github.com/stretchr/testify/require"
	"golang.org/x/image/bmp"
	"golang.org/x/image/tiff"
)

const faultyWorkerFlag = "--test-faulty-image-worker"

func handleFaultyTestWorker(args []string) bool {
	if len(args) != 2 || args[0] != faultyWorkerFlag {
		return false
	}
	mode := args[1]
	if handleLinuxFaultyTestWorker(mode) {
		return true
	}
	switch mode {
	case "crash":
		os.Exit(2)
	case "timeout":
		time.Sleep(30 * time.Second)
	case "slow-ok":
		time.Sleep(120 * time.Millisecond)
		_ = writeWorkerResponse(os.Stdout, workerResponse{RawWidth: 8, RawHeight: 8, Width: 8, Height: 8}, nil, nil)
	case "garbage":
		_, _ = os.Stdout.Write([]byte("not-a-valid-worker-frame-at-all"))
	case "truncated":
		_ = writeWorkerHeader(os.Stdout, workerResponse{
			RawWidth:   4,
			RawHeight:  4,
			Width:      4,
			Height:     4,
			PayloadLen: 4096,
		})
		_, _ = os.Stdout.Write([]byte("short"))
	case "oversized-payload":
		_ = writeWorkerHeader(os.Stdout, workerResponse{
			RawWidth:   4,
			RawHeight:  4,
			Width:      4,
			Height:     4,
			PayloadLen: maxWorkerOutput + 1,
		})
	case "oversized-header":
		var size [4]byte
		binary.BigEndian.PutUint32(size[:], maxWorkerHeaderBytes+1)
		_, _ = os.Stdout.Write(size[:])
	}
	os.Exit(0)
	return true
}

func testPNGBytes(t *testing.T, width, height int, transparent bool) []byte {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, width, height))
	alpha := uint8(255)
	if transparent {
		alpha = 120
	}
	for y := range height {
		for x := range width {
			img.SetNRGBA(x, y, color.NRGBA{R: uint8(x), G: uint8(y), B: 90, A: alpha})
		}
	}
	var out bytes.Buffer
	require.NoError(t, png.Encode(&out, img))
	return out.Bytes()
}

func makeStreamPNG(t *testing.T, width, height int) []byte {
	t.Helper()
	var idat bytes.Buffer
	zw, err := zlib.NewWriterLevel(&idat, zlib.BestSpeed)
	require.NoError(t, err)
	row := make([]byte, 1+width*4)
	for x := range width {
		row[1+x*4+0] = 30
		row[1+x*4+1] = 140
		row[1+x*4+2] = 210
		row[1+x*4+3] = 255
	}
	for range height {
		_, err := zw.Write(row)
		require.NoError(t, err)
	}
	require.NoError(t, zw.Close())
	var out bytes.Buffer
	out.WriteString("\x89PNG\r\n\x1a\n")
	writeChunk := func(kind string, payload []byte) {
		var length [4]byte
		binary.BigEndian.PutUint32(length[:], uint32(len(payload)))
		out.Write(length[:])
		out.WriteString(kind)
		out.Write(payload)
		crc := crc32.NewIEEE()
		_, _ = crc.Write([]byte(kind))
		_, _ = crc.Write(payload)
		var sum [4]byte
		binary.BigEndian.PutUint32(sum[:], crc.Sum32())
		out.Write(sum[:])
	}
	var ihdr [13]byte
	binary.BigEndian.PutUint32(ihdr[0:4], uint32(width))
	binary.BigEndian.PutUint32(ihdr[4:8], uint32(height))
	ihdr[8] = 8
	ihdr[9] = 6
	writeChunk("IHDR", ihdr[:])
	writeChunk("IDAT", idat.Bytes())
	writeChunk("IEND", nil)
	return out.Bytes()
}

func TestInspectAllSupportedFormatsAndAVIFSignature(t *testing.T) {
	caller := UserCaller("inspect-formats")

	// Opaque PNG -> JPEG thumbnails
	opaquePNG := testPNGBytes(t, 32, 24, false)
	res, err := Inspect(t.Context(), caller, opaquePNG, InspectOptions{DeclaredMIME: "image/png", AutoOrient: true, Thumbnails: true})
	require.NoError(t, err)
	require.Equal(t, 32, res.Width)
	require.Equal(t, 24, res.Height)
	require.Len(t, res.Thumbnails, 2)
	require.Equal(t, "image/jpeg", res.Thumbnails[0].MIME)

	// Transparent PNG -> PNG thumbnails
	alphaPNG := testPNGBytes(t, 32, 24, true)
	res, err = Inspect(t.Context(), caller, alphaPNG, InspectOptions{DeclaredMIME: "image/png", AutoOrient: true, Thumbnails: true})
	require.NoError(t, err)
	require.Len(t, res.Thumbnails, 2)
	require.Equal(t, "image/png", res.Thumbnails[0].MIME)

	// Rotated JPEG -> EXIF orientation applied
	rotated := imageorienttest.JPEG(t, 60, 40, 6)
	res, err = Inspect(t.Context(), caller, rotated, InspectOptions{DeclaredMIME: "image/jpeg", AutoOrient: true, Thumbnails: true})
	require.NoError(t, err)
	require.Equal(t, 60, res.RawWidth)
	require.Equal(t, 40, res.RawHeight)
	require.Equal(t, 40, res.Width)
	require.Equal(t, 60, res.Height)

	// Animated GIF inspects cleanly
	frame := image.NewPaletted(image.Rect(0, 0, 8, 6), color.Palette{color.Black, color.White})
	var gifBuf bytes.Buffer
	require.NoError(t, gif.EncodeAll(&gifBuf, &gif.GIF{Image: []*image.Paletted{frame, frame}, Delay: []int{5, 5}}))
	res, err = Inspect(t.Context(), caller, gifBuf.Bytes(), InspectOptions{DeclaredMIME: "image/gif", AutoOrient: true, Thumbnails: true})
	require.NoError(t, err)
	require.Equal(t, 8, res.Width)
	require.Equal(t, 6, res.Height)

	// BMP
	var bmpBuf bytes.Buffer
	require.NoError(t, bmp.Encode(&bmpBuf, image.NewRGBA(image.Rect(0, 0, 10, 12))))
	res, err = Inspect(t.Context(), caller, bmpBuf.Bytes(), InspectOptions{DeclaredMIME: "image/bmp", AutoOrient: true, Thumbnails: true})
	require.NoError(t, err)
	require.Equal(t, 10, res.Width)
	require.Equal(t, 12, res.Height)

	// AVIF: exact MIME, wrong declared MIME, ToPNG, and pure-Go DecodeHeader.
	avifData, err := os.ReadFile(filepath.Join("..", "services", "themes", "testdata", "valid-rotated.avif"))
	require.NoError(t, err)
	cfg, format, err := DecodeHeader(avifData)
	require.NoError(t, err)
	require.Equal(t, "avif", format)
	require.Equal(t, 640, cfg.Width)
	require.Equal(t, 480, cfg.Height)

	res, err = Inspect(t.Context(), caller, avifData, InspectOptions{DeclaredMIME: "image/avif", AutoOrient: true, Thumbnails: true})
	require.NoError(t, err)
	require.Positive(t, res.Width)
	require.Positive(t, res.Height)
	require.Len(t, res.Thumbnails, 2)

	resWrongMIME, err := Inspect(t.Context(), caller, avifData, InspectOptions{DeclaredMIME: "image/jpeg", AutoOrient: true, Thumbnails: true})
	require.NoError(t, err)
	require.Equal(t, res.Width, resWrongMIME.Width)
	require.Equal(t, res.Height, resWrongMIME.Height)

	normalizedAVIF, err := ToPNG(t.Context(), caller, avifData, PNGOptions{FitWidth: 64, FitHeight: 64})
	require.NoError(t, err)
	require.NotEmpty(t, normalizedAVIF.PNG)

	// TIFF refused
	var tiffBuf bytes.Buffer
	require.NoError(t, tiff.Encode(&tiffBuf, image.NewGray(image.Rect(0, 0, 4, 4)), nil))
	_, err = Inspect(t.Context(), caller, tiffBuf.Bytes(), InspectOptions{DeclaredMIME: "image/png"})
	require.ErrorIs(t, err, ErrTIFF)

	// Non-AVIF bytes declaring AVIF, and disallowed format
	_, err = Inspect(t.Context(), caller, opaquePNG, InspectOptions{DeclaredMIME: "image/avif"})
	require.ErrorIs(t, err, ErrBadHeader)
	_, err = Inspect(t.Context(), caller, opaquePNG, InspectOptions{DeclaredMIME: "image/jpeg", AllowedFormats: []string{"jpeg"}})
	require.ErrorIs(t, err, ErrFormat)

	// Missing caller refused by inflight pool
	_, err = Inspect(t.Context(), Caller{}, opaquePNG, InspectOptions{DeclaredMIME: "image/png"})
	require.ErrorIs(t, err, inflight.ErrNoCaller)
	require.Zero(t, Stats().ActiveChildren, "one-shot workers must exit immediately with zero idle children")
}

func TestApplyEXIFOrientationMatchesImagingAutoOrientation(t *testing.T) {
	src := image.NewNRGBA(image.Rect(0, 0, 6, 4))
	for y := range 4 {
		for x := range 6 {
			src.SetNRGBA(x, y, color.NRGBA{R: uint8(x * 40), G: uint8(y * 60), B: uint8((x + y) * 20), A: 255})
		}
	}
	var baseJPEG bytes.Buffer
	require.NoError(t, jpeg.Encode(&baseJPEG, src, &jpeg.Options{Quality: 100}))
	raw := baseJPEG.Bytes()

	for orientation := 1; orientation <= 8; orientation++ {
		tiffHeader := []byte{'M', 'M', 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, byte(orientation), 0, 0, 0, 0, 0, 0}
		payload := append([]byte("Exif\x00\x00"), tiffHeader...)
		segment := []byte{0xFF, 0xE1, 0, 0}
		binary.BigEndian.PutUint16(segment[2:], uint16(len(payload)+2))
		withEXIF := append([]byte{}, raw[:2]...)
		withEXIF = append(withEXIF, segment...)
		withEXIF = append(withEXIF, payload...)
		withEXIF = append(withEXIF, raw[2:]...)

		want, err := imaging.Decode(bytes.NewReader(withEXIF), imaging.AutoOrientation(true))
		require.NoError(t, err)
		got, err := decodeWorkerImage(withEXIF, "jpeg", true, orientation)
		require.NoError(t, err)
		require.Equal(t, want.Bounds().Size(), got.Bounds().Size(), "orientation %d", orientation)
		for y := range want.Bounds().Dy() {
			for x := range want.Bounds().Dx() {
				require.Equal(t, color.NRGBAModel.Convert(want.At(x, y)), color.NRGBAModel.Convert(got.At(x, y)),
					"orientation %d pixel (%d,%d)", orientation, x, y)
			}
		}
	}
}

func TestDisplaySizeAppliesQuarterTurnOrientations(t *testing.T) {
	for orientation, want := range map[int][2]int{0: {60, 40}, 1: {60, 40}, 3: {60, 40}, 5: {40, 60}, 6: {40, 60}, 8: {40, 60}} {
		content := imageorienttest.JPEG(t, 60, 40, orientation)
		width, height, err := DisplaySize(content)
		require.NoError(t, err)
		require.Equal(t, want, [2]int{width, height}, "orientation %d", orientation)
	}
}

func TestDecodeHeaderDoesNotAllocateByDeclaredDimensions(t *testing.T) {
	sample := testPNGBytes(t, 4, 4, false)
	huge := bytes.Clone(sample)
	binary.BigEndian.PutUint32(huge[16:20], 100000)
	binary.BigEndian.PutUint32(huge[20:24], 100000)
	binary.BigEndian.PutUint32(huge[29:33], crc32.ChecksumIEEE(huge[12:29]))

	cfg, format, err := DecodeHeader(huge)
	require.NoError(t, err)
	require.Equal(t, "png", format)
	require.Equal(t, 100000, cfg.Width)
	require.Equal(t, 100000, cfg.Height)

	runtime.GC()
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	for range 10 {
		_, _, err := DecodeHeader(huge)
		require.NoError(t, err)
	}
	runtime.ReadMemStats(&after)
	require.Less(t, (after.TotalAlloc-before.TotalAlloc)/10, uint64(32*1024),
		"DecodeHeader must not allocate proportionally to declared dimensions")

	var tiffBuf bytes.Buffer
	require.NoError(t, tiff.Encode(&tiffBuf, image.NewGray(image.Rect(0, 0, 4, 4)), nil))
	_, _, err = DecodeHeader(tiffBuf.Bytes())
	require.ErrorIs(t, err, ErrTIFF)
}

func TestWorkerFaultsReturnTemporaryErrorsAndNeverErrDecode(t *testing.T) {
	sample := testPNGBytes(t, 8, 8, false)
	executable, err := os.Executable()
	require.NoError(t, err)

	for _, tc := range []struct {
		mode    string
		timeout time.Duration
		wantErr error
	}{
		{"crash", 5 * time.Second, ErrUnavailable},
		{"garbage", 5 * time.Second, ErrUnavailable},
		{"truncated", 5 * time.Second, ErrUnavailable},
		{"oversized-payload", 5 * time.Second, ErrUnavailable},
		{"oversized-header", 5 * time.Second, ErrUnavailable},
		{"timeout", 150 * time.Millisecond, context.DeadlineExceeded},
	} {
		t.Run(tc.mode, func(t *testing.T) {
			runner := newWorkerRunner(2, 1, 2)
			runner.decodeTimeout = tc.timeout
			runner.spawnCmd = func(ctx context.Context) (*exec.Cmd, error) {
				return exec.CommandContext(ctx, executable, faultyWorkerFlag, tc.mode), nil
			}

			_, err := runner.inspect(t.Context(), UserCaller("caller-1"), sample, InspectOptions{DeclaredMIME: "image/png"})
			require.ErrorIs(t, err, tc.wantErr)
			require.NotErrorIs(t, err, ErrDecode, "worker failure must never be mistaken for a bad picture")
			require.True(t, IsTemporary(err))
			require.Zero(t, runner.stats().ActiveChildren, "faulty child must be killed and reaped")
		})
	}

	t.Run("spawn-error", func(t *testing.T) {
		runner := newWorkerRunner(2, 1, 2)
		runner.spawnCmd = func(ctx context.Context) (*exec.Cmd, error) {
			return exec.CommandContext(ctx, "/nonexistent-openpost-worker-binary"), nil
		}
		_, err := runner.inspect(t.Context(), UserCaller("caller-1"), sample, InspectOptions{DeclaredMIME: "image/png"})
		require.ErrorIs(t, err, ErrUnavailable)
		require.NotErrorIs(t, err, ErrDecode)
		require.True(t, IsTemporary(err))
	})
}

func TestDecodeDeadlineStartsAfterWaitingForSlot(t *testing.T) {
	sample := testPNGBytes(t, 8, 8, false)
	executable, err := os.Executable()
	require.NoError(t, err)

	runner := newWorkerRunner(2, 1, 4)
	runner.waitTimeout = 4 * time.Second
	runner.decodeTimeout = 2 * time.Second
	runner.spawnCmd = func(ctx context.Context) (*exec.Cmd, error) {
		return exec.CommandContext(ctx, executable, faultyWorkerFlag, "slow-ok"), nil
	}

	// Hold the caller's slot for 1.92s. If the decode timer started before
	// acquiring the slot, 1.92s wait + 120ms worker sleep would exceed the 2s
	// decode timeout; starting after acquire leaves a full 2s for the worker.
	release, err := runner.acquire(t.Context(), UserCaller("wait-caller"), 1)
	require.NoError(t, err)
	time.AfterFunc(1920*time.Millisecond, release)

	res, err := runner.inspect(t.Context(), UserCaller("wait-caller"), sample, InspectOptions{DeclaredMIME: "image/png"})
	require.NoError(t, err)
	require.Equal(t, 8, res.Width)

	// Wait timeout exceeded while queue is held returns inflight.ErrBusy (temporary).
	runner.waitTimeout = 50 * time.Millisecond
	holdAll, err := runner.acquire(t.Context(), UserCaller("busy-caller"), 1)
	require.NoError(t, err)
	defer holdAll()
	_, err = runner.inspect(t.Context(), UserCaller("busy-caller"), sample, InspectOptions{DeclaredMIME: "image/png"})
	require.ErrorIs(t, err, inflight.ErrBusy)
	require.True(t, IsTemporary(err))
}

func TestWorkerPoolUnitsCallerIsolationAndBackgroundCap(t *testing.T) {
	small := testPNGBytes(t, 64, 64, false)
	hugeHeader := makeStreamPNG(t, 8000, 8000)
	require.EqualValues(t, 1, imageUnits(small))
	require.EqualValues(t, PoolTotalUnits, imageUnits(hugeHeader))

	// Prove 4 small images run concurrently across callers while 1-unit caller
	// cap prevents a single caller from blocking another.
	runner := newWorkerRunner(4, 2, 8)
	var wg sync.WaitGroup
	for _, user := range []string{"alice", "bob", "carol"} {
		for range 4 {
			wg.Go(func() {
				res, err := runner.inspect(t.Context(), UserCaller(user), small, InspectOptions{
					DeclaredMIME: "image/png",
					Thumbnails:   true,
				})
				require.NoError(t, err)
				require.Equal(t, 64, res.Width)
			})
		}
	}
	wg.Wait()
	stats := runner.stats()
	require.EqualValues(t, 12, stats.Requests)
	require.LessOrEqual(t, stats.PeakChildren, int64(4))
	require.Zero(t, stats.ActiveChildren, "one-shot children exit after every request")

	// Prove caller A saturating its own per-caller slots cannot block caller B.
	fairRunner := newWorkerRunner(2, 1, 4)
	releaseA, err := fairRunner.acquire(t.Context(), UserCaller("flooder"), 1)
	require.NoError(t, err)
	defer releaseA()

	aDone := make(chan error, 1)
	go func() {
		ctx, cancel := context.WithTimeout(t.Context(), 150*time.Millisecond)
		defer cancel()
		_, err := fairRunner.inspect(ctx, UserCaller("flooder"), small, InspectOptions{DeclaredMIME: "image/png"})
		aDone <- err
	}()
	res, err := fairRunner.inspect(t.Context(), UserCaller("innocent"), small, InspectOptions{DeclaredMIME: "image/png"})
	require.NoError(t, err)
	require.Equal(t, 64, res.Width)
	require.ErrorIs(t, <-aDone, context.DeadlineExceeded)

	// Prove BackgroundCaller is capped at 1 concurrent worker and leaves room
	// for interactive callers.
	bgRunner := newWorkerRunner(4, 2, 4)
	bgRunner.waitTimeout = 80 * time.Millisecond
	releaseBG, err := bgRunner.acquire(t.Context(), BackgroundCaller(), 1)
	require.NoError(t, err)
	defer releaseBG()

	_, err = bgRunner.inspect(t.Context(), BackgroundCaller(), small, InspectOptions{DeclaredMIME: "image/png"})
	require.ErrorIs(t, err, inflight.ErrBusy, "second background job must not take a second worker")

	res, err = bgRunner.inspect(t.Context(), UserCaller("interactive"), small, InspectOptions{DeclaredMIME: "image/png"})
	require.NoError(t, err)
	require.Equal(t, 64, res.Width)

	// Prove largest (4-unit) image waits for all 4 memory units and runs alone.
	memRunner := newWorkerRunner(4, 2, 4)
	memRunner.waitTimeout = 80 * time.Millisecond
	releaseOne, err := memRunner.acquire(t.Context(), UserCaller("small-holder"), 1)
	require.NoError(t, err)
	defer releaseOne()
	_, err = memRunner.acquire(t.Context(), UserCaller("big-caller"), PoolTotalUnits)
	require.ErrorIs(t, err, inflight.ErrBusy, "4-unit image must wait until the whole pool is free so it runs alone")
}
