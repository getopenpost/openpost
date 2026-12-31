// Package renditions owns the version of a post that every account gets.
//
// A post stores its shared content once, as sources. Each account's version
// stores what that account decided for itself, plus the result it would
// publish. Only this package works out that result, always from the shared
// content and the account's own decisions, and only this package writes it.
// Rows keep their identity across saves, because jobs, automations, analytics
// and prepared uploads refer to them.
package renditions

import (
	"encoding/json"
	"slices"
	"strings"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/posttext"
	"github.com/openpost/backend/internal/services/publications"
	"github.com/openpost/backend/internal/services/publicationsource"
	"github.com/openpost/backend/internal/textcards"
)

type (
	SourceInput    = publications.PublicationSegmentInput
	VariantInput   = publications.RenditionInput
	OutputInput    = publications.RenditionSegmentInput
	MediaInput     = publications.PublicationMediaInput
	SourceOverride = publications.RenditionSourceOverride
)

const attachmentRole = "attachment"

// Post is one publication with its shared content and every account's version.
type Post struct {
	Publication models.Publication
	Sources     []Source
	Variants    []Variant
}

// Source is one shared part of a post: the post itself, or one post of a thread.
type Source struct {
	models.PublicationSegment
	Media []models.PublicationSegmentMedia
}

// Variant is one account's version of a post.
type Variant struct {
	models.Rendition
	Outputs []Output
}

// Output is one post that an account publishes.
type Output struct {
	models.RenditionSegment
	Media []models.RenditionSegmentMedia
}

// Target names a variant by the destination it publishes to, which is what
// clients can name too. It never changes while the destination exists.
type Target struct {
	SocialAccountID string
	Key             string
}

func (variant Variant) Target() Target {
	return Target{SocialAccountID: variant.SocialAccountID, Key: variant.TargetKey}
}

// Delivered reports whether the network already has this version, some of it,
// or may have it. A save never changes it: the post out there would no longer
// match, and sending it again would post it twice.
func (variant Variant) Delivered() bool {
	delivered := func(status string) bool {
		return status == models.RenditionStatusPublished || status == models.RenditionStatusPublishing
	}
	return delivered(variant.Status) || slices.ContainsFunc(variant.Outputs, func(output Output) bool { return delivered(output.Status) })
}

// SourceRows returns the shared content as stored rows, in order.
func SourceRows(sources []Source) []models.PublicationSegment {
	rows := make([]models.PublicationSegment, len(sources))
	for i, source := range sources {
		rows[i] = source.PublicationSegment
	}
	return rows
}

// MediaIDs lists every file that the shared content and the versions carry.
func (post *Post) MediaIDs() []string {
	var ids []string
	for _, source := range post.Sources {
		for _, media := range source.Media {
			ids = append(ids, media.MediaID)
		}
	}
	for _, variant := range post.Variants {
		for _, output := range variant.Outputs {
			for _, media := range output.Media {
				ids = append(ids, media.MediaID)
			}
			for _, override := range ReadSourceOverrides(output.SourceOverridesJSON) {
				for _, media := range override.Media {
					ids = append(ids, media.MediaID)
				}
			}
		}
	}
	return ids
}

// CardIDs lists the generated text cards of every version.
func (post *Post) CardIDs() []string {
	var ids []string
	for _, variant := range post.Variants {
		for _, output := range variant.Outputs {
			for _, card := range output.Cards() {
				ids = append(ids, card.MediaID)
			}
		}
	}
	return ids
}

// mentions lists the selections in the shared content, in what accounts wrote
// themselves, and in native captions. Unreadable ones were refused before.
func (post *Post) mentions() []*posttext.Mentions {
	var found []*posttext.Mentions
	add := func(settingsJSON string) map[string]any {
		settings := decodeSettings(settingsJSON)
		if mentions, err := posttext.Read(settings); err == nil && mentions != nil {
			found = append(found, mentions)
		}
		return settings
	}
	for _, source := range post.Sources {
		add(source.SettingsJSON)
	}
	for _, variant := range post.Variants {
		for _, output := range variant.Outputs {
			settings := add(output.SettingsJSON)
			if caption, err := publicationsource.ReadCaptionMentions(settings); err == nil && caption != nil {
				found = append(found, caption.Mentions)
			}
			for _, override := range ReadSourceOverrides(output.SourceOverridesJSON) {
				found = append(found, override.Mentions)
			}
		}
	}
	return found
}

// Clone copies the post so that a save can be compared with what is stored.
func (post *Post) Clone() *Post {
	next := &Post{Publication: post.Publication, Sources: slices.Clone(post.Sources), Variants: slices.Clone(post.Variants)}
	for i := range next.Variants {
		next.Variants[i].Outputs = slices.Clone(next.Variants[i].Outputs)
	}
	return next
}

// Attachments returns the media someone chose, without generated text cards.
func (output Output) Attachments() []models.RenditionSegmentMedia {
	return slices.DeleteFunc(slices.Clone(output.Media), isCard)
}

// Cards returns the generated text cards of an output.
func (output Output) Cards() []models.RenditionSegmentMedia {
	return slices.DeleteFunc(slices.Clone(output.Media), func(media models.RenditionSegmentMedia) bool { return !isCard(media) })
}

func isCard(media models.RenditionSegmentMedia) bool { return media.Role == textcards.MediaRole }

// joins reports whether an output carries every source instead of one.
func joins(outputCount, sourceCount int) bool { return outputCount == 1 && sourceCount > 1 }

// ReadSourceOverrides decodes the per-source decisions of a joined output.
func ReadSourceOverrides(value string) []SourceOverride {
	var sources []publicationsource.RenditionSourceOverride
	_ = json.Unmarshal([]byte(value), &sources)
	return sources
}

func decodeSettings(value string) map[string]any {
	var settings map[string]any
	_ = json.Unmarshal([]byte(value), &settings)
	return settings
}

func encodeSettings(settings map[string]any) string {
	if len(settings) == 0 {
		return "{}"
	}
	data, err := json.Marshal(settings)
	if err != nil {
		return "{}"
	}
	return string(data)
}

func encodeSourceOverrides(sources []SourceOverride) string {
	if len(sources) == 0 {
		return "[]"
	}
	data, err := json.Marshal(sources)
	if err != nil {
		return "[]"
	}
	return string(data)
}

func mediaRole(role string) string {
	if strings.TrimSpace(role) == "" {
		return attachmentRole
	}
	return role
}
