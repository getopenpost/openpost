package settingx

import "strings"

// CaptionMediaIDs extracts local media references from decoded rendition
// settings, including incomplete drafts. Publishing validates the entire track.
func CaptionMediaIDs(settings map[string]any) []string {
	tracks, _ := settings["caption_tracks"].([]any)
	var ids []string
	for _, item := range tracks {
		track, _ := item.(map[string]any)
		id, _ := track["media_id"].(string)
		if id = strings.TrimSpace(id); id != "" && !strings.ContainsAny(id, ":/") {
			ids = append(ids, id)
		}
	}
	return ids
}
