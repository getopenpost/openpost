package mediaanalysis

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"strconv"
	"strings"
	"time"

	"github.com/openpost/backend/internal/mediatools"
	"github.com/openpost/backend/internal/textutil"
)

const (
	AnalysisStatusPending = "pending"
	AnalysisStatusReady   = "ready"
	AnalysisStatusFailed  = "failed"

	// DefaultMaxPosterPixels skips poster decoding above 8K (7680x4320).
	DefaultMaxPosterPixels int64 = mediatools.DefaultMaxPixels

	defaultMaxPosterBytes int64 = 2 << 20
	defaultMaxProbeBytes  int64 = 1 << 20
	defaultMaxPacketBytes int64 = 32 << 20
	defaultProbeTimeout         = 10 * time.Second
	defaultPosterTimeout        = 30 * time.Second
	posterMaxDimension          = 1280
)

type Input struct {
	Filename string
	MIMEType string
	Content  []byte
}

type Result struct {
	Width           int
	Height          int
	DurationMS      int64
	FrameRate       float64
	ContainerFormat string
	VideoCodec      string
	VideoProfile    string
	AudioCodec      string
	PixelFormat     string
	ColorSpace      string
	BitRate         int64
	Rotation        int
	AudioChannels   int
	PosterMIMEType  string
	PosterContent   []byte
	AnalysisStatus  string
	AnalysisError   string
	DominantType    string
	AspectRatio     string
	ThumbnailObject string
}

// IsTimeBased reports whether uploaded media needs stream metadata analysis.
func IsTimeBased(mimeType string) bool {
	return strings.HasPrefix(mimeType, "video/") || strings.HasPrefix(mimeType, "audio/")
}

type Analyzer interface {
	Analyze(context.Context, Input) (Result, error)
}

type DisabledAnalyzer struct{}

func (DisabledAnalyzer) Analyze(_ context.Context, input Input) (Result, error) {
	return DisabledAnalyzer{}.AnalyzeFallback(input.MIMEType), nil
}

func (DisabledAnalyzer) AnalyzeFallback(mimeType string) Result {
	dominant := "other"
	if strings.HasPrefix(mimeType, "video/") {
		dominant = "video"
	}
	return Result{
		AnalysisStatus: AnalysisStatusPending,
		AnalysisError:  "media analyzer is not configured",
		DominantType:   dominant,
	}
}

type FFmpegAnalyzer struct{}

type probeStream struct {
	CodecType         string `json:"codec_type"`
	CodecName         string `json:"codec_name"`
	Profile           string `json:"profile"`
	PixelFormat       string `json:"pix_fmt"`
	Width             int    `json:"width"`
	Height            int    `json:"height"`
	SampleAspectRatio string `json:"sample_aspect_ratio"`
	AvgFrameRate      string `json:"avg_frame_rate"`
	Duration          string `json:"duration"`
	BitRate           string `json:"bit_rate"`
	Channels          int    `json:"channels"`
	ColorSpace        string `json:"color_space"`
	ColorTransfer     string `json:"color_transfer"`
	ColorPrimaries    string `json:"color_primaries"`
	Tags              struct {
		Rotate string `json:"rotate"`
	} `json:"tags"`
	SideData []struct {
		Rotation int `json:"rotation"`
	} `json:"side_data_list"`
}

type probeOutput struct {
	Streams []probeStream `json:"streams"`
	Format  struct {
		FormatName string `json:"format_name"`
		Duration   string `json:"duration"`
		BitRate    string `json:"bit_rate"`
	} `json:"format"`
}

func (a FFmpegAnalyzer) Analyze(ctx context.Context, input Input) (Result, error) {
	if input.Filename == "" {
		return Result{AnalysisStatus: AnalysisStatusFailed, AnalysisError: "filename is required"}, errors.New("filename is required")
	}
	probe, err := a.probe(ctx, input.Filename)
	if err != nil {
		return failedVideoResult(err), err
	}
	video, audio := primaryStreams(probe.Streams)
	primary, selector := video, "v:0"
	if primary == nil {
		primary, selector = audio, "a:0"
	}
	if primary != nil && parsePositiveFloat(primary.Duration) <= 0 && parsePositiveFloat(probe.Format.Duration) <= 0 {
		duration, durationErr := a.recordingDuration(ctx, input.Filename, selector, parseFrameRate(primary.AvgFrameRate))
		if durationErr != nil {
			return failedVideoResult(durationErr), durationErr
		}
		primary.Duration = strconv.FormatFloat(duration, 'f', -1, 64)
	}
	result, durationSeconds, err := resultFromProbe(probe)
	if err != nil {
		return failedVideoResult(err), err
	}
	if result.DominantType == "audio" {
		return result, nil
	}
	if shouldRenderPoster(video, result) {
		if poster, posterErr := a.renderPoster(ctx, input.Filename, durationSeconds); posterErr == nil {
			result.PosterMIMEType = "image/jpeg"
			result.PosterContent = poster
		}
	}
	return result, nil
}

