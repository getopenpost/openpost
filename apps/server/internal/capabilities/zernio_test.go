package capabilities

import (
	"strings"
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
	video := MediaItem{ID: "clip", MimeType: "video/mp4", Size: 4 << 20, Width: 1080, Height: 1920, DurationMS: 15000, AnalysisStatus: "ready"}
	for _, tc := range []struct {
		name       string
		requested  string
		media      []MediaItem
		settings   map[string]any
		compatible bool
		wantOutput string
	}{
		{"one photo is a feed post", "", []MediaItem{photo}, nil, true, "instagram.feed"},
		{"one video needs a format choice", "", []MediaItem{video}, nil, false, "instagram.reel"},
		{"private feed photo", "instagram.feed", []MediaItem{photo}, nil, true, "instagram.feed"},
		{"private story photo", "instagram.story", []MediaItem{photo}, nil, true, "instagram.story"},
		{"private story video", "instagram.story", []MediaItem{video}, nil, true, "instagram.story"},
		{"private reel", "instagram.reel", []MediaItem{video}, nil, true, "instagram.reel"},
		{"missing photo", "instagram.feed", nil, nil, false, "instagram.feed"},
		{"carousel", "", []MediaItem{photo, second}, nil, true, "instagram.carousel"},
		{"mixed carousel", "", []MediaItem{photo, video}, nil, true, "instagram.carousel"},
		{"too large", "instagram.feed", []MediaItem{oversized}, nil, false, "instagram.feed"},
		{"unsupported format", "instagram.feed", []MediaItem{webp}, nil, false, "instagram.feed"},
		{"native setting", "instagram.feed", []MediaItem{photo}, map[string]any{"first_comment": "Hello"}, false, "instagram.feed"},
		{"implicit card", "instagram.feed", nil, map[string]any{"text_card": "text_only"}, false, "instagram.feed"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := ResolveZernio(ProviderInstagram, ResolveInput{
				RequestedOutputProfile: tc.requested,
				Settings:               tc.settings,
				Segments:               []ResolveSegment{{Body: "Orchard", Media: tc.media}},
			})
			require.Equal(t, tc.compatible, r.Compatible, "%+v", r.Issues)
			require.Equal(t, tc.wantOutput, r.OutputProfile)
			if tc.compatible {
				require.Len(t, r.AvailableFormats, 4)
			}
		})
	}
	after, _ := Find(ProviderInstagram, models.ContentProfileImagePost)
	require.Equal(t, native, after)
	require.True(t, after.RequiresPublicMedia)
}

