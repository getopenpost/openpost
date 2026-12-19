package capabilities

import (
	"slices"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestPageVideoCoverAvailability(t *testing.T) {
	for _, tc := range []struct {
		profile   string
		available bool
	}{
		{"facebook.reel", true}, {"facebook.video", true}, {"facebook.story", false},
	} {
		video := MediaItem{ID: "video", MimeType: "video/mp4", Width: 1080, Height: 1920, DurationMS: 24000}
		resolved := Resolve(ProviderFacebook, ResolveInput{RequestedOutputProfile: tc.profile, Segments: []ResolveSegment{{ID: "source", Media: []MediaItem{video}}}})
		require.Equal(t, tc.profile, resolved.OutputProfile)
		require.Equal(t, tc.available, slices.ContainsFunc(resolved.Settings, func(setting SettingDefinition) bool {
			return setting.Key == "thumbnail_media_id" && setting.UnavailableReason == ""
		}), tc.profile)
	}
}
