package mediatools

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/gif"
	_ "image/jpeg"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func requireFFmpeg(t *testing.T) {
	t.Helper()
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("ffmpeg not installed")
	}
	if _, err := exec.LookPath("ffprobe"); err != nil {
		t.Skip("ffprobe not installed")
	}
}

func makeTestMP4(t *testing.T, dir, name, size string) string {
	t.Helper()
	requireFFmpeg(t)
	path := filepath.Join(dir, name)
	out, err := exec.CommandContext(
		t.Context(),
		"ffmpeg",
		"-hide_banner", "-loglevel", "error",
		"-f", "lavfi", "-i", "testsrc=duration=1:size="+size+":rate=5",
		"-c:v", "libx264", "-pix_fmt", "yuv420p",
		"-movflags", "+faststart",
		"-y", path,
	).CombinedOutput()
	require.NoError(t, err, "create test mp4: %s", string(out))
	return path
}

func makeTestGIF(t *testing.T, width, height, frames int) []byte {
	t.Helper()
	palette := color.Palette{
		color.RGBA{R: 220, G: 40, B: 40, A: 255},
		color.RGBA{R: 40, G: 120, B: 220, A: 255},
		color.RGBA{R: 40, G: 200, B: 80, A: 255},
		color.RGBA{R: 240, G: 200, B: 40, A: 255},
	}
	anim := &gif.GIF{
		Image: make([]*image.Paletted, frames),
		Delay: make([]int, frames),
	}
	for i := range frames {
		img := image.NewPaletted(image.Rect(0, 0, width, height), palette)
		for y := range height {
			for x := range width {
				img.SetColorIndex(x, y, uint8(((x*3+y*5+i*17)^(x>>1)^(y>>1))%len(palette)))
			}
		}
		anim.Image[i] = img
		anim.Delay[i] = 5
	}
	var buf bytes.Buffer
	require.NoError(t, gif.EncodeAll(&buf, anim))
	return buf.Bytes()
}

func TestLimitsValidation(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "empty.mp4")
	require.NoError(t, os.WriteFile(file, []byte("x"), 0o600))

	_, err := Probe(t.Context(), ProbeRequest{
		InputPath: file,
		Entries:   "format=duration",
		Limits:    Limits{MaxOutputBytes: 1024, Timeout: time.Second},
	})
	require.ErrorIs(t, err, ErrInvalidLimits)

	_, err = Probe(t.Context(), ProbeRequest{
		InputPath: file,
		Entries:   "format=duration",
		Limits:    Limits{MaxPixels: 1000, Timeout: time.Second},
	})
	require.ErrorIs(t, err, ErrInvalidLimits)

	_, err = Probe(t.Context(), ProbeRequest{
		InputPath: file,
		Entries:   "format=duration",
		Limits:    Limits{MaxPixels: 1000, MaxOutputBytes: 1024},
	})
	require.ErrorIs(t, err, ErrInvalidLimits)

	err = ProbePackets(t.Context(), PacketProbeRequest{
		InputPath: file,
		Selector:  "v:0;evil",
		Limits:    Limits{MaxPixels: 1000, MaxOutputBytes: 1024, Timeout: time.Second},
	}, func(io.Reader) error { return nil })
	require.ErrorIs(t, err, ErrInvalidLimits)

	_, err = Probe(t.Context(), ProbeRequest{
		InputPath: dir,
		Entries:   "format=duration",
		Limits:    Limits{MaxPixels: 1000, MaxOutputBytes: 1024, Timeout: time.Second},
	})
	require.ErrorContains(t, err, "regular file")

	_, err = ExtractFrame(t.Context(), FrameRequest{
		InputPath: file,
		MaxWidth:  0,
		MaxHeight: 100,
		Limits:    Limits{MaxPixels: 1000, MaxOutputBytes: 1024, Timeout: time.Second},
	})
	require.ErrorIs(t, err, ErrInvalidLimits)
}

