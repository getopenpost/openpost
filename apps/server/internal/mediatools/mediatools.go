// Package mediatools is the single owner for invoking ffmpeg and ffprobe across
// the server. Every call states explicit pixel, output, and timeout limits,
// shares a process-wide concurrency pool, restricts inputs to single local
// files, bounds stdout and stderr, kills the child process group on
// cancellation, and caps child virtual memory on Linux.
package mediatools

import (
	"context"
	"errors"
	"fmt"
	"image/gif"
	"io"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	// DefaultMaxPixels is an 8K ceiling (7680x4320) for decoding frames.
	DefaultMaxPixels int64 = 7680 * 4320
	// DefaultProbeMaxPixels bounds ffprobe inspection (64 MP).
	DefaultProbeMaxPixels int64 = 64 * 1024 * 1024
	// DefaultGIFMaxPixels caps an uploaded GIF canvas area (4096x4096).
	DefaultGIFMaxPixels int64 = 4096 * 4096

	// Single-file audio/video demuxers only (no concat, hls, dash, image2).
	defaultMediaFormatWhitelist = "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,ogg,mp3,wav,flac,aac,aiff,caf,avi,flv,mpegts,mpeg,asf"
	gifOutputHeadroomBytes      = 1 << 20
)

var (
	// ErrInvalidLimits indicates missing or non-positive mandatory limits.
	ErrInvalidLimits = errors.New("mediatools: invalid resource limits")
	// ErrOutputTooLarge indicates that child output exceeded MaxOutputBytes.
	ErrOutputTooLarge = errors.New("mediatools: output exceeded size limit")
	// ErrInputTooLarge indicates that staged input exceeded MaxInputBytes.
	ErrInputTooLarge = errors.New("mediatools: input exceeded size limit")
	// ErrPixelsExceeded indicates that media dimensions exceeded MaxPixels.
	ErrPixelsExceeded = errors.New("mediatools: frame pixels exceeded limit")

	streamSelectorPattern = regexp.MustCompile(`^[va]:[0-9]+$`)
)

// Limits bounds a single ffmpeg or ffprobe run. Every field must be positive.
type Limits struct {
	MaxPixels      int64
	MaxOutputBytes int64
	Timeout        time.Duration
}

// ProbeRequest describes a bounded ffprobe JSON metadata read on a local file.
type ProbeRequest struct {
	InputPath, Entries string
	Limits             Limits
}

// PacketProbeRequest describes a bounded streaming ffprobe packet timestamp read.
type PacketProbeRequest struct {
	InputPath, Selector string
	Limits              Limits
}

// FrameRequest describes a bounded single-frame JPEG extraction.
type FrameRequest struct {
	InputPath           string
	SeekSeconds         float64
	MaxWidth, MaxHeight int
	Quality             int
	Limits              Limits
}

// GIFTranscodeRequest describes a bounded GIF-to-MP4 transcode streamed to disk.
type GIFTranscodeRequest struct {
	Input               io.Reader
	MaxInputBytes       int64
	MaxWidth, MaxHeight int
	Limits              Limits
}

// OutputFile holds a transcoded temporary file; callers must call Close.
type OutputFile struct {
	path, cleanupDir string
	size             int64
	closeOnce        sync.Once
	closeErr         error
}

// Size returns the verified byte length of the output file.
func (f *OutputFile) Size() int64 { return f.size }

// OpenReaderAt opens a fresh reader positioned at offset bytes into the file.
func (f *OutputFile) OpenReaderAt(offset int64) (io.ReadCloser, error) {
	if offset < 0 {
		return nil, errors.New("mediatools: negative read offset")
	}
	file, err := os.Open(f.path)
	if err != nil {
		return nil, err
	}
	if offset > 0 {
		if _, err := file.Seek(offset, io.SeekStart); err != nil {
			_ = file.Close()
			return nil, err
		}
	}
	return file, nil
}

// Close removes the output file and its temporary directory.
func (f *OutputFile) Close() error {
	if f == nil {
		return nil
	}
	f.closeOnce.Do(func() {
		if f.cleanupDir != "" {
			f.closeErr = os.RemoveAll(f.cleanupDir)
		}
	})
	return f.closeErr
}

// Probe reads bounded JSON metadata from a single local media file.
func Probe(ctx context.Context, req ProbeRequest) ([]byte, error) {
	entries := strings.TrimSpace(req.Entries)
	if !limitsValid(req.Limits) || entries == "" {
		return nil, ErrInvalidLimits
	}
	inputPath, err := validateInputFile(req.InputPath)
	if err != nil {
		return nil, err
	}
	args := append(ffprobeBaseArgs(req.Limits.MaxPixels), "-show_entries", entries, "-of", "json", inputPath)
	return defaultRunner.runCapture(ctx, "ffprobe", "ffprobe", args, req.Limits)
}

