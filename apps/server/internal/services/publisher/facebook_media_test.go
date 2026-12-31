package publisher

import (
	"testing"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/stretchr/testify/require"
)

func TestFacebookMediaNeedsNoPublicURL(t *testing.T) {
	photo := capabilities.MediaItem{ID: "first", MimeType: "image/jpeg", Size: 2048, Width: 1080, Height: 1920}
	second := photo
	second.ID = "second"
	video := capabilities.MediaItem{ID: "video", MimeType: "video/mp4", Size: 4096, Width: 1080, Height: 1920, DurationMS: 15000}
	for _, tc := range []struct {
		output string
		media  []capabilities.MediaItem
	}{
		{"facebook.photo", []capabilities.MediaItem{photo}},
		{"facebook.carousel", []capabilities.MediaItem{photo, second}},
		{"facebook.story", []capabilities.MediaItem{photo}},
		{"facebook.story", []capabilities.MediaItem{video}},
		{"facebook.video", []capabilities.MediaItem{video}},
		{"facebook.reel", []capabilities.MediaItem{video}},
	} {
		t.Run(tc.output, func(t *testing.T) {
			capability, ok := capabilities.FindOutput("facebook", tc.output)
			require.True(t, ok)
			require.False(t, providerFetchesMedia("facebook", capability.Profile, nil, tc.media[0].MimeType))
			require.Empty(t, capabilities.ValidateSegmentOutput("facebook", tc.output, capability.Profile, "", "", "", tc.media, tc.media, nil))
		})
	}
}