func TestRunnerSlotLimitRespectsContextCancel(t *testing.T) {
	requireFFmpeg(t)
	dir := t.TempDir()
	mp4 := makeTestMP4(t, dir, "ok.mp4", "64x64")

	r := &runner{
		slots:            make(chan struct{}, 1),
		memoryLimitBytes: defaultMemoryLimitBytes,
	}
	r.slots <- struct{}{}

	args := []string{"-v", "error", "-show_entries", "format=format_name", "-of", "json", mp4}
	limits := Limits{MaxPixels: DefaultMaxPixels, MaxOutputBytes: 64 * 1024, Timeout: 5 * time.Second}

	waitCtx, cancel := context.WithCancel(t.Context())
	done := make(chan error, 1)
	go func() {
		_, err := r.runCapture(waitCtx, "ffprobe", "ffprobe", args, limits)
		done <- err
	}()
	cancel()
	require.ErrorIs(t, <-done, context.Canceled)

	<-r.slots
	out, err := r.runCapture(t.Context(), "ffprobe", "ffprobe", args, limits)
	require.NoError(t, err)
	require.Contains(t, string(out), "mp4")
}

func TestBoundedWritersAndStderrCap(t *testing.T) {
	stderr := &boundedStderrWriter{limit: 10}
	n, err := stderr.Write([]byte("0123456789abcdef"))
	require.NoError(t, err)
	require.Equal(t, 16, n)
	require.Equal(t, "0123456789 (truncated)", stderr.String())

	streamCanceled := false
	sr := &boundedStreamReader{
		src:     strings.NewReader("0123456789"),
		limit:   5,
		onLimit: func() { streamCanceled = true },
	}
	_, err = io.ReadAll(sr)
	require.ErrorIs(t, err, ErrOutputTooLarge)
	require.True(t, streamCanceled)
}

func TestProcessGroupKilledOnContextCancel(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("unix process group test")
	}
	if _, err := exec.LookPath("sh"); err != nil {
		t.Skip("sh not installed")
	}
	r := &runner{
		slots:            make(chan struct{}, 1),
		memoryLimitBytes: defaultMemoryLimitBytes,
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()

	var grandchildPID int
	err := r.runStream(
		ctx,
		"test-pgid",
		"sh",
		[]string{"-c", "sleep 30 & echo $!; wait"},
		Limits{MaxPixels: 1, MaxOutputBytes: 1024, Timeout: 10 * time.Second},
		func(stream io.Reader) error {
			scanner := bufio.NewScanner(stream)
			if !scanner.Scan() {
				return errors.New("expected grandchild pid")
			}
			pid, parseErr := strconv.Atoi(strings.TrimSpace(scanner.Text()))
			if parseErr != nil {
				return parseErr
			}
			grandchildPID = pid
			cancel()
			return nil
		},
	)
	require.Error(t, err)
	require.Positive(t, grandchildPID)
	require.Eventually(t, func() bool {
		return errors.Is(syscall.Kill(grandchildPID, 0), syscall.ESRCH)
	}, 2*time.Second, 10*time.Millisecond, "grandchild process %d should be killed with process group", grandchildPID)
}

func TestRejectsPlaylistsDisguisedAsVideo(t *testing.T) {
	requireFFmpeg(t)
	dir := t.TempDir()
	target := makeTestMP4(t, dir, "target.mp4", "64x64")

	concatPlaylist := filepath.Join(dir, "concat.mp4")
	require.NoError(t, os.WriteFile(concatPlaylist, []byte("ffconcat version 1.0\nfile target.mp4\n"), 0o600))

	hlsPlaylist := filepath.Join(dir, "hls.mp4")
	require.NoError(t, os.WriteFile(hlsPlaylist, []byte("#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:10\n#EXTINF:10.0,\ntarget.mp4\n#EXT-X-ENDLIST\n"), 0o600))

	limits := Limits{MaxPixels: DefaultMaxPixels, MaxOutputBytes: 1 << 20, Timeout: 10 * time.Second}

	for _, bad := range []string{concatPlaylist, hlsPlaylist} {
		_, err := Probe(t.Context(), ProbeRequest{
			InputPath: bad,
			Entries:   "format=format_name:stream=width,height",
			Limits:    limits,
		})
		require.Error(t, err, "probe must reject %s", filepath.Base(bad))

		_, err = ExtractFrame(t.Context(), FrameRequest{
			InputPath: bad,
			MaxWidth:  128,
			MaxHeight: 128,
			Limits:    limits,
		})
		require.Error(t, err, "extract frame must reject %s", filepath.Base(bad))
	}

	out, err := Probe(t.Context(), ProbeRequest{
		InputPath: target,
		Entries:   "format=format_name:stream=width,height",
		Limits:    limits,
	})
	require.NoError(t, err)
	require.Contains(t, string(out), "mp4")
}