// ProbePackets streams packet timestamp CSV lines from a single local media file.
func ProbePackets(ctx context.Context, req PacketProbeRequest, consume func(io.Reader) error) error {
	selector := strings.TrimSpace(req.Selector)
	if !limitsValid(req.Limits) || consume == nil || !streamSelectorPattern.MatchString(selector) {
		return ErrInvalidLimits
	}
	inputPath, err := validateInputFile(req.InputPath)
	if err != nil {
		return err
	}
	args := append(ffprobeBaseArgs(req.Limits.MaxPixels), "-select_streams", selector, "-show_entries", "packet=pts_time,duration_time", "-of", "csv=p=0", inputPath)
	return defaultRunner.runStream(ctx, "ffprobe", "ffprobe", args, req.Limits, consume)
}

// ExtractFrame decodes and scales one frame from a local video file into JPEG bytes.
func ExtractFrame(ctx context.Context, req FrameRequest) ([]byte, error) {
	if !limitsValid(req.Limits) || req.MaxWidth <= 0 || req.MaxHeight <= 0 || req.SeekSeconds < 0 {
		return nil, ErrInvalidLimits
	}
	inputPath, err := validateInputFile(req.InputPath)
	if err != nil {
		return nil, err
	}
	return defaultRunner.runCapture(ctx, "ffmpeg", "ffmpeg", buildExtractFrameArgs(inputPath, req), req.Limits)
}

func buildExtractFrameArgs(inputPath string, req FrameRequest) []string {
	scale := fmt.Sprintf("scale=min(%d\\,iw):min(%d\\,ih):force_original_aspect_ratio=decrease", req.MaxWidth, req.MaxHeight)
	args := []string{
		"-hide_banner", "-loglevel", "error",
		"-protocol_whitelist", "file", "-format_whitelist", defaultMediaFormatWhitelist,
		"-probesize", "10M", "-analyzeduration", "10000000",
		"-max_pixels", strconv.FormatInt(req.Limits.MaxPixels, 10), "-threads", "1",
	}
	if req.SeekSeconds > 0 {
		args = append(args, "-ss", strconv.FormatFloat(req.SeekSeconds, 'f', 3, 64))
	}
	args = append(args, "-i", inputPath, "-an", "-sn", "-dn", "-frames:v", "1", "-vf", scale)
	if req.Quality > 0 {
		args = append(args, "-q:v", strconv.Itoa(req.Quality))
	}
	return append(args, "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1")
}

// TranscodeGIFToMP4 stages a GIF to disk, validates its header and pixel area,
// transcodes it to a silent H.264/yuv420p MP4, and returns a streaming file
// handle. Outputs exceeding MaxOutputBytes are refused rather than truncated.
func TranscodeGIFToMP4(ctx context.Context, req GIFTranscodeRequest) (*OutputFile, error) {
	if !limitsValid(req.Limits) || req.Input == nil || req.MaxInputBytes <= 0 || req.MaxWidth <= 0 || req.MaxHeight <= 0 {
		return nil, ErrInvalidLimits
	}
	tmpDir, err := os.MkdirTemp("", "openpost-mediatools-gif-*")
	if err != nil {
		return nil, fmt.Errorf("create gif temp directory: %w", err)
	}
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.RemoveAll(tmpDir)
		}
	}()

	inputPath := filepath.Join(tmpDir, "input.gif")
	if err := stageGIFInput(inputPath, req.Input, req.MaxInputBytes, req.Limits.MaxPixels); err != nil {
		return nil, err
	}
	outputPath := filepath.Join(tmpDir, "output.mp4")
	runLimits := Limits{MaxPixels: req.Limits.MaxPixels, MaxOutputBytes: 4096, Timeout: req.Limits.Timeout}
	if _, err := defaultRunner.runCapture(ctx, "ffmpeg", "ffmpeg", buildGIFTranscodeArgs(inputPath, outputPath, req), runLimits); err != nil {
		return nil, err
	}
	_ = os.Remove(inputPath)

	info, err := os.Stat(outputPath)
	if err != nil {
		return nil, fmt.Errorf("stat converted mp4: %w", err)
	}
	if info.Size() == 0 {
		return nil, errors.New("mediatools: gif conversion produced empty output")
	}
	if info.Size() > req.Limits.MaxOutputBytes {
		return nil, fmt.Errorf("%w: converted mp4 is %d bytes (limit %d)", ErrOutputTooLarge, info.Size(), req.Limits.MaxOutputBytes)
	}
	cleanup = false
	return &OutputFile{path: outputPath, size: info.Size(), cleanupDir: tmpDir}, nil
}

