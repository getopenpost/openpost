package capabilities

import (
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

func TestZernioInstagramFeedLimits(t *testing.T) {
	native, _ := Find(ProviderInstagram, models.ContentProfileImagePost)
	photo := MediaItem{ID: "photo", MimeType: "image/png", Size: 8 << 20, Width: 1080, Height: 1080, AnalysisStatus: "ready"}
	second := photo
	second.ID = "second"
	oversized := photo
	oversized.Size++
	webp := photo
	webp.MimeType = "image/webp"
	for _, tc := range []struct {
		name       string
		media      []MediaItem
		settings   map[string]any
		compatible bool
	}{
		{"private photo", []MediaItem{photo}, nil, true},
		{"missing photo", nil, nil, false},
		{"carousel", []MediaItem{photo, second}, nil, false},
		{"too large", []MediaItem{oversized}, nil, false},
		{"unsupported format", []MediaItem{webp}, nil, false},
		{"native setting", []MediaItem{photo}, map[string]any{"first_comment": "Hello"}, false},
		{"implicit card", nil, map[string]any{"text_card": "text_only"}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := ResolveZernio(ProviderInstagram, ResolveInput{Settings: tc.settings, Segments: []ResolveSegment{{Body: "Orchard", Media: tc.media}}})
			require.Equal(t, tc.compatible, r.Compatible, "%+v", r.Issues)
			if tc.compatible {
				require.Equal(t, "instagram.feed", r.OutputProfile)
				require.Len(t, r.AvailableFormats, 1)
			}
		})
	}
	after, _ := Find(ProviderInstagram, models.ContentProfileImagePost)
	require.Equal(t, native, after)
	require.True(t, after.RequiresPublicMedia)
}

func TestZernioNetworkFormats(t *testing.T) {
	photo := MediaItem{ID: "photo", MimeType: "image/png", Size: 1 << 20, Width: 1080, Height: 1080, AnalysisStatus: "ready"}
	video := MediaItem{ID: "clip", MimeType: "video/mp4", Size: 4 << 20, Width: 1080, Height: 1920, DurationMS: 15000, AnalysisStatus: "ready"}
	for _, network := range []string{"facebook", "threads", "linkedin", "bluesky", "x", "googlebusiness", "telegram", "discord"} {
		t.Run(network, func(t *testing.T) {
			for _, media := range [][]MediaItem{nil, {photo}} {
				resolved := ResolveZernio(network, ResolveInput{Segments: []ResolveSegment{{Body: "Orchard", Media: media}}})
				require.True(t, resolved.Compatible, "%s %+v", resolved.Profile, resolved.Issues)
				require.Equal(t, network, resolved.Provider)
				require.False(t, resolved.RequiresPublicMedia)
				require.False(t, resolved.FormatSelectionRequired)
			}
		})
	}
	for _, tc := range []struct {
		network  string
		media    MediaItem
		settings map[string]any
	}{
		{"youtube", video, map[string]any{"privacy": "unlisted"}},
		{"tiktok", video, map[string]any{"privacy_level": "SELF_ONLY", "content_preview_confirmed": true, "express_consent_given": true}},
		{"pinterest", photo, map[string]any{"board_id": "123"}},
	} {
		t.Run(tc.network, func(t *testing.T) {
			input := ResolveInput{Segments: []ResolveSegment{{Title: "Harvest", Body: "Orchard", Media: []MediaItem{tc.media}}}}
			require.False(t, ResolveZernio(tc.network, input).Compatible)
			input.Settings = tc.settings
			r := ResolveZernio(tc.network, input)
			require.True(t, r.Compatible, "%s %+v", r.Profile, r.Issues)
			require.False(t, r.RequiresPublicMedia)
			require.NotEmpty(t, r.SettingGroups)
			for _, field := range r.Settings {
				require.NotEmpty(t, field.Group)
				require.NotEmpty(t, field.Scope)
				require.NotEmpty(t, field.MessageKey)
			}
		})
	}
	portrait := photo
	portrait.Height = 1920
	short := video
	short.DurationMS = 4999
	for _, tc := range []struct {
		network string
		media   []MediaItem
		want    bool
	}{
		{"slack", nil, true}, {"slack", []MediaItem{photo}, false},
		{"snapchat", []MediaItem{portrait}, true}, {"snapchat", []MediaItem{photo}, false},
		{"snapchat", []MediaItem{video}, true}, {"snapchat", []MediaItem{short}, false},
	} {
		r := ResolveZernio(tc.network, ResolveInput{Segments: []ResolveSegment{{Body: "Orchard", Media: tc.media}}})
		require.Equal(t, tc.want, r.Compatible, "%s %+v", tc.network, r.Issues)
	}
	for _, network := range []string{"mastodon", "pixelfed", "peertube", "lemmy", "piefed", "snapchat", "whatsapp"} {
		require.False(t, ResolveZernio(network, ResolveInput{Segments: []ResolveSegment{{Body: "Orchard"}}}).Compatible)
	}
}

func TestZernioVideoSizeAndConsent(t *testing.T) {
	video := MediaItem{ID: "clip", MimeType: "video/mp4", Size: 100 << 20, Width: 1080, Height: 1920, DurationMS: 15000, AnalysisStatus: "ready"}
	input := ResolveInput{Settings: map[string]any{"privacy_level": "SELF_ONLY", "content_preview_confirmed": true, "express_consent_given": true}, Segments: []ResolveSegment{{Body: "Orchard", Media: []MediaItem{video}}}}
	require.True(t, ResolveZernio("tiktok", input).Compatible)
	input.Segments[0].Media[0].Size++
	require.False(t, ResolveZernio("tiktok", input).Compatible)
	input.Segments[0].Media[0].Size--
	for _, field := range []string{"express_consent_given", "content_preview_confirmed"} {
		input.Settings[field] = "true"
		require.False(t, ResolveZernio("tiktok", input).Compatible, field)
		input.Settings[field] = true
	}
}

func TestZernioJoinsOnlySharedSourceSegments(t *testing.T) {
	input := ResolveInput{Segments: []ResolveSegment{{Body: "First"}, {Body: "Second"}}}
	require.True(t, ResolveZernio("facebook", input).Compatible)
	input.DestinationSegmentCount = 2
	require.False(t, ResolveZernio("facebook", input).Compatible)
}
