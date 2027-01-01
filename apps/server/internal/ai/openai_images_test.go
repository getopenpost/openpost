package ai

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/openpost/backend/internal/inflight"
	"github.com/stretchr/testify/require"
)

func TestOpenAIImageRequests(t *testing.T) {
	for _, tc := range []struct {
		name, path, size, pixels string
		source, mask             []byte
	}{
		{"generate", "/v1/images/generations", "landscape_16_9", "1536x864", nil, nil},
		{"edit", "/v1/images/edits", "auto", "auto", []byte("image"), nil},
		{"fill", "/v1/images/edits", "auto", "auto", []byte("image"), []byte("mask")},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var got map[string]any
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != "POST" || r.URL.Path != tc.path || r.Header.Get("Authorization") != "Bearer sample" || r.Header.Get("Content-Type") != "application/json" {
					t.Errorf("unexpected image request: %s %s", r.Method, r.URL.Path)
				}
				if err := json.NewDecoder(r.Body).Decode(&got); err != nil {
					t.Error(err)
				}
				w.Header().Set("X-Request-ID", "req_123")
				fmt.Fprint(w, `{"data":[{"b64_json":"cG5n"}],"usage":{"input_tokens":11,"input_tokens_details":{"text_tokens":8,"image_tokens":3},"output_tokens":20,"total_tokens":31}}`)
			}))
			client := NewOpenAIImages("sample")
			client.baseURL = server.URL
			result, err := client.GenerateImage(t.Context(), ImageRequest{Model: "gpt-image-2.5-sunburst", UserID: "author", Prompt: "A blue flag", Quality: "xhigh", Size: tc.size, Background: "transparent", Source: tc.source, Mask: tc.mask})
			server.Close()
			defer result.Release()
			require.NoError(t, err)
			require.Equal(t, "gpt-image-2.5-sunburst", got["model"])
			require.Equal(t, "A blue flag", got["prompt"])
			require.Equal(t, "xhigh", got["quality"])
			require.Equal(t, "transparent", got["background"])
			require.Equal(t, tc.pixels, got["size"])
			require.Equal(t, "png", got["output_format"])
			require.Len(t, got["safety_identifier"], 64)
			if tc.source == nil {
				require.NotContains(t, got, "images")
			} else {
				require.Equal(t, []any{map[string]any{"image_url": "data:image/png;base64,aW1hZ2U="}}, got["images"])
			}
			if tc.mask == nil {
				require.NotContains(t, got, "mask")
			} else {
				require.Equal(t, map[string]any{"image_url": "data:image/png;base64,bWFzaw=="}, got["mask"])
			}
			require.Equal(t, "req_123", result.RequestID)
			require.Equal(t, []byte("png"), result.Content)
			require.Equal(t, int64(664), *result.CostMicrousd)
			require.Equal(t, int64(31), *result.TotalTokens)
		})
	}
}

func TestOpenAIImagesNeverReplayPaidRequest(t *testing.T) {
	for _, status := range []int{307, 400, 408, 500} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			count := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				count++
				w.Header().Set("Location", "/retry")
				w.WriteHeader(status)
				fmt.Fprint(w, "secret prompt")
			}))
			client := NewOpenAIImages("sample")
			client.baseURL = server.URL
			_, err := client.GenerateImage(context.Background(), ImageRequest{UserID: "author", Model: DefaultImageModel, Size: "auto", Prompt: "secret prompt"})
			server.Close()
			require.Error(t, err)
			require.NotContains(t, err.Error(), "secret prompt")
			if status == 400 {
				require.ErrorIs(t, err, ErrImageRejected)
			} else {
				require.NotErrorIs(t, err, ErrImageRejected)
			}
			require.Equal(t, 1, count)
		})
	}
}

func TestOpenAIImageUsageIsOptional(t *testing.T) {
	for _, usage := range []string{
		"null",
		`{"input_tokens":12,"output_tokens":12,"total_tokens":24}`,
		`{"input_tokens":12,"input_tokens_details":{"text_tokens":5,"image_tokens":4},"output_tokens":12,"total_tokens":24}`,
	} {
		result, err := decodeOpenAIImage(strings.NewReader(`{"data":[{"b64_json":"cG5n"}],"usage":` + usage + `}`))
		require.NoError(t, err)
		require.Nil(t, result.CostMicrousd)
		require.Equal(t, []byte("png"), result.Content)
	}
}

func TestOpenAIImageRequiresCallerBeforeDispatch(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		t.Error("dispatched an unaccounted paid request")
		fmt.Fprint(w, `{"data":[{"b64_json":"cG5n"}]}`)
	}))
	defer server.Close()
	client := NewOpenAIImages("sample")
	client.baseURL = server.URL
	_, err := client.GenerateImage(t.Context(), ImageRequest{Model: DefaultImageModel, Size: "auto", Prompt: "sky"})
	require.ErrorIs(t, err, inflight.ErrNoCaller)
}
