package providerlimits

import (
	"bytes"
	"encoding/json"
	"fmt"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/language"
	"golang.org/x/text/language/display"
)

const YouTubeCaptionMaxBytes = 20 << 20

type YouTubeCaptionTrack struct {
	MediaID  string `json:"media_id"`
	Language string `json:"language_code"`
	Name     string `json:"name"`
	Kind     string `json:"track_kind"`
}

type YouTubeLocalization struct {
	Title       string `json:"title"`
	Description string `json:"description,omitempty"`
}

type YouTubeLanguages struct {
	Default       string
	Localizations map[string]YouTubeLocalization
	Tracks        []YouTubeCaptionTrack
}

func decodeLanguageSetting(raw, target any) error {
	data, err := json.Marshal(raw)
	if err != nil {
		return err
	}
	d := json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	return d.Decode(target)
}

func youtubeLanguage(raw string) (string, error) {
	tag, err := language.Parse(strings.TrimSpace(raw))
	if err != nil || tag == language.Und || strings.HasPrefix(tag.String(), "x-") {
		return "", fmt.Errorf("use a language code such as en or pt-BR")
	}
	return tag.String(), nil
}

// ParseYouTubeLanguages keeps capability readiness and upload preflight in sync.
func ParseYouTubeLanguages(settings map[string]any) (YouTubeLanguages, string, error) {
	var result YouTubeLanguages
	raw, _ := settings["default_language"].(string)
	if settings["default_language"] != nil && settings["default_language"] != "" {
		code, err := youtubeLanguage(raw)
		if err != nil {
			return result, "default_language", err
		}
		result.Default = code
	}
	if raw := settings["localizations"]; raw != nil {
		localized, field, err := parseYouTubeLocalizations(raw, result.Default)
		if err != nil {
			return result, field, err
		}
		result.Localizations = localized
	}
	if settings["caption_tracks"] != nil {
		if err := decodeLanguageSetting(settings["caption_tracks"], &result.Tracks); err != nil {
			return result, "caption_tracks", fmt.Errorf("provide a list of caption tracks with media IDs and language codes")
		}
	}
	if id, _ := settings["caption_media_id"].(string); strings.TrimSpace(id) != "" {
		if len(result.Tracks) > 0 {
			return result, "caption_tracks", fmt.Errorf("use either caption_tracks or caption_media_id")
		}
		legacy, _ := settings["caption_language"].(string)
		if _, err := youtubeLanguage(legacy); err != nil {
			return result, "caption_language", err
		}
	}
	if err := validateCaptionTracks(result.Tracks); err != nil {
		return result, "caption_tracks", err
	}
	return result, "", nil
}

func parseYouTubeLocalizations(raw any, original string) (map[string]YouTubeLocalization, string, error) {
	var entries map[string]YouTubeLocalization
	if err := decodeLanguageSetting(raw, &entries); err != nil {
		return nil, "localizations", fmt.Errorf("provide a title and optional description for each language")
	}
	if len(entries) > 0 && original == "" {
		return nil, "default_language", fmt.Errorf("choose the original language for translated titles")
	}
	localized := make(map[string]YouTubeLocalization, len(entries))
	for key, entry := range entries {
		code, err := youtubeLanguage(key)
		if err != nil {
			return nil, "localizations", err
		}
		if _, exists := localized[code]; exists || code == original {
			return nil, "localizations", fmt.Errorf("use each language only once, including the original language")
		}
		entry.Title = strings.TrimSpace(entry.Title)
		entry.Description = strings.TrimSpace(entry.Description)
		if entry.Title == "" || utf8.RuneCountInString(entry.Title) > 100 {
			return nil, "localizations", fmt.Errorf("enter a title of 1 to 100 characters for %s", code)
		}
		if err := ValidateYouTubeTitleCharacters(entry.Title); err != nil {
			return nil, "localizations", fmt.Errorf("%s: %w", code, err)
		}
		if err := ValidateYouTubeDescription(entry.Description); err != nil {
			return nil, "localizations", fmt.Errorf("%s: %w", code, err)
		}
		localized[code] = entry
	}
	return localized, "", nil
}

func validateCaptionTracks(tracks []YouTubeCaptionTrack) error {
	seen := map[string]bool{}
	for i := range tracks {
		track := &tracks[i]
		track.MediaID = strings.TrimSpace(track.MediaID)
		if track.MediaID == "" || strings.ContainsAny(track.MediaID, "/:") {
			return fmt.Errorf("choose a caption file from this workspace")
		}
		code, err := youtubeLanguage(track.Language)
		if err != nil {
			return err
		}
		if track.Kind != "" && track.Kind != "standard" {
			return fmt.Errorf("YouTube accepts standard caption uploads only")
		}
		track.Language = code
		track.Name = strings.TrimSpace(track.Name)
		if track.Name == "" {
			track.Name = display.English.Tags().Name(language.Make(code))
		}
		if len(track.Name) > 150 || strings.IndexFunc(track.Name, unicode.IsControl) >= 0 {
			return fmt.Errorf("use a single-line caption name of at most 150 UTF-8 bytes")
		}
		key := code + "\n" + strings.ToLower(track.Name)
		if seen[key] {
			return fmt.Errorf("use a different name for each caption track in %s", code)
		}
		seen[key] = true
	}
	return nil
}