func TestProbePacketsEnforcesOutputByteCap(t *testing.T) {
	requireFFmpeg(t)
	dir := t.TempDir()
	mp4 := makeTestMP4(t, dir, "packets.mp4", "64x64")

	err := ProbePackets(t.Context(), PacketProbeRequest{
		InputPath: mp4,
		Selector:  "v:0",
		Limits:    Limits{MaxPixels: DefaultProbeMaxPixels, MaxOutputBytes: 8, Timeout: 10 * time.Second},
	}, func(r io.Reader) error {
		_, readErr := io.ReadAll(r)
		return readErr
	})
	require.ErrorIs(t, err, ErrOutputTooLarge)
}

func TestExtractFrameEnforcesPixelOutputAndScaleLimits(t *testing.T) {
	requireFFmpeg(t)
	dir := t.TempDir()
	mp4 := makeTestMP4(t, dir, "sample.mp4", "320x180")

	_, err := ExtractFrame(t.Context(), FrameRequest{
		InputPath: mp4,
		MaxWidth:  128,
		MaxHeight: 128,
		Limits:    Limits{MaxPixels: 64 * 64, MaxOutputBytes: 1 << 20, Timeout: 10 * time.Second},
	})
	require.Error(t, err)

	_, err = ExtractFrame(t.Context(), FrameRequest{
		InputPath: mp4,
		MaxWidth:  320,
		MaxHeight: 180,
		Limits:    Limits{MaxPixels: DefaultMaxPixels, MaxOutputBytes: 64, Timeout: 10 * time.Second},
	})
	require.ErrorIs(t, err, ErrOutputTooLarge)

	jpegBytes, err := ExtractFrame(t.Context(), FrameRequest{
		InputPath:   mp4,
		SeekSeconds: 0.2,
		MaxWidth:    100,
		MaxHeight:   100,
		Quality:     4,
		Limits:      Limits{MaxPixels: DefaultMaxPixels, MaxOutputBytes: 1 << 20, Timeout: 10 * time.Second},
	})
	require.NoError(t, err)
	cfg, format, err := image.DecodeConfig(bytes.NewReader(jpegBytes))
	require.NoError(t, err)
	require.Equal(t, "jpeg", format)
	require.LessOrEqual(t, cfg.Width, 100)
	require.LessOrEqual(t, cfg.Height, 100)
}

