package platform

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestInstagramAIGeneratedContainers(t *testing.T) {
	original := httpClient
	t.Cleanup(func() { httpClient = original })
	photo := MediaItem{MimeType: "image/jpeg"}
	reel := MediaItem{MimeType: "video/mp4"}
	facebookLogin := NewInstagramAdapter("", "", "")
	instagramLogin := NewInstagramLoginAdapter("", "", "")
	enabled := map[string]any{"is_ai_generated": true}
	for _, tc := range []struct {
		name, profile string
		adapter       *InstagramAdapter
		media         []MediaItem
		settings      map[string]any
		wantLabel     bool
	}{
		{"image", "image_post", facebookLogin, []MediaItem{photo}, enabled, true},
		{"reel", "short_video", instagramLogin, []MediaItem{reel}, enabled, true},
		{"trial reel", "short_video", facebookLogin, []MediaItem{reel}, map[string]any{"is_ai_generated": true, "is_trial_reel": true, "graduation_strategy": "MANUAL"}, true},
		{"carousel", "carousel", instagramLogin, []MediaItem{photo, reel}, enabled, true},
		{"disabled", "image_post", instagramLogin, []MediaItem{photo}, map[string]any{"is_ai_generated": false}, false},
		{"unset", "carousel", facebookLogin, []MediaItem{photo, reel}, nil, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := &PublishRequest{Profile: tc.profile, Media: tc.media, Settings: tc.settings}
			for i := range tc.media {
				req.PlatformMediaIDs = append(req.PlatformMediaIDs, fmt.Sprintf("https://media.example/%d", i))
			}
			children, parents, published := 0, 0, 0
			httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
				require.NoError(t, r.ParseForm())
				switch {
				case strings.HasSuffix(r.URL.Path, "/media"):
					if r.PostForm.Get("is_carousel_item") == "true" {
						children++
						require.NotContains(t, r.PostForm, "is_ai_generated")
					} else {
						parents++
						if tc.wantLabel {
							require.Equal(t, "true", r.PostForm.Get("is_ai_generated"))
						} else {
							require.NotContains(t, r.PostForm, "is_ai_generated")
						}
					}
					return jsonResponse(r, fmt.Sprintf(`{"id":"container-%d"}`, children+parents)), nil
				case strings.HasSuffix(r.URL.Path, "/media_publish"):
					published++
					require.NotContains(t, r.PostForm, "is_ai_generated")
					return jsonResponse(r, `{"id":"published"}`), nil
				default:
					return jsonResponse(r, `{"status_code":"FINISHED"}`), nil
				}
			})}
			_, err := tc.adapter.Publish(t.Context(), "token", "ig", req)
			require.NoError(t, err)
			require.Equal(t, 1, parents)
			require.Equal(t, 1, published)
			if tc.profile == "carousel" {
				require.Equal(t, 2, children)
			}
		})
	}
}

func TestInstagramAIGeneratedRejectsUnsupportedWrites(t *testing.T) {
	original := httpClient
	t.Cleanup(func() { httpClient = original })
	httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		t.Errorf("unexpected provider request %s", r.URL.Path)
		return nil, errors.New("unexpected request")
	})}
	settings := map[string]any{"is_ai_generated": true}
	for _, tc := range []struct {
		name, profile, reply string
		mediaSetting         bool
		wantError            string
	}{
		{"story", "story", "", false, "AI info label requires a feed post, carousel or Reel"},
		{"reply", "image_post", "comment", false, "AI info label requires a feed post, carousel or Reel"},
		{"media setting", "image_post", "", true, "AI info label for the whole post"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := &PublishRequest{
				Content: "Caption", Profile: tc.profile, ReplyToID: tc.reply,
				PlatformMediaIDs: []string{"https://media.example/photo.jpg"},
				Media:            []MediaItem{{MimeType: "image/jpeg"}},
				Settings:         settings,
			}
			if tc.mediaSetting {
				req.MediaSettings = []map[string]any{settings}
				req.Settings = nil
			}
			_, err := NewInstagramAdapter("", "", "").Publish(t.Context(), "token", "ig", req)
			require.ErrorContains(t, err, tc.wantError)
		})
	}
}