func shouldRenderPoster(video *probeStream, result Result) bool {
	return video != nil &&
		mediatools.WithinPixelLimit(video.Width, video.Height, DefaultMaxPosterPixels) &&
		mediatools.WithinPixelLimit(result.Width, result.Height, DefaultMaxPosterPixels)
}

// Streaming WebM recordings omit duration metadata. Read packet timestamps without
// decoding frames or retaining a recording-sized packet list in memory.
func (a FFmpegAnalyzer) recordingDuration(ctx context.Context, filename, selector string, frameRate float64) (float64, error) {
	var duration float64
	err := mediatools.ProbePackets(ctx, mediatools.PacketProbeRequest{
		InputPath: filename,
		Selector:  selector,
		Limits: mediatools.Limits{
			MaxPixels:      mediatools.DefaultProbeMaxPixels,
			MaxOutputBytes: defaultMaxPacketBytes,
			Timeout:        defaultProbeTimeout,
		},
	}, func(packets io.Reader) error {
		var parseErr error
		duration, parseErr = packetDuration(packets, frameRate)
		return parseErr
	})
	if err != nil {
		return 0, err
	}
	return duration, nil
}

func packetDuration(packets io.Reader, frameRate float64) (float64, error) {
	var first, end float64
	found := false
	scanner := bufio.NewScanner(packets)
	for scanner.Scan() {
		fields := strings.Split(scanner.Text(), ",")
		if len(fields) < 2 {
			continue
		}
		start, err := strconv.ParseFloat(fields[0], 64)
		if err != nil {
			continue
		}
		duration := parsePositiveFloat(fields[1])
		if duration <= 0 && frameRate > 0 {
			duration = 1 / frameRate
		}
		if !found || start < first {
			first = start
		}
		if !found || start+duration > end {
			end = start + duration
		}
		found = true
	}
	if err := scanner.Err(); err != nil {
		return 0, err
	}
	if !found || end <= first {
		return 0, errors.New("video duration is unavailable")
	}
	return end - first, nil
}

func (a FFmpegAnalyzer) probe(ctx context.Context, filename string) (probeOutput, error) {
	output, err := mediatools.Probe(ctx, mediatools.ProbeRequest{
		InputPath: filename,
		Entries:   "format=format_name,duration,bit_rate:stream=codec_type,codec_name,profile,pix_fmt,width,height,sample_aspect_ratio,avg_frame_rate,duration,bit_rate,channels,color_space,color_transfer,color_primaries:stream_tags=rotate:stream_side_data=rotation",
		Limits: mediatools.Limits{
			MaxPixels:      mediatools.DefaultProbeMaxPixels,
			MaxOutputBytes: defaultMaxProbeBytes,
			Timeout:        defaultProbeTimeout,
		},
	})
	if err != nil {
		return probeOutput{}, err
	}
	var probe probeOutput
	if err := json.Unmarshal(output, &probe); err != nil {
		return probeOutput{}, err
	}
	return probe, nil
}

func resultFromProbe(probe probeOutput) (Result, float64, error) {
	videoStream, audioStream := primaryStreams(probe.Streams)
	primary := videoStream
	if primary == nil {
		primary = audioStream
	}
	if primary == nil {
		return Result{}, 0, errors.New("no video or audio stream found")
	}
	durationSeconds := parsePositiveFloat(primary.Duration)
	if durationSeconds <= 0 {
		durationSeconds = parsePositiveFloat(probe.Format.Duration)
	}
	if durationSeconds <= 0 {
		return Result{}, 0, errors.New("video duration is unavailable")
	}
	if videoStream == nil {
		return Result{
			DurationMS:      int64(durationSeconds * 1000),
			ContainerFormat: strings.Split(probe.Format.FormatName, ",")[0],
			AudioCodec:      audioStream.CodecName,
			AudioChannels:   audioStream.Channels,
			BitRate:         parsePositiveInt64(textutil.FirstNonEmpty(audioStream.BitRate, probe.Format.BitRate)),
			AnalysisStatus:  AnalysisStatusReady,
			DominantType:    "audio",
		}, durationSeconds, nil
	}
	audioCodec, audioChannels := "", 0
	if audioStream != nil {
		audioCodec, audioChannels = audioStream.CodecName, audioStream.Channels
	}
	width, height := displayDimensions(videoStream)
	result := Result{
		Width:           width,
		Height:          height,
		DurationMS:      int64(durationSeconds * 1000),
		FrameRate:       parseFrameRate(videoStream.AvgFrameRate),
		ContainerFormat: strings.Split(probe.Format.FormatName, ",")[0],
		VideoCodec:      videoStream.CodecName,
		VideoProfile:    videoStream.Profile,
		AudioCodec:      audioCodec,
		PixelFormat:     videoStream.PixelFormat,
		ColorSpace:      textutil.FirstNonEmpty(videoStream.ColorSpace, videoStream.ColorPrimaries, videoStream.ColorTransfer),
		BitRate:         parsePositiveInt64(textutil.FirstNonEmpty(videoStream.BitRate, probe.Format.BitRate)),
		Rotation:        streamRotation(videoStream.Tags.Rotate, videoStream.SideData),
		AudioChannels:   audioChannels,
		AnalysisStatus:  AnalysisStatusReady,
		DominantType:    "video",
		AspectRatio:     aspectRatio(width, height),
	}
	return result, durationSeconds, nil
}

