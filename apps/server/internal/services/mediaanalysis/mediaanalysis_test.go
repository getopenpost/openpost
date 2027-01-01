package mediaanalysis

import (
	"bytes"
	"context"
	"image"
	_ "image/jpeg"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func TestAnalyzeRejectsConcatPlaylistDisguisedAsVideo(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	dir := t.TempDir()
	target := filepath.Join(dir, "target.mp4")
	output, err := exec.CommandContext(ctx, "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=blue:s=64x64:r=5", "-t", "1", "-c:v", "libx264", target).CombinedOutput()
	if err != nil {
		t.Fatalf("create target video: %v: %s", err, output)
	}
	playlist := filepath.Join(dir, "playlist.mp4")
	if err := os.WriteFile(playlist, []byte("ffconcat version 1.0\nfile target.mp4\n"), 0o600); err != nil {
		t.Fatalf("write playlist: %v", err)
	}
	result, err := (FFmpegAnalyzer{}).Analyze(ctx, Input{Filename: playlist, MIMEType: "video/mp4"})
	if err == nil {
		t.Fatalf("expected playlist disguised as video to be rejected, got ready result %dx%d format=%q poster=%d bytes", result.Width, result.Height, result.ContainerFormat, len(result.PosterContent))
	}
}

func TestAnalyzeStreamingMicrophoneWebM(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "microphone.webm")
	output, err := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-t", "1", "-c:a", "libopus", "-live", "1", filename).CombinedOutput()
	if err != nil {
		t.Fatalf("create recording: %v: %s", err, output)
	}
	result, err := (FFmpegAnalyzer{}).Analyze(t.Context(), Input{Filename: filename, MIMEType: "video/webm"})
	if err != nil {
		t.Fatalf("analyze microphone recording: %v", err)
	}
	if result.DominantType != "audio" || result.AudioCodec != "opus" || result.AudioChannels != 1 || result.DurationMS < 980 || result.DurationMS > 1040 || len(result.PosterContent) != 0 {
		t.Fatalf("microphone metadata: %+v", result)
	}
}

func TestShouldRenderPosterEnforces8KLimit(t *testing.T) {
	for _, tc := range []struct {
		name   string
		video  *probeStream
		result Result
		want   bool
	}{
		{"4k", &probeStream{Width: 3840, Height: 2160}, Result{Width: 3840, Height: 2160}, true},
		{"exact 8k", &probeStream{Width: 7680, Height: 4320}, Result{Width: 7680, Height: 4320}, true},
		{"above 8k encoded", &probeStream{Width: 7681, Height: 4320}, Result{Width: 7681, Height: 4320}, false},
		{"above 8k display", &probeStream{Width: 4000, Height: 4000}, Result{Width: 8000, Height: 4500}, false},
		{"overflow", &probeStream{Width: 1 << 30, Height: 1 << 30}, Result{Width: 1 << 30, Height: 1 << 30}, false},
		{"missing stream", nil, Result{Width: 1920, Height: 1080}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := shouldRenderPoster(tc.video, tc.result); got != tc.want {
				t.Fatalf("shouldRenderPoster = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestAnalyzeProducesJPEGPosterForStandardVideo(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	filename := filepath.Join(t.TempDir(), "clip.mp4")
	output, err := exec.CommandContext(ctx, "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=blue:s=160x90:r=5", "-t", "1", "-c:v", "libx264", filename).CombinedOutput()
	if err != nil {
		t.Fatalf("create clip: %v: %s", err, output)
	}
	res, err := (FFmpegAnalyzer{}).Analyze(ctx, Input{Filename: filename, MIMEType: "video/mp4"})
	if err != nil {
		t.Fatalf("analyze video: %v", err)
	}
	if res.PosterMIMEType != "image/jpeg" || len(res.PosterContent) == 0 {
		t.Fatalf("expected JPEG poster, got mime=%q len=%d", res.PosterMIMEType, len(res.PosterContent))
	}
	if _, format, decodeErr := image.DecodeConfig(bytes.NewReader(res.PosterContent)); decodeErr != nil || format != "jpeg" {
		t.Fatalf("decoded poster format=%q err=%v", format, decodeErr)
	}
}

func TestAnalyzeAnamorphicVideoDisplayDimensions(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	filename := filepath.Join(t.TempDir(), "anamorphic.mp4")
	// PAL 4:3 video stores 720x576 samples, with each pixel 16:15 as wide
	// as it is tall. Its square-pixel display dimensions are 768x576.
	output, err := exec.CommandContext(ctx, "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=blue:s=720x576:r=25", "-vf", "setsar=16/15", "-t", "1", "-c:v", "libx264", filename).CombinedOutput()
	if err != nil {
		t.Fatalf("create anamorphic video: %v: %s", err, output)
	}
	rotated := filepath.Join(t.TempDir(), "rotated.mp4")
	output, err = exec.CommandContext(ctx, "ffmpeg", "-v", "error", "-display_rotation:v:0", "90", "-i", filename, "-c", "copy", rotated).CombinedOutput()
	if err != nil {
		t.Fatalf("rotate anamorphic video: %v: %s", err, output)
	}
	for _, tc := range []struct {
		name          string
		filename      string
		width, height int
		aspect        string
	}{
		{"landscape", filename, 768, 576, "4:3"},
		{"rotated portrait", rotated, 576, 768, "3:4"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			result, err := (FFmpegAnalyzer{}).Analyze(ctx, Input{Filename: tc.filename, MIMEType: "video/mp4"})
			if err != nil {
				t.Fatalf("analyze anamorphic video: %v", err)
			}
			if result.Width != tc.width || result.Height != tc.height || result.AspectRatio != tc.aspect {
				t.Fatalf("display geometry = %dx%d (%s), want %dx%d (%s)", result.Width, result.Height, result.AspectRatio, tc.width, tc.height, tc.aspect)
			}
		})
	}
}

func TestDisplayDimensionsWithUnknownOrInvalidSampleAspectRatio(t *testing.T) {
	for _, ratio := range []string{"", "N/A", "0:1", "1:0", "-1:1", "1:2:3", "invalid:1", "1:4294967296", "4294967295:1"} {
		t.Run(ratio, func(t *testing.T) {
			stream := probeStream{Width: 720, Height: 576, SampleAspectRatio: ratio}
			// An excessive but parseable ratio must not overflow int conversion.
			if ratio == "4294967295:1" {
				stream.Width = int(^uint(0) >> 1)
			}
			width, height := displayDimensions(&stream)
			if width != stream.Width || height != stream.Height {
				t.Fatalf("display dimensions = %dx%d, want encoded %dx%d", width, height, stream.Width, stream.Height)
			}
		})
	}
}