func TestTranscodeGIFToMP4BoundsStreamsAndRefusesOversizedOutput(t *testing.T) {
	requireFFmpeg(t)
	const frameCount = 12
	gifBytes := makeTestGIF(t, 160, 81, frameCount)

	// Oversized canvas is rejected before spawning ffmpeg.
	_, err := TranscodeGIFToMP4(t.Context(), GIFTranscodeRequest{
		Input:         bytes.NewReader(gifBytes),
		MaxInputBytes: 1 << 20,
		MaxWidth:      64,
		MaxHeight:     64,
		MaxFrames:     100,
		MaxDuration:   time.Minute,
		Limits:        Limits{MaxPixels: 64 * 64, MaxOutputBytes: 1 << 20, Timeout: 10 * time.Second},
	})
	require.ErrorIs(t, err, ErrPixelsExceeded)

	// Too many frames rejected during staging before spawning ffmpeg.
	_, err = TranscodeGIFToMP4(t.Context(), GIFTranscodeRequest{
		Input:         bytes.NewReader(gifBytes),
		MaxInputBytes: 1 << 20,
		MaxWidth:      64,
		MaxHeight:     64,
		MaxFrames:     frameCount - 1,
		MaxDuration:   time.Minute,
		Limits:        Limits{MaxPixels: DefaultGIFMaxPixels, MaxOutputBytes: 1 << 20, Timeout: 10 * time.Second},
	})
	require.ErrorIs(t, err, ErrGIFTooManyFrames)

	// Excessive total duration rejected during staging before spawning ffmpeg.
	_, err = TranscodeGIFToMP4(t.Context(), GIFTranscodeRequest{
		Input:         bytes.NewReader(gifBytes),
		MaxInputBytes: 1 << 20,
		MaxWidth:      64,
		MaxHeight:     64,
		MaxFrames:     100,
		MaxDuration:   100 * time.Millisecond,
		Limits:        Limits{MaxPixels: DefaultGIFMaxPixels, MaxOutputBytes: 1 << 20, Timeout: 10 * time.Second},
	})
	require.ErrorIs(t, err, ErrGIFTooLong)

	// Oversized input is rejected while streaming to disk.
	_, err = TranscodeGIFToMP4(t.Context(), GIFTranscodeRequest{
		Input:         bytes.NewReader(gifBytes),
		MaxInputBytes: 16,
		MaxWidth:      64,
		MaxHeight:     64,
		MaxFrames:     100,
		MaxDuration:   time.Minute,
		Limits:        Limits{MaxPixels: DefaultGIFMaxPixels, MaxOutputBytes: 1 << 20, Timeout: 10 * time.Second},
	})
	require.ErrorIs(t, err, ErrInputTooLarge)

	// Non-GIF / concat payload is rejected.
	_, err = TranscodeGIFToMP4(t.Context(), GIFTranscodeRequest{
		Input:         strings.NewReader("ffconcat version 1.0\nfile other.mp4\n"),
		MaxInputBytes: 1 << 20,
		MaxWidth:      64,
		MaxHeight:     64,
		MaxFrames:     100,
		MaxDuration:   time.Minute,
		Limits:        Limits{MaxPixels: DefaultGIFMaxPixels, MaxOutputBytes: 1 << 20, Timeout: 10 * time.Second},
	})
	require.Error(t, err)

	// Legitimate conversion preserves all frames, scales within 64x64 even
	// dimensions, and streams from disk.
	outFile, err := TranscodeGIFToMP4(t.Context(), GIFTranscodeRequest{
		Input:         bytes.NewReader(gifBytes),
		MaxInputBytes: 1 << 20,
		MaxWidth:      64,
		MaxHeight:     64,
		MaxFrames:     100,
		MaxDuration:   time.Minute,
		Limits:        Limits{MaxPixels: DefaultGIFMaxPixels, MaxOutputBytes: 1 << 20, Timeout: 20 * time.Second},
	})
	require.NoError(t, err)
	fullSize := outFile.Size()
	require.Positive(t, fullSize)

	reader, err := outFile.OpenReaderAt(0)
	require.NoError(t, err)
	streamed, err := io.ReadAll(reader)
	require.NoError(t, reader.Close())
	require.NoError(t, err)
	require.Equal(t, fullSize, int64(len(streamed)))
	require.True(t, bytes.Contains(streamed, []byte("ftyp")))

	offsetReader, err := outFile.OpenReaderAt(4)
	require.NoError(t, err)
	tail, err := io.ReadAll(offsetReader)
	require.NoError(t, offsetReader.Close())
	require.NoError(t, err)
	require.Equal(t, streamed[4:], tail)

	probeRaw, err := Probe(t.Context(), ProbeRequest{
		InputPath: outFile.path,
		Entries:   "stream=width,height,nb_frames",
		Limits:    Limits{MaxPixels: DefaultMaxPixels, MaxOutputBytes: 64 * 1024, Timeout: 10 * time.Second},
	})
	require.NoError(t, err)
	var probe struct {
		Streams []struct {
			Width    int    `json:"width"`
			Height   int    `json:"height"`
			NBFrames string `json:"nb_frames"`
		} `json:"streams"`
	}
	require.NoError(t, json.Unmarshal(probeRaw, &probe))
	require.Len(t, probe.Streams, 1)
	require.LessOrEqual(t, probe.Streams[0].Width, 64)
	require.LessOrEqual(t, probe.Streams[0].Height, 64)
	require.Zero(t, probe.Streams[0].Width%2)
	require.Zero(t, probe.Streams[0].Height%2)
	if nb, parseErr := strconv.Atoi(probe.Streams[0].NBFrames); parseErr == nil {
		require.Equal(t, frameCount, nb, "all GIF frames must be preserved without silent truncation")
	}

	outPath := outFile.path
	require.NoError(t, outFile.Close())
	_, err = os.Stat(outPath)
	require.ErrorIs(t, err, os.ErrNotExist)

	// A video whose output would exceed MaxOutputBytes must be refused, not
	// silently truncated by ffmpeg -fs and returned with exit 0.
	_, err = TranscodeGIFToMP4(t.Context(), GIFTranscodeRequest{
		Input:         bytes.NewReader(gifBytes),
		MaxInputBytes: 1 << 20,
		MaxWidth:      64,
		MaxHeight:     64,
		MaxFrames:     100,
		MaxDuration:   time.Minute,
		Limits:        Limits{MaxPixels: DefaultGIFMaxPixels, MaxOutputBytes: fullSize / 2, Timeout: 20 * time.Second},
	})
	require.ErrorIs(t, err, ErrOutputTooLarge)
}