func TestZernioNetworkFormats(t *testing.T) {
	photo := MediaItem{ID: "photo", MimeType: "image/png", Size: 1 << 20, Width: 1080, Height: 1080, AnalysisStatus: "ready"}
	second := photo
	second.ID = "photo-2"
	webp := photo
	webp.MimeType = "image/webp"
	gif := MediaItem{ID: "gif", MimeType: "image/gif", Size: 1 << 20, Width: 480, Height: 480, AnalysisStatus: "ready"}
	video := MediaItem{ID: "clip", MimeType: "video/mp4", Size: 4 << 20, Width: 1080, Height: 1920, DurationMS: 15000, AnalysisStatus: "ready"}
	doc := MediaItem{ID: "deck", MimeType: "application/pdf", Size: 1 << 20, AnalysisStatus: "ready"}
	for _, network := range []string{"threads", "linkedin", "bluesky", "x", "googlebusiness", "telegram", "discord"} {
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
	t.Run("facebook", func(t *testing.T) {
		text := ResolveZernio("facebook", ResolveInput{Segments: []ResolveSegment{{Body: "Orchard"}}})
		require.True(t, text.Compatible, "%+v", text.Issues)
		require.False(t, text.FormatSelectionRequired)

		onePhoto := ResolveZernio("facebook", ResolveInput{Segments: []ResolveSegment{{Body: "Orchard", Media: []MediaItem{photo}}}})
		require.True(t, onePhoto.Compatible, "%+v", onePhoto.Issues)
		require.False(t, onePhoto.FormatSelectionRequired)
		require.Equal(t, "facebook.photo", onePhoto.OutputProfile)

		ambiguousVideo := ResolveZernio("facebook", ResolveInput{Segments: []ResolveSegment{{Body: "Orchard", Media: []MediaItem{video}}}})
		require.False(t, ambiguousVideo.Compatible)
		require.True(t, ambiguousVideo.FormatSelectionRequired)

		for _, tc := range []struct {
			output string
			media  []MediaItem
		}{
			{"facebook.photo", []MediaItem{photo}},
			{"facebook.carousel", []MediaItem{photo, second}},
			{"facebook.story", []MediaItem{photo}},
			{"facebook.story", []MediaItem{video}},
			{"facebook.reel", []MediaItem{video}},
			{"facebook.video", []MediaItem{video}},
		} {
			r := ResolveZernio("facebook", ResolveInput{RequestedOutputProfile: tc.output, Segments: []ResolveSegment{{Body: "Orchard", Media: tc.media}}})
			require.True(t, r.Compatible, "%s %+v", tc.output, r.Issues)
			require.Equal(t, tc.output, r.OutputProfile)
		}
		autoCarousel := ResolveZernio("facebook", ResolveInput{Segments: []ResolveSegment{{Body: "Orchard", Media: []MediaItem{photo, second}}}})
		require.True(t, autoCarousel.Compatible, "%+v", autoCarousel.Issues)
		require.Equal(t, "facebook.carousel", autoCarousel.OutputProfile)
	})

	t.Run("multi-media and video across networks", func(t *testing.T) {
		for _, tc := range []struct {
			network  string
			media    []MediaItem
			settings map[string]any
			want     string
		}{
			{"x", []MediaItem{photo, webp}, nil, "x.post"},
			{"x", []MediaItem{gif}, nil, "x.post"},
			{"x", []MediaItem{video}, nil, "x.video"},
			{"bluesky", []MediaItem{photo, webp}, nil, "bluesky.post"},
			{"bluesky", []MediaItem{video}, nil, "bluesky.video"},
			{"threads", []MediaItem{photo, second}, nil, "threads.carousel"},
			{"threads", []MediaItem{photo, video}, nil, "threads.carousel"},
			{"threads", []MediaItem{video}, nil, "threads.video"},
			{"linkedin", []MediaItem{photo, second}, nil, "linkedin.multi_image"},
			{"linkedin", []MediaItem{doc}, map[string]any{"document_title": "Q4 deck"}, "linkedin.document"},
			{"linkedin", []MediaItem{video}, nil, "linkedin.video"},
			{"discord", []MediaItem{photo, webp}, nil, "discord.post"},
			{"discord", []MediaItem{video}, nil, "discord.video"},
			{"telegram", []MediaItem{photo, webp}, nil, "telegram.post"},
			{"telegram", []MediaItem{video}, nil, "telegram.video"},
			{"pinterest", []MediaItem{webp}, map[string]any{"board_id": "123"}, "pinterest.post"},
			{"pinterest", []MediaItem{video}, map[string]any{"board_id": "123"}, "pinterest.video"},
		} {
			r := ResolveZernio(tc.network, ResolveInput{Settings: tc.settings, Segments: []ResolveSegment{{Body: "Orchard", Media: tc.media}}})
			require.True(t, r.Compatible, "%s %s %+v", tc.network, tc.want, r.Issues)
			require.Equal(t, tc.want, r.OutputProfile)
		}
		// Reject mixed GIF on X and >10 items with video on Threads.
		require.False(t, ResolveZernio("x", ResolveInput{Segments: []ResolveSegment{{Body: "Orchard", Media: []MediaItem{gif, photo}}}}).Compatible)
		threadsMany := make([]MediaItem, 11)
		for i := range 10 {
			threadsMany[i] = photo
			threadsMany[i].ID = "p"
		}
		threadsMany[10] = video
		require.False(t, ResolveZernio("threads", ResolveInput{Segments: []ResolveSegment{{Body: "Orchard", Media: threadsMany}}}).Compatible)
	})

	for _, tc := range []struct {
		network  string
		media    []MediaItem
		settings map[string]any
		output   string
	}{
		{"youtube", []MediaItem{video}, map[string]any{"privacy": "unlisted"}, "youtube.short"},
		{"tiktok", []MediaItem{video}, map[string]any{"privacy_level": "SELF_ONLY", "content_preview_confirmed": true, "express_consent_given": true}, "tiktok.video"},
		{"tiktok", []MediaItem{photo}, map[string]any{"privacy_level": "SELF_ONLY", "content_preview_confirmed": true, "express_consent_given": true}, "tiktok.photo"},
		{"tiktok", []MediaItem{photo, webp}, map[string]any{"privacy_level": "PUBLIC_TO_EVERYONE", "photo_title": "Orchard", "cover_index": 1, "auto_add_music": true, "content_preview_confirmed": true, "express_consent_given": true}, "tiktok.photo"},
		{"pinterest", []MediaItem{photo}, map[string]any{"board_id": "123"}, "pinterest.post"},
	} {
		t.Run(tc.network+"/"+tc.output, func(t *testing.T) {
			input := ResolveInput{Segments: []ResolveSegment{{Title: "Harvest", Body: "Orchard", Media: tc.media}}}
			require.False(t, ResolveZernio(tc.network, input).Compatible)
			input.Settings = tc.settings
			r := ResolveZernio(tc.network, input)
			require.True(t, r.Compatible, "%s %+v", r.Profile, r.Issues)
			require.Equal(t, tc.output, r.OutputProfile)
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
	} {
		r := ResolveZernio(tc.network, ResolveInput{Segments: []ResolveSegment{{Body: "Orchard", Media: tc.media}}})
		require.Equal(t, tc.want, r.Compatible, "%s %+v", tc.network, r.Issues)
	}
	for _, network := range []string{"mastodon", "pixelfed", "peertube", "lemmy", "piefed", "snapchat", "whatsapp"} {
		require.False(t, ResolveZernio(network, ResolveInput{Segments: []ResolveSegment{{Body: "Orchard"}}}).Compatible)
	}
}

func TestZernioTikTokPhotoLimitsAndSettings(t *testing.T) {
	photo := MediaItem{ID: "photo", MimeType: "image/jpeg", Size: 1 << 20, Width: 1080, Height: 1350, AnalysisStatus: "ready"}
	baseSettings := func() map[string]any {
		return map[string]any{"privacy_level": "PUBLIC_TO_EVERYONE", "content_preview_confirmed": true, "express_consent_given": true}
	}
	// Up to 35 photos allowed; 36 rejected.
	thirtyFive := make([]MediaItem, 35)
	for i := range thirtyFive {
		thirtyFive[i] = photo
	}
	r := ResolveZernio(ProviderTikTok, ResolveInput{Settings: baseSettings(), Segments: []ResolveSegment{{Body: "Orchard", Media: thirtyFive}}})
	require.True(t, r.Compatible, "%+v", r.Issues)
	require.Equal(t, "tiktok.photo", r.OutputProfile)
	require.False(t, r.FormatSelectionRequired)

	thirtySix := make([]MediaItem, 36)
	for i := range thirtySix {
		thirtySix[i] = photo
	}
	require.False(t, ResolveZernio(ProviderTikTok, ResolveInput{Settings: baseSettings(), Segments: []ResolveSegment{{Body: "Orchard", Media: thirtySix}}}).Compatible)

	// Video-only settings are rejected on photo posts.
	for _, key := range []string{"duet", "stitch", "is_aigc"} {
		settings := baseSettings()
		settings[key] = true
		require.False(t, ResolveZernio(ProviderTikTok, ResolveInput{Settings: settings, Segments: []ResolveSegment{{Body: "Orchard", Media: []MediaItem{photo}}}}).Compatible, key)
	}

	// Invalid cover_index is rejected.
	badCover := baseSettings()
	badCover["cover_index"] = 2
	require.False(t, ResolveZernio(ProviderTikTok, ResolveInput{Settings: badCover, Segments: []ResolveSegment{{Body: "Orchard", Media: []MediaItem{photo}}}}).Compatible)

	// Photo-only settings are rejected on video posts.
	video := MediaItem{ID: "clip", MimeType: "video/mp4", Size: 4 << 20, Width: 1080, Height: 1920, DurationMS: 15000, AnalysisStatus: "ready"}
	for _, key := range []string{"photo_title", "cover_index", "auto_add_music"} {
		settings := baseSettings()
		switch key {
		case "photo_title":
			settings[key] = "Title"
		case "cover_index":
			settings[key] = 0
		default:
			settings[key] = true
		}
		require.False(t, ResolveZernio(ProviderTikTok, ResolveInput{Settings: settings, Segments: []ResolveSegment{{Body: "Orchard", Media: []MediaItem{video}}}}).Compatible, key)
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
	delete(input.Settings, "content_preview_confirmed")
	issues := ResolveZernio("tiktok", input).Issues
	require.Len(t, issues, 1)
	require.Equal(t, `Confirm "I previewed this post"`, issues[0].Message)
}

func TestZernioJoinsOnlySharedSourceSegments(t *testing.T) {
	input := ResolveInput{Segments: []ResolveSegment{{Body: "First"}, {Body: "Second"}}}
	require.True(t, ResolveZernio("facebook", input).Compatible)
	input.DestinationSegmentCount = 2
	require.False(t, ResolveZernio("facebook", input).Compatible)
}

func TestZernioThreadsKeepEachPostSeparate(t *testing.T) {
	photo := MediaItem{ID: "photo", MimeType: "image/png", Size: 1 << 20, Width: 1080, Height: 1080, AnalysisStatus: "ready"}
	video := MediaItem{ID: "clip", MimeType: "video/mp4", Size: 4 << 20, Width: 1080, Height: 1920, DurationMS: 15000, AnalysisStatus: "ready"}
	photos := func(n int) []MediaItem {
		items := make([]MediaItem, n)
		for i := range items {
			items[i] = photo
		}
		return items
	}
	for network, output := range map[string]string{"x": "x.thread", "threads": "threads.thread", "bluesky": "bluesky.thread"} {
		t.Run(network, func(t *testing.T) {
			segments := []ResolveSegment{{ID: "a", Body: "First", Media: []MediaItem{photo}}, {ID: "b", Body: "Second"}, {ID: "c", Body: "Third", Media: []MediaItem{video}}}
			for _, count := range []int{0, 3} {
				r := ResolveZernio(network, ResolveInput{DestinationSegmentCount: count, Segments: segments})
				require.True(t, r.Compatible, "%+v", r.Issues)
				require.Equal(t, output, r.OutputProfile)
				require.Equal(t, "preserve", r.SegmentStrategy)
				require.False(t, r.RequiresPublicMedia)
			}
			rendition := models.Rendition{Platform: network, Profile: models.ContentProfileThread, OutputProfile: output}
			require.Empty(t, ValidateZernioSegment(rendition, 3, "Third", "", "", []MediaItem{video}, nil))
			require.Empty(t, ValidateZernioSegment(rendition, 1, "Only", "", "", nil, nil))
			require.NotEmpty(t, ValidateZernioSegment(rendition, 0, "None", "", "", nil, nil))
			// The post format still has exactly one segment.
			post := models.Rendition{Platform: network, Profile: models.ContentProfileShortText, OutputProfile: network + ".post"}
			require.NotEmpty(t, ValidateZernioSegment(post, 2, "First", "", "", nil, nil))
			require.False(t, ResolveZernio(network, ResolveInput{DestinationSegmentCount: 2, RequestedOutputProfile: network + ".post", Segments: segments[:2]}).Compatible)
		})
	}
	tooLong := video
	tooLong.DurationMS = 61000
	largeImage := photo
	largeImage.Size = 2<<20 + 1
	for _, tc := range []struct {
		network string
		media   []MediaItem
		want    bool
	}{
		{"x", photos(4), true}, {"x", photos(5), false}, {"x", []MediaItem{photo, video}, false},
		{"bluesky", photos(4), true}, {"bluesky", []MediaItem{largeImage}, false}, {"bluesky", []MediaItem{tooLong}, false},
		{"threads", photos(20), true}, {"threads", append(photos(10), video), false}, {"threads", []MediaItem{photo, video}, true},
	} {
		r := ResolveZernio(tc.network, ResolveInput{Segments: []ResolveSegment{{ID: "a", Body: "First"}, {ID: "b", Body: "Second", Media: tc.media}}})
		require.Equal(t, tc.network+".thread", r.OutputProfile)
		require.Equal(t, tc.want, r.Compatible, "%s %d %+v", tc.network, len(tc.media), r.Issues)
	}
}

func TestZernioWarnsBeforeALongXPost(t *testing.T) {
	long := strings.Repeat("a", 281)
	for name, test := range map[string]struct {
		provider, body string
		warns          bool
	}{
		"fits every X account":     {ProviderX, long[:280], false},
		"needs Premium":            {ProviderX, long, true},
		"another network is quiet": {ProviderBluesky, long, false},
	} {
		t.Run(name, func(t *testing.T) {
			resolved := ResolveZernio(test.provider, ResolveInput{Segments: []ResolveSegment{{Body: test.body}}})
			stored := ValidateZernioSegment(models.Rendition{Platform: test.provider, Profile: resolved.Profile, OutputProfile: resolved.OutputProfile}, 1, test.body, "", "", nil, nil)
			require.True(t, resolved.Compatible)
			for _, issues := range [][]ValidationIssue{resolved.Issues, stored} {
				codes := make([]string, 0, len(issues))
				for _, issue := range issues {
					require.NotEqual(t, "error", issue.Severity)
					codes = append(codes, issue.Code)
				}
				if test.warns {
					require.Contains(t, codes, "premium_length")
				} else {
					require.NotContains(t, codes, "premium_length")
				}
			}
		})
	}
}
