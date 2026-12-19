package capabilities

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestYouTubeLanguagesReadiness(t *testing.T) {
	resolve := func(extra map[string]any) []ValidationIssue {
		extra["privacy"] = "private"
		extra["category_id"] = "22"
		return Resolve(ProviderYouTube, ResolveInput{
			RequestedOutputProfile: "youtube.video",
			Segments:               []ResolveSegment{{ID: "source", Title: "Launch", Media: []MediaItem{{ID: "video", MimeType: "video/mp4", Size: 1024, Width: 1920, Height: 1080, DurationMS: 300000, AnalysisStatus: "ready"}}}},
			Settings:               extra,
		}).Issues
	}
	track := map[string]any{"language_code": "pt_BR", "media_id": "file", "name": "Português"}
	langs := map[string]any{"pt-BR": map[string]string{"title": "Lançamento"}}
	require.Empty(t, resolve(map[string]any{"default_language": "en", "localizations": langs, "caption_tracks": []any{track}}))
	require.Empty(t, resolve(map[string]any{"caption_language": "en", "caption_media_id": "file"}))
	for _, test := range []struct {
		field    string
		settings map[string]any
	}{
		{"caption_tracks", map[string]any{"caption_tracks": []any{track, track}}},
		{"caption_tracks", map[string]any{"caption_tracks": []any{map[string]string{"language_code": "en", "media_id": "x", "track_kind": "ASR"}}}},
		{"caption_tracks", map[string]any{"caption_tracks": []any{map[string]string{"language_code": "en", "media_id": "https://test.invalid/file.srt"}}}},
		{"default_language", map[string]any{"localizations": langs}},
		{"localizations", map[string]any{"default_language": "en", "localizations": map[string]any{"de": map[string]string{"title": strings.Repeat("x", 101)}}}},
		{"localizations", map[string]any{"default_language": "en", "localizations": map[string]any{"de": map[string]string{"title": "Hallo", "description": strings.Repeat("é", 2501)}}}},
	} {
		requireIssueForField(t, resolve(test.settings), "youtube_language_invalid", test.field)
	}
}
