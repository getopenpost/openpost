package capabilities

import (
	"slices"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestInstagramPaidPartnership(t *testing.T) {
	photo := MediaItem{ID: "photo", MimeType: "image/jpeg", Size: 1024, Width: 1080, Height: 1080, AnalysisStatus: "ready", PublicURLReady: true}
	reel := MediaItem{ID: "clip", MimeType: "video/mp4", Size: 1024, Width: 1080, Height: 1920, DurationMS: 15000, AnalysisStatus: "ready", PublicURLReady: true}
	paid := map[string]any{"paid_partnership": true}
	disclosure := func(field SettingDefinition) bool { return field.Key == "paid_partnership" }
	for _, tc := range []struct {
		output string
		media  []MediaItem
	}{
		{"instagram.feed", []MediaItem{photo}},
		{"instagram.carousel", []MediaItem{photo, reel}},
		{"instagram.reel", []MediaItem{reel}},
	} {
		t.Run(tc.output, func(t *testing.T) {
			input := ResolveInput{RequestedOutputProfile: tc.output, Segments: []ResolveSegment{{Body: "Caption", Media: tc.media}}, Settings: paid}
			direct := Resolve(ProviderInstagram, input)
			require.True(t, direct.Compatible, "%+v", direct.Issues)
			index := slices.IndexFunc(direct.Settings, disclosure)
			require.NotEqual(t, -1, index)
			require.Equal(t, SettingScopeDestination, direct.Settings[index].Scope)
			require.Equal(t, "disclosure", direct.Settings[index].Group)

			ApplyInstagramLoginSettings(&direct, paid)
			require.False(t, direct.Compatible)
			requireIssueForField(t, direct.Issues, "unsupported_setting", "paid_partnership")
			require.False(t, slices.ContainsFunc(direct.Settings, disclosure))
			for _, group := range direct.SettingGroups {
				require.False(t, slices.ContainsFunc(group.Settings, disclosure))
			}

			managed := ResolveZernio(ProviderInstagram, input)
			require.False(t, managed.Compatible)
			require.False(t, slices.ContainsFunc(managed.Settings, disclosure))

			preset := Resolve(ProviderInstagram, ResolveInput{RequestedOutputProfile: tc.output, Context: ResolveContextSocialSetDefaults})
			require.False(t, slices.ContainsFunc(preset.Settings, disclosure))
		})
	}

	story := Resolve(ProviderInstagram, ResolveInput{RequestedOutputProfile: "instagram.story", Segments: []ResolveSegment{{Media: []MediaItem{photo}}}, Settings: paid})
	require.False(t, slices.ContainsFunc(story.Settings, disclosure))
	requireIssueForField(t, story.Issues, "unsupported_setting", "paid_partnership")
	requireIssueForField(t, ValidateMediaSettings(ProviderInstagram, "instagram.carousel", "carousel", photo, paid), "unsupported_setting", "paid_partnership")

	for _, capability := range All() {
		if capability.Provider != ProviderInstagram && capability.Provider != ProviderX {
			require.False(t, slices.ContainsFunc(capability.Settings, disclosure), capability.OutputProfile)
		}
	}
}
