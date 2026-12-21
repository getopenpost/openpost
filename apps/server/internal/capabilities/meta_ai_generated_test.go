package capabilities

import (
	"slices"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestMetaAIGeneratedSettings(t *testing.T) {
	photo := MediaItem{ID: "photo", MimeType: "image/jpeg", Size: 1024, Width: 1080, Height: 1080, AnalysisStatus: "ready", PublicURLReady: true}
	video := MediaItem{ID: "clip", MimeType: "video/mp4", Size: 1024, Width: 1080, Height: 1920, DurationMS: 15000, AnalysisStatus: "ready", PublicURLReady: true}
	settings := map[string]any{"is_ai_generated": true}
	disclosure := func(field SettingDefinition) bool { return field.Key == "is_ai_generated" }
	for _, tc := range []struct {
		provider, output string
		media            []MediaItem
		available        bool
	}{
		{ProviderInstagram, "instagram.feed", []MediaItem{photo}, true},
		{ProviderInstagram, "instagram.carousel", []MediaItem{photo, video}, true},
		{ProviderInstagram, "instagram.reel", []MediaItem{video}, true},
		{ProviderInstagram, "instagram.story", []MediaItem{photo}, false},
		{ProviderFacebook, "facebook.reel", []MediaItem{video}, true},
		{ProviderFacebook, "facebook.video", []MediaItem{video}, false},
		{ProviderFacebook, "facebook.photo", []MediaItem{photo}, false},
		{ProviderFacebook, "facebook.carousel", []MediaItem{photo, photo}, false},
		{ProviderFacebook, "facebook.story", []MediaItem{video}, false},
		{ProviderFacebook, "facebook.post", nil, false},
	} {
		t.Run(tc.output, func(t *testing.T) {
			input := ResolveInput{RequestedOutputProfile: tc.output, Segments: []ResolveSegment{{Body: "Caption", Media: tc.media}}, Settings: settings}
			resolved := Resolve(tc.provider, input)
			require.Equal(t, tc.output, resolved.OutputProfile)
			if !tc.available {
				require.False(t, slices.ContainsFunc(resolved.Settings, disclosure))
				// Instagram blocks an enabled label like paid partnership; Facebook
				// drops a hidden setting like share_to_feed (issue #576).
				if tc.provider == ProviderInstagram {
					requireIssueForField(t, resolved.Issues, "unsupported_setting", "is_ai_generated")
				}
				return
			}
			require.True(t, resolved.Compatible, "%+v", resolved.Issues)
			index := slices.IndexFunc(resolved.Settings, disclosure)
			require.NotEqual(t, -1, index)
			field := resolved.Settings[index]
			require.Equal(t, "AI-generated content", field.Label)
			require.Equal(t, "boolean", field.Type)
			require.Equal(t, "disclosure", field.Group)
			require.Equal(t, SettingScopeDestination, field.Scope)
			if tc.provider == ProviderInstagram {
				require.True(t, field.PostOnly)
				ApplyInstagramLoginSettings(&resolved, settings)
				require.True(t, resolved.Compatible, "%+v", resolved.Issues)
				require.True(t, slices.ContainsFunc(resolved.Settings, func(field SettingDefinition) bool {
					return disclosure(field) && field.UnavailableReason == ""
				}))
			}
		})
	}
	requireIssueForField(t, ValidateMediaSettings(ProviderInstagram, "instagram.carousel", "carousel", photo, settings), "unsupported_setting", "is_ai_generated")

	for _, tc := range []struct{ provider, output string }{
		{ProviderInstagram, "instagram.story"},
		{ProviderFacebook, "facebook.video"},
	} {
		input := ResolveInput{RequestedOutputProfile: tc.output, Segments: []ResolveSegment{{Body: "Caption", Media: []MediaItem{video}}}, Settings: map[string]any{"is_ai_generated": false}}
		resolved := Resolve(tc.provider, input)
		require.True(t, resolved.Compatible, "%s: %+v", tc.output, resolved.Issues)
	}
}