func primaryStreams(streams []probeStream) (*probeStream, *probeStream) {
	var videoStream, audioStream *probeStream
	for i := range streams {
		stream := &streams[i]
		switch stream.CodecType {
		case "video":
			if videoStream == nil {
				videoStream = stream
			}
		case "audio":
			if audioStream == nil {
				audioStream = stream
			}
		}
	}
	return videoStream, audioStream
}

// displayDimensions reports square-pixel geometry after rotation. The scaled
// dimension rounds to whole pixels, with at most half a pixel of error;
// ratios of very narrow streams can remain approximate.
func displayDimensions(videoStream *probeStream) (int, int) {
	width, height := videoStream.Width, videoStream.Height
	// Sample aspect ratio describes pixel width relative to pixel height.
	// Normalize to square pixels before applying the display rotation.
	if parts := strings.Split(videoStream.SampleAspectRatio, ":"); len(parts) == 2 && width > 0 {
		numerator, numeratorErr := strconv.ParseUint(parts[0], 10, 32)
		denominator, denominatorErr := strconv.ParseUint(parts[1], 10, 32)
		if numeratorErr == nil && denominatorErr == nil && numerator > 0 && denominator > 0 {
			scaledWidth := float64(width) * float64(numerator) / float64(denominator)
			if scaledWidth < 1 {
				// Keep whole-pixel dimensions for very narrow streams by
				// expanding height instead of rounding a fractional width.
				displayHeight := math.Round(float64(height) * float64(denominator) / float64(numerator))
				if displayHeight >= 1 && displayHeight < float64(int(^uint(0)>>1)) {
					height = int(displayHeight)
				}
			} else if displayWidth := math.Round(scaledWidth); displayWidth < float64(int(^uint(0)>>1)) {
				width = int(displayWidth)
			}
		}
	}
	rotation := streamRotation(videoStream.Tags.Rotate, videoStream.SideData)
	if rotation == 90 || rotation == 270 {
		width, height = height, width
	}
	return width, height
}

func failedVideoResult(err error) Result {
	return Result{AnalysisStatus: AnalysisStatusFailed, AnalysisError: err.Error(), DominantType: "video"}
}

func (a FFmpegAnalyzer) renderPoster(ctx context.Context, filename string, durationSeconds float64) ([]byte, error) {
	timestamp := durationSeconds * 0.1
	if timestamp > 5 {
		timestamp = 5
	}
	if timestamp < 0.05 {
		timestamp = 0.05
	}
	poster, err := mediatools.ExtractFrame(ctx, mediatools.FrameRequest{
		InputPath:   filename,
		SeekSeconds: timestamp,
		MaxWidth:    posterMaxDimension,
		MaxHeight:   posterMaxDimension,
		Limits: mediatools.Limits{
			MaxPixels:      DefaultMaxPosterPixels,
			MaxOutputBytes: defaultMaxPosterBytes,
			Timeout:        defaultPosterTimeout,
		},
	})
	if err != nil {
		return nil, err
	}
	if len(poster) == 0 {
		return nil, errors.New("poster generation returned no image")
	}
	return poster, nil
}

func parsePositiveFloat(value string) float64 {
	number, _ := strconv.ParseFloat(strings.TrimSpace(value), 64)
	if number < 0 {
		return 0
	}
	return number
}

func parsePositiveInt64(value string) int64 {
	number, _ := strconv.ParseInt(strings.TrimSpace(value), 10, 64)
	if number < 0 {
		return 0
	}
	return number
}

func streamRotation(tagsRotation string, sideData []struct {
	Rotation int `json:"rotation"`
}) int {
	rotation, _ := strconv.Atoi(strings.TrimSpace(tagsRotation))
	for _, side := range sideData {
		if side.Rotation != 0 {
			rotation = side.Rotation
			break
		}
	}
	rotation %= 360
	if rotation < 0 {
		rotation += 360
	}
	switch {
	case rotation >= 45 && rotation < 135:
		return 90
	case rotation >= 135 && rotation < 225:
		return 180
	case rotation >= 225 && rotation < 315:
		return 270
	default:
		return 0
	}
}

func parseFrameRate(value string) float64 {
	parts := strings.Split(value, "/")
	if len(parts) == 2 {
		numerator, _ := strconv.ParseFloat(parts[0], 64)
		denominator, _ := strconv.ParseFloat(parts[1], 64)
		if denominator != 0 {
			return numerator / denominator
		}
	}
	rate, _ := strconv.ParseFloat(value, 64)
	return rate
}

func aspectRatio(width, height int) string {
	if width <= 0 || height <= 0 {
		return ""
	}
	gcd := greatestCommonDivisor(width, height)
	return fmt.Sprintf("%d:%d", width/gcd, height/gcd)
}

func greatestCommonDivisor(a, b int) int {
	for b != 0 {
		a, b = b, a%b
	}
	if a < 0 {
		return -a
	}
	return a
}