func TestLinuxMemoryLimitApplied(t *testing.T) {
	if !memoryLimitSupported {
		t.Skip("RLIMIT_AS child memory limit is only enforced on Linux")
	}
	requireFFmpeg(t)
	dir := t.TempDir()
	mp4 := makeTestMP4(t, dir, "mem.mp4", "64x64")

	tinyRunner := &runner{
		slots:            make(chan struct{}, 1),
		memoryLimitBytes: 1 << 20,
	}
	args := buildExtractFrameArgs(mp4, FrameRequest{
		InputPath: mp4,
		MaxWidth:  64,
		MaxHeight: 64,
		Limits:    Limits{MaxPixels: DefaultMaxPixels, MaxOutputBytes: 1 << 20, Timeout: 10 * time.Second},
	})
	_, err := tinyRunner.runCapture(t.Context(), "ffmpeg", "ffmpeg", args, Limits{
		MaxPixels:      DefaultMaxPixels,
		MaxOutputBytes: 1 << 20,
		Timeout:        10 * time.Second,
	})
	require.Error(t, err)

	frame, err := ExtractFrame(t.Context(), FrameRequest{
		InputPath: mp4,
		MaxWidth:  64,
		MaxHeight: 64,
		Limits:    Limits{MaxPixels: DefaultMaxPixels, MaxOutputBytes: 1 << 20, Timeout: 10 * time.Second},
	})
	require.NoError(t, err)
	require.NotEmpty(t, frame)
}

func TestGIFTranscodeUsesSeparateSlotFromDefaultPool(t *testing.T) {
	requireFFmpeg(t)
	dir := t.TempDir()
	mp4 := makeTestMP4(t, dir, "probe.mp4", "64x64")
	gifBytes := makeTestGIF(t, 8, 8, 2)

	// Fill all slots in the probe/poster pool; GIF conversion must still run.
	for range cap(defaultRunner.slots) {
		defaultRunner.slots <- struct{}{}
	}
	releaseDefault := func() {
		for range cap(defaultRunner.slots) {
			<-defaultRunner.slots
		}
	}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	out, err := TranscodeGIFToMP4(ctx, GIFTranscodeRequest{
		Input:         bytes.NewReader(gifBytes),
		MaxInputBytes: 1 << 20,
		MaxWidth:      64,
		MaxHeight:     64,
		MaxFrames:     100,
		MaxDuration:   time.Minute,
		Limits:        Limits{MaxPixels: DefaultGIFMaxPixels, MaxOutputBytes: 1 << 20, Timeout: 5 * time.Second},
	})
	releaseDefault()
	if out != nil {
		_ = out.Close()
	}
	require.NoError(t, err, "GIF transcoding must have its own slot separate from defaultRunner")

	// Fill the GIF slot; probes must not wait behind GIF conversion.
	gifRunner.slots <- struct{}{}
	t.Cleanup(func() { <-gifRunner.slots })
	probeOut, err := Probe(t.Context(), ProbeRequest{
		InputPath: mp4,
		Entries:   "format=format_name",
		Limits:    Limits{MaxPixels: DefaultProbeMaxPixels, MaxOutputBytes: 64 * 1024, Timeout: 5 * time.Second},
	})
	require.NoError(t, err)
	require.Contains(t, string(probeOut), "mp4")
}

