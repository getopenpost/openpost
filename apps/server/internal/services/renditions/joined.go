package renditions

import (
	"strings"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/posttext"
)

// Some networks take a thread as one post. That output joins every source,
// and may still decide about the text and media of each one separately.

func joinedBody(sources []Source) string {
	bodies := make([]string, 0, len(sources))
	for _, source := range sources {
		if body := strings.TrimSpace(source.Body); body != "" {
			bodies = append(bodies, body)
		}
	}
	return strings.Join(bodies, "\n\n")
}

// joinedMedia attaches a file once, however many sources carry it. The first
// source that does owns its alt text and settings.
func joinedMedia(sources []Source) []MediaInput {
	media := make([]MediaInput, 0, len(sources))
	for _, source := range sources {
		media = append(media, sourceMedia(source)...)
	}
	return uniqueMedia(media)
}

func uniqueMedia(media []MediaInput) []MediaInput {
	out := make([]MediaInput, 0, len(media))
	seen := make(map[string]bool, len(media))
	for _, item := range media {
		if !seen[item.MediaID] {
			seen[item.MediaID] = true
			out = append(out, item)
		}
	}
	return out
}

func sourceMedia(source Source) []MediaInput {
	media := make([]MediaInput, 0, len(source.Media))
	for _, row := range source.Media {
		media = append(media, MediaInput{
			MediaID: row.MediaID, Role: row.Role, AltText: row.AltText,
			ThumbnailTimestampMS: row.ThumbnailTimestampMS, Settings: decodeSettings(row.SettingsJSON),
		})
	}
	return media
}

// resolveSourceOverrides checks the per-source decisions of a joined output
// and fills in the text and media they add up to.
func (a *Authoring) resolveSourceOverrides(input OutputInput) (OutputInput, error) {
	if len(a.Sources) < 2 {
		return input, invalid("source overrides require a joined publication")
	}
	resolved := make([]SourceOverride, len(input.SourceOverrides))
	bySource := make(map[string]SourceOverride, len(input.SourceOverrides))
	for i, override := range input.SourceOverrides {
		index, found := a.findSource(override.PublicationSegmentID)
		if !found {
			return input, invalid("source override does not match a canonical publication segment")
		}
		source := a.Sources[index]
		if _, repeated := bySource[source.ID]; repeated {
			return input, invalid("each joined source may appear only once")
		}
		override, err := a.resolveOverrideText(override, source.PublicationSegment)
		if err != nil {
			return input, invalidErr(err)
		}
		override.PublicationSegmentID = source.ID
		if override.MediaInherited {
			override.Media = nil
		}
		resolved[i] = override
		bySource[source.ID] = override
	}
	input.SourceOverrides = resolved
	var bodies []string
	var media []MediaInput
	inherited := true
	for _, source := range a.Sources {
		override, found := bySource[source.ID]
		body := source.Body
		if found && override.BodyOverride != nil {
			body = *override.BodyOverride
		}
		if body = strings.TrimSpace(body); body != "" {
			bodies = append(bodies, body)
		}
		if found && !override.MediaInherited {
			inherited = false
			media = append(media, override.Media...)
		} else {
			media = append(media, sourceMedia(source)...)
		}
	}
	body := strings.Join(bodies, "\n\n")
	input.Body, input.BodyOverride = body, &body
	input.Media, input.MediaInherited = uniqueMedia(media), &inherited
	return input, nil
}

// resolveOverrideText keeps mentions attached to text that one source changed.
func (a *Authoring) resolveOverrideText(override SourceOverride, source models.PublicationSegment) (SourceOverride, error) {
	body := source.Body
	if override.BodyOverride != nil {
		body = *override.BodyOverride
		if override.Mentions == nil && !a.settled {
			inherited, err := posttext.Read(decodeSettings(source.SettingsJSON))
			if err != nil {
				return override, err
			}
			if override.Mentions, err = posttext.Remap(source.Body, body, inherited); err != nil {
				return override, err
			}
		}
	}
	if err := posttext.Validate(body, override.Mentions); err != nil {
		return override, err
	}
	if override.Mentions != nil && override.BodyOverride == nil {
		override.BodyOverride = &body
	}
	return override, nil
}

// joinOutputs turns one version per source into a single joined output that
// remembers every source's own decisions.
func (a *Authoring) joinOutputs(outputs []OutputInput) (OutputInput, error) {
	joined := outputs[0]
	joined.PublicationSegmentID = a.Sources[0].ID
	joined.Body, joined.BodyOverride, joined.Media, joined.MediaInherited = "", nil, nil, nil
	joined.SourceOverrides, joined.Settings = nil, joinComments(outputs)
	_, shared := splitComment(joined.Settings)
	for position, output := range outputs {
		if len(output.SourceOverrides) > 0 {
			return joined, invalid("A joined text card accepts one source_overrides list")
		}
		_, own := splitComment(output.Settings)
		if encodeSettings(own) != encodeSettings(shared) {
			return joined, invalid("Joined text cards require the same destination segment settings")
		}
		index, found := a.sourceFor(position, output.PublicationSegmentID)
		if !found {
			return joined, invalid("Text card source does not match the publication")
		}
		source := a.Sources[index]
		body, _ := TextOverride(output.BodyOverride, output.Body, source.Body)
		joined.SourceOverrides = append(joined.SourceOverrides, SourceOverride{
			PublicationSegmentID: source.ID, BodyOverride: body,
			MediaInherited: inheritsMedia(output, sourceMedia(source)), Media: output.Media,
		})
	}
	return joined, nil
}
