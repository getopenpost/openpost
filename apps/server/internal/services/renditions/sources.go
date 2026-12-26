package renditions

import (
	"errors"
	"maps"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/posttext"
	"github.com/openpost/backend/internal/services/publications"
	"github.com/openpost/backend/internal/services/publicationsource"
)

var errTrackedURLChanged = errors.New("The edit changes a tracked URL. Reload the post and choose which links to track.") //nolint:staticcheck,revive // Shown to people as written.

// WriteSources replaces the shared content of a post. A source keeps its ID
// when the client names it, or names nothing and keeps its place, so that
// accounts following it still do.
func (post *Post) WriteSources(inputs []SourceInput, now time.Time) ([]Source, error) {
	if len(inputs) == 0 {
		inputs = []SourceInput{{Body: post.Publication.SourceText, Title: post.Publication.Title, URL: post.Publication.SourceURL}}
	}
	stored := post.matchSources(inputs)
	sources := make([]Source, 0, len(inputs))
	for position, input := range inputs {
		if err := CheckMediaRoles(input.Media); err != nil {
			return nil, err
		}
		previous := Source{}
		if stored[position] >= 0 {
			previous = post.Sources[stored[position]]
		}
		settings, err := posttext.PreserveSettings(previous.Body, input.Body, decodeSettings(previous.SettingsJSON), input.Settings)
		if err != nil {
			return nil, invalidErr(err)
		}
		if settings, err = post.keepTrackedLinks(previous, input.Body, settings); err != nil {
			return nil, err
		}
		source := Source{PublicationSegment: previous.PublicationSegment}
		if source.ID == "" {
			source.ID, source.PublicationID, source.CreatedAt = uuid.NewString(), post.Publication.ID, now
		}
		source.Position = position
		source.Body, source.Title, source.Description, source.URL = input.Body, input.Title, input.Description, input.URL
		source.SettingsJSON = keepJSON(previous.SettingsJSON, encodeSettings(settings))
		source.UpdatedAt = now
		for order, item := range uniqueMedia(input.Media) {
			source.Media = append(source.Media, models.PublicationSegmentMedia{
				SegmentID: source.ID, MediaID: item.MediaID, Role: mediaRole(item.Role), DisplayOrder: order,
				AltText: item.AltText, ThumbnailTimestampMS: item.ThumbnailTimestampMS, SettingsJSON: encodeSettings(item.Settings),
			})
		}
		sources = append(sources, source)
	}
	return sources, nil
}

// matchSources finds the stored source behind every input, or -1.
func (post *Post) matchSources(inputs []SourceInput) []int {
	matched := make([]int, len(inputs))
	taken := make(map[int]bool, len(inputs))
	for i, input := range inputs {
		matched[i] = -1
		id := strings.TrimSpace(input.ID)
		for index, source := range post.Sources {
			if id != "" && source.ID == id && !taken[index] {
				matched[i], taken[index] = index, true
			}
		}
	}
	for i, input := range inputs {
		if strings.TrimSpace(input.ID) == "" && i < len(post.Sources) && !taken[i] {
			matched[i], taken[i] = i, true
		}
	}
	return matched
}

// WriteFirstBody changes only the text of the first source, for clients that
// know a post as one piece of text.
func (post *Post) WriteFirstBody(body string, now time.Time) ([]Source, error) {
	if len(post.Sources) == 0 {
		return post.WriteSources(nil, now)
	}
	sources := append([]Source(nil), post.Sources...)
	first := sources[0]
	stored := decodeSettings(first.SettingsJSON)
	plain := maps.Clone(stored)
	delete(plain, posttext.SettingsKey)
	settings, err := posttext.PreserveSettings(first.Body, body, stored, plain)
	if err != nil {
		return nil, invalidErr(err)
	}
	if settings, err = post.moveTrackedLinks(first, body, settings); err != nil {
		return nil, err
	}
	first.Body, first.SettingsJSON, first.UpdatedAt = body, keepJSON(first.SettingsJSON, encodeSettings(settings)), now
	sources[0] = first
	return sources, nil
}

// keepTrackedLinks retains tracking for clients that never mention it. An
// explicit empty list removes it.
func (post *Post) keepTrackedLinks(previous Source, body string, settings map[string]any) (map[string]any, error) {
	const key = publicationsource.TrackedLinksKey
	if _, explicit := settings[key]; explicit {
		links, err := publicationsource.ReadTrackedLinks(settings)
		if err != nil {
			return nil, invalidErr(err)
		}
		if len(links) == 0 {
			settings = maps.Clone(settings)
			delete(settings, key)
		}
		return settings, nil
	}
	if previous.ID == "" {
		return settings, nil
	}
	links, err := publicationsource.AllTrackedLinks(previous.PublicationSegment)
	if err != nil || len(links) == 0 {
		return settings, err
	}
	kept := map[string]any{key: links}
	if previous.Body != body {
		if kept, err = post.moveTrackedLinks(previous, body, kept); err != nil {
			return nil, err
		}
		if moved, err := publicationsource.ReadTrackedLinks(kept); err != nil || len(moved) != len(links) {
			return nil, publications.NewError(publications.ErrorInvalidLifecycleState, errTrackedURLChanged)
		}
	}
	settings = maps.Clone(settings)
	if settings == nil {
		settings = map[string]any{}
	}
	settings[key] = kept[key]
	return settings, nil
}

// moveTrackedLinks follows tracking through an edit of the shared text.
// Accounts with their own version of that text are left alone.
func (post *Post) moveTrackedLinks(source Source, body string, settings map[string]any) (map[string]any, error) {
	if settings[publicationsource.TrackedLinksKey] == nil {
		return settings, nil
	}
	own := map[string]bool{}
	for _, variant := range post.Variants {
		for _, output := range variant.Outputs {
			if output.BodyOverride != nil && output.PublicationSegmentID == source.ID {
				own[variant.SocialAccountID] = true
			}
			for _, override := range ReadSourceOverrides(output.SourceOverridesJSON) {
				if override.PublicationSegmentID == source.ID && override.BodyOverride != nil {
					own[variant.SocialAccountID] = true
				}
			}
		}
	}
	next := maps.Clone(settings)
	if err := publicationsource.RemapTrackedLinks(source.Body, body, next, func(accountID string) bool { return own[accountID] }); err != nil {
		return nil, invalidErr(err)
	}
	return next, nil
}