func TestWithSlotReusesHeldSlotWithoutDeadlock(t *testing.T) {
	requireFFmpeg(t)
	dir := t.TempDir()
	mp4 := makeTestMP4(t, dir, "slot.mp4", "64x64")

	// Leave only one slot free on defaultRunner so nested Probe would deadlock
	// if it tried to acquire a second slot.
	defaultRunner.slots <- struct{}{}
	t.Cleanup(func() { <-defaultRunner.slots })

	err := WithSlot(t.Context(), func(slotCtx context.Context) error {
		out, probeErr := Probe(slotCtx, ProbeRequest{
			InputPath: mp4,
			Entries:   "format=format_name",
			Limits:    Limits{MaxPixels: DefaultProbeMaxPixels, MaxOutputBytes: 64 * 1024, Timeout: 5 * time.Second},
		})
		if probeErr != nil {
			return probeErr
		}
		require.Contains(t, string(out), "mp4")
		return nil
	})
	require.NoError(t, err)
}

func TestRunTimeoutKillsHangingChild(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("unix timeout test")
	}
	if _, err := exec.LookPath("sh"); err != nil {
		t.Skip("sh not installed")
	}
	r := &runner{slots: make(chan struct{}, 1), memoryLimitBytes: defaultMemoryLimitBytes}
	start := time.Now()
	_, err := r.runCapture(
		t.Context(),
		"test-timeout",
		"sh",
		[]string{"-c", "exec sleep 30"},
		Limits{MaxPixels: 1, MaxOutputBytes: 1024, Timeout: 150 * time.Millisecond},
	)
	require.ErrorIs(t, err, context.DeadlineExceeded)
	require.Less(t, time.Since(start), 3*time.Second)
}

func TestProtocolWhitelistBlocksHTTPInput(t *testing.T) {
	requireFFmpeg(t)
	dir := t.TempDir()
	mp4 := makeTestMP4(t, dir, "served.mp4", "64x64")
	mp4Bytes, err := os.ReadFile(mp4)
	require.NoError(t, err)

	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits.Add(1)
		w.Header().Set("Content-Type", "video/mp4")
		_, _ = w.Write(mp4Bytes)
	}))
	defer srv.Close()

	url := srv.URL + "/clip.mp4"
	limits := Limits{MaxPixels: DefaultMaxPixels, MaxOutputBytes: 1 << 20, Timeout: 5 * time.Second}

	probeArgs := append(ffprobeBaseArgs(DefaultMaxPixels), "-show_entries", "format=format_name", "-of", "json", url)
	_, err = defaultRunner.runCapture(t.Context(), "ffprobe", "ffprobe", probeArgs, limits)
	require.Error(t, err, "ffprobe must reject http input via -protocol_whitelist")
	require.Zero(t, hits.Load(), "ffprobe must not contact HTTP server")

	frameArgs := buildExtractFrameArgs(url, FrameRequest{MaxWidth: 64, MaxHeight: 64, Limits: limits})
	_, err = defaultRunner.runCapture(t.Context(), "ffmpeg", "ffmpeg", frameArgs, limits)
	require.Error(t, err, "ffmpeg must reject http input via -protocol_whitelist")
	require.Zero(t, hits.Load(), "ffmpeg must not contact HTTP server")
}
