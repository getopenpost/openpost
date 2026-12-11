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
