package ai

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/openpost/backend/internal/mediatools"
	"github.com/stretchr/testify/require"
)

func generateTestMP4(t *testing.T, durationSeconds int) []byte {
	t.Helper()
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("ffmpeg not installed")
	}
	path := filepath.Join(t.TempDir(), "sample.mp4")
	out, err := exec.CommandContext(
		t.Context(),
		"ffmpeg",
		"-hide_banner", "-loglevel", "error",
		"-f", "lavfi", "-i", fmt.Sprintf("testsrc=duration=%d:size=320x180:rate=5", durationSeconds),
		"-c:v", "libx264", "-pix_fmt", "yuv420p",
		"-movflags", "+faststart",
		path,
	).CombinedOutput()
	require.NoError(t, err, "ffmpeg failed: %s", string(out))
	data, err := os.ReadFile(path)
	require.NoError(t, err)
	return data
}

func TestDirectOpenAIVideoExtractsJPEGKeyframes(t *testing.T) {
	videoBytes := generateTestMP4(t, 8)

	var captured map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		require.Equal(t, "/v1/chat/completions", r.URL.Path)
		require.NoError(t, json.NewDecoder(r.Body).Decode(&captured))
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"id":"chat-vid","model":"gpt-6-luna","choices":[{"message":{"content":"Draft caption"}}],"usage":{"prompt_tokens":400,"completion_tokens":20,"total_tokens":420}}`)
	}))
	defer server.Close()

	client, err := NewOpenRouter(OpenRouterConfig{
		APIKey:             "test-key",
		BaseURL:            server.URL + "/v1",
		CompatibleEndpoint: true,
	})
	require.NoError(t, err)
	client.direct = true

	result, err := client.Generate(context.Background(), GenerateRequest{
		Model:      "gpt-6-luna",
		UserPrompt: "Write captions for this clip",
		Parts: []MultimodalPart{
			{
				SourceID: "media:clip-1",
				Video:    &Video{Data: videoBytes, MIMEType: "video/mp4"},
			},
		},
	})
	require.NoError(t, err)
	require.Equal(t, "Draft caption", result.Text)

	messages, ok := captured["messages"].([]any)
	require.True(t, ok)
	require.Len(t, messages, 1)
	userMsg, ok := messages[0].(map[string]any)
	require.True(t, ok)
	parts, ok := userMsg["content"].([]any)
	require.True(t, ok)

	imageCount := 0
	sourceBindingCount := 0
	sawNote := false
	for _, raw := range parts {
		part, ok := raw.(map[string]any)
		require.True(t, ok)
		partType, _ := part["type"].(string)
		require.NotEqual(t, "video_url", partType, "direct OpenAI requests must never send OpenRouter video_url parts")
		switch partType {
		case "image_url":
			imageURL, ok := part["image_url"].(map[string]any)
			require.True(t, ok)
			urlStr, _ := imageURL["url"].(string)
			require.True(t, strings.HasPrefix(urlStr, "data:image/jpeg;base64,"))
			imageCount++
		case "text":
			text, _ := part["text"].(string)
			if strings.Contains(text, `"source_id":"media:clip-1"`) {
				sourceBindingCount++
			}
			if strings.Contains(text, "Video source media:clip-1") {
				sawNote = true
			}
		}
	}
	require.Equal(t, 6, imageCount)
	require.Equal(t, 6, sourceBindingCount)
	require.True(t, sawNote)
}

func TestDirectOpenAILegacyVideoSliceConvertsToImages(t *testing.T) {
	videoBytes := generateTestMP4(t, 2)

	var captured map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		require.NoError(t, json.NewDecoder(r.Body).Decode(&captured))
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"id":"chat-vid-2","model":"gpt-6-luna","choices":[{"message":{"content":"OK"}}],"usage":{"prompt_tokens":200,"completion_tokens":5,"total_tokens":205}}`)
	}))
	defer server.Close()

	client, err := NewOpenRouter(OpenRouterConfig{
		APIKey:             "test-key",
		BaseURL:            server.URL + "/v1",
		CompatibleEndpoint: true,
	})
	require.NoError(t, err)
	client.direct = true

	_, err = client.Generate(context.Background(), GenerateRequest{
		Model:  "gpt-6-luna",
		Videos: []Video{{Data: videoBytes, MIMEType: "video/mp4"}},
	})
	require.NoError(t, err)

	messages := captured["messages"].([]any)
	parts := messages[0].(map[string]any)["content"].([]any)
	imageCount := 0
	for _, raw := range parts {
		part := raw.(map[string]any)
		require.NotEqual(t, "video_url", part["type"])
		if part["type"] == "image_url" {
			imageCount++
		}
	}
	require.Equal(t, 3, imageCount)
}

func TestOpenRouterNonDirectRetainsNativeVideoURL(t *testing.T) {
	videoBytes := []byte("fake-mp4-bytes")

	var captured map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		require.NoError(t, json.NewDecoder(r.Body).Decode(&captured))
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"id":"or-vid","model":"google/gemini-2.5-pro","choices":[{"message":{"content":"OK"}}],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}`)
	}))
	defer server.Close()

	client, err := NewOpenRouter(OpenRouterConfig{
		APIKey:  "test-key",
		BaseURL: server.URL + "/v1",
	})
	require.NoError(t, err)

	_, err = client.Generate(context.Background(), GenerateRequest{
		Model: "google/gemini-2.5-pro",
		Parts: []MultimodalPart{
			{SourceID: "media:clip-1", Video: &Video{Data: videoBytes, MIMEType: "video/mp4"}},
		},
	})
	require.NoError(t, err)

	messages := captured["messages"].([]any)
	parts := messages[0].(map[string]any)["content"].([]any)
	sawVideoURL := false
	for _, raw := range parts {
		if raw.(map[string]any)["type"] == "video_url" {
			sawVideoURL = true
		}
	}
	require.True(t, sawVideoURL, "OpenRouter should keep native video_url encoding")
}

func TestExtractDirectVideoKeyframesRejectsConcatPlaylist(t *testing.T) {
	videoBytes := generateTestMP4(t, 2)
	sibling, err := os.CreateTemp("", "openpost-ai-sibling-*.mp4")
	require.NoError(t, err)
	siblingPath := sibling.Name()
	t.Cleanup(func() { _ = os.Remove(siblingPath) })
	_, err = sibling.Write(videoBytes)
	require.NoError(t, err)
	require.NoError(t, sibling.Close())

	playlist := fmt.Sprintf("ffconcat version 1.0\nfile %s\n", filepath.Base(siblingPath))
	frames, _, err := extractDirectVideoKeyframes(t.Context(), Video{
		Data:     []byte(playlist),
		MIMEType: "video/mp4",
	})
	require.Error(t, err, "expected concat playlist disguised as video to be rejected, got %d frames", len(frames))
}

func TestExtractDirectVideoKeyframesRejectsOversizedPixels(t *testing.T) {
	videoBytes := generateTestMP4(t, 2)
	original := directVideoMaxPixels
	directVideoMaxPixels = 64 * 64
	t.Cleanup(func() { directVideoMaxPixels = original })

	_, _, err := extractDirectVideoKeyframes(t.Context(), Video{
		Data:     videoBytes,
		MIMEType: "video/mp4",
	})
	require.ErrorIs(t, err, mediatools.ErrPixelsExceeded)
}