func stageGIFInput(inputPath string, input io.Reader, maxInputBytes, maxPixels int64) error {
	file, err := os.OpenFile(inputPath, os.O_CREATE|os.O_RDWR|os.O_EXCL, 0o600)
	if err != nil {
		return fmt.Errorf("create staged gif: %w", err)
	}
	defer func() { _ = file.Close() }()

	written, err := io.Copy(file, io.LimitReader(input, maxInputBytes+1))
	if err != nil {
		return fmt.Errorf("read gif input: %w", err)
	}
	if written == 0 {
		return errors.New("mediatools: gif input is empty")
	}
	if written > maxInputBytes {
		return fmt.Errorf("%w: gif exceeds %d bytes", ErrInputTooLarge, maxInputBytes)
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return fmt.Errorf("rewind staged gif: %w", err)
	}
	cfg, err := gif.DecodeConfig(file)
	if err != nil {
		return fmt.Errorf("invalid gif header: %w", err)
	}
	if !WithinPixelLimit(cfg.Width, cfg.Height, maxPixels) {
		return fmt.Errorf("%w: gif dimensions %dx%d exceed %d pixels", ErrPixelsExceeded, cfg.Width, cfg.Height, maxPixels)
	}
	return file.Close()
}

func buildGIFTranscodeArgs(inputPath, outputPath string, req GIFTranscodeRequest) []string {
	scale := fmt.Sprintf("scale=min(%d\\,iw):min(%d\\,ih):force_original_aspect_ratio=decrease,pad=ceil(iw/2)*2:ceil(ih/2)*2", req.MaxWidth, req.MaxHeight)
	// Stop ffmpeg above MaxOutputBytes so huge outputs cannot fill disk while
	// ensuring any run that trips -fs exceeds MaxOutputBytes and is rejected.
	fsLimit := int64(math.MaxInt64)
	if req.Limits.MaxOutputBytes <= math.MaxInt64-gifOutputHeadroomBytes {
		fsLimit = req.Limits.MaxOutputBytes + gifOutputHeadroomBytes
	}
	return []string{
		"-hide_banner", "-loglevel", "error",
		"-protocol_whitelist", "file", "-format_whitelist", "gif", "-f", "gif",
		"-max_pixels", strconv.FormatInt(req.Limits.MaxPixels, 10),
		"-threads", "2", "-i", inputPath, "-threads", "2",
		"-movflags", "+faststart", "-pix_fmt", "yuv420p", "-vf", scale,
		"-c:v", "libx264", "-preset", "veryfast", "-x264-params", "rc-lookahead=10:ref=1:bframes=0",
		"-an", "-sn", "-dn", "-fs", strconv.FormatInt(fsLimit, 10), "-y", outputPath,
	}
}

func ffprobeBaseArgs(maxPixels int64) []string {
	return []string{
		"-v", "error", "-protocol_whitelist", "file", "-format_whitelist", defaultMediaFormatWhitelist,
		"-probesize", "10M", "-analyzeduration", "10000000", "-max_pixels", strconv.FormatInt(maxPixels, 10),
	}
}

// WithinPixelLimit reports whether width and height are positive and their
// product does not exceed maxPixels without overflowing int64.
func WithinPixelLimit(width, height int, maxPixels int64) bool {
	return width > 0 && height > 0 && maxPixels > 0 && int64(width) <= maxPixels/int64(height)
}

func limitsValid(l Limits) bool {
	return l.MaxPixels > 0 && l.MaxOutputBytes > 0 && l.Timeout > 0
}

func validateInputFile(path string) (string, error) {
	trimmed := strings.TrimSpace(path)
	if trimmed == "" {
		return "", errors.New("mediatools: input path is required")
	}
	absPath, err := filepath.Abs(trimmed)
	if err != nil {
		return "", fmt.Errorf("resolve input path: %w", err)
	}
	if strings.HasPrefix(absPath, "-") {
		return "", errors.New("mediatools: input path cannot start with '-'")
	}
	info, err := os.Stat(absPath)
	if err != nil {
		return "", fmt.Errorf("stat input file: %w", err)
	}
	if !info.Mode().IsRegular() {
		return "", errors.New("mediatools: input must be a regular file")
	}
	return absPath, nil
}
