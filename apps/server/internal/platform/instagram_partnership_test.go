package platform

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestInstagramPaidPartnershipContainers(t *testing.T) {
	original := httpClient
	t.Cleanup(func() { httpClient = original })
	photo := MediaItem{MimeType: "image/jpeg"}
	reel := MediaItem{MimeType: "video/mp4"}
	for _, tc := range []struct {
		profile string
		media   []MediaItem
		paid    bool
	}{
		{"image_post", []MediaItem{photo}, true},
		{"short_video", []MediaItem{reel}, true},
		{"carousel", []MediaItem{photo, reel}, true},
		{"image_post", []MediaItem{photo}, false},
	} {
		t.Run(fmt.Sprintf("%s/paid=%t", tc.profile, tc.paid), func(t *testing.T) {
			req := &PublishRequest{Profile: tc.profile, Media: tc.media, Settings: map[string]any{"paid_partnership": tc.paid}}
			for i := range tc.media {
				req.PlatformMediaIDs = append(req.PlatformMediaIDs, fmt.Sprintf("https://media.example/%d", i))
			}
			children, parents := 0, 0
			httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
				require.NoError(t, r.ParseForm())
				switch {
				case strings.HasSuffix(r.URL.Path, "/media"):
					if r.PostForm.Get("is_carousel_item") == "true" {
						children++
						require.NotContains(t, r.PostForm, "is_paid_partnership")
					} else {
						parents++
						if tc.paid {
							require.Equal(t, "true", r.PostForm.Get("is_paid_partnership"))
						} else {
							require.NotContains(t, r.PostForm, "is_paid_partnership")
						}
					}
					return jsonResponse(r, fmt.Sprintf(`{"id":"container-%d"}`, children+parents)), nil
				case strings.HasSuffix(r.URL.Path, "/media_publish"):
					require.NotContains(t, r.PostForm, "is_paid_partnership")
					return jsonResponse(r, `{"id":"published"}`), nil
				default:
					return jsonResponse(r, `{"status_code":"FINISHED"}`), nil
				}
			})}
			_, err := NewInstagramAdapter("", "", "").Publish(t.Context(), "token", "ig", req)
			require.NoError(t, err)
			require.Equal(t, 1, parents)
			if tc.profile == "carousel" {
				require.Equal(t, 2, children)
			}
		})
	}
}

func TestInstagramPaidPartnershipRejectsUnsupportedWrites(t *testing.T) {
	original := httpClient
	t.Cleanup(func() { httpClient = original })
	httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		t.Errorf("unexpected provider request %s", r.URL.Path)
		return nil, errors.New("unexpected request")
	})}
	direct := NewInstagramAdapter("", "", "")
	for _, tc := range []struct {
		name           string
		adapter        *InstagramAdapter
		profile, reply string
		mediaSetting   bool
	}{
		{"story", direct, "story", "", false},
		{"reply", direct, "image_post", "comment", false},
		{"instagram login", NewInstagramLoginAdapter("", "", ""), "image_post", "", false},
		{"media setting", direct, "image_post", "", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := &PublishRequest{
				Content: "Caption", Profile: tc.profile, ReplyToID: tc.reply,
				PlatformMediaIDs: []string{"https://media.example/photo.jpg"},
				Media:            []MediaItem{{MimeType: "image/jpeg"}},
				Settings:         map[string]any{"paid_partnership": true},
			}
			if tc.mediaSetting {
				req.MediaSettings = []map[string]any{req.Settings}
				req.Settings = nil
			}
			_, err := tc.adapter.Publish(t.Context(), "token", "ig", req)
			require.Error(t, err)
		})
	}
}
