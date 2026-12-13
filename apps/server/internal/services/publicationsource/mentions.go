package publicationsource

import (
	"encoding/json"
	"strings"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/posttext"
)

// ResolveMentions follows exactly the same source and whole-output decisions as
// AuthoredBody. Generated provider data never enters stored source authorship.
func ResolveMentions(canonical []models.PublicationSegment, sourceID, overridesJSON string, wholeOverride *string, settings map[string]any, joined bool) (string, *posttext.Projection, error) {
	return ResolveOutgoing(canonical, sourceID, overridesJSON, wholeOverride, settings, joined, "")
}

// ResolveOutgoing is ResolveMentions with one account's tracked URLs in place.
// An empty account ID keeps the authored URLs.
func ResolveOutgoing(canonical []models.PublicationSegment, sourceID, overridesJSON string, wholeOverride *string, settings map[string]any, joined bool, accountID string) (string, *posttext.Projection, error) {
	var overrides []RenditionSourceOverride
	if strings.TrimSpace(overridesJSON) != "" {
		if err := json.Unmarshal([]byte(overridesJSON), &overrides); err != nil {
			return "", nil, posttext.ErrInvalid
		}
	}
	if joined || len(overrides) > 0 {
		return joinedMentions(canonical, sourceID, overrides, wholeOverride, settings, accountID)
	}
	for _, source := range canonical {
		if source.ID != sourceID {
			continue
		}
		value, err := sourceMentionValue(source, nil)
		if err != nil {
			return "", nil, err
		}
		if wholeOverride != nil {
			value.Body = *wholeOverride
			value.Mentions, err = posttext.Read(settings)
			if err != nil {
				return "", nil, err
			}
		}
		return trackedMentionProjection(value, source, accountID)
	}
	// A destination-only segment has no canonical source; like AuthoredBody,
	// its whole-output override is the complete authored text.
	mentions, err := posttext.Read(settings)
	if err == nil && wholeOverride != nil {
		return singleMentionProjection(posttext.Value{Body: *wholeOverride, Mentions: mentions})
	}
	if err != nil || mentions != nil {
		return "", nil, posttext.ErrInvalid
	}
	return "", nil, nil
}

func joinedMentions(canonical []models.PublicationSegment, sourceID string, overrides []RenditionSourceOverride, wholeOverride *string, settings map[string]any, accountID string) (string, *posttext.Projection, error) {
	if len(overrides) == 0 && wholeOverride != nil {
		mentions, err := posttext.Read(settings)
		if err != nil {
			return "", nil, err
		}
		return wholeOutputMentions(canonical, sourceID, posttext.Value{Body: *wholeOverride, Mentions: mentions}, accountID)
	}
	byID := make(map[string]RenditionSourceOverride, len(overrides))
	for _, override := range overrides {
		byID[override.PublicationSegmentID] = override
	}
	values := make([]posttext.Value, 0, len(canonical))
	for _, source := range canonical {
		var override *RenditionSourceOverride
		if value, ok := byID[source.ID]; ok {
			override = &value
		}
		value, err := sourceMentionValue(source, override)
		if err != nil {
			return "", nil, err
		}
		links, err := SourceTrackedLinks(source, accountID)
		if err != nil {
			return "", nil, err
		}
		if value, err = projectTrackedLinks(value, links); err != nil {
			return "", nil, err
		}
		values = append(values, value)
	}
	return posttext.Join(values)
}

// A whole-output override replaces every source. Its tracking belongs to the
// source that owns the output; tracking left on any other source is stale.
func wholeOutputMentions(canonical []models.PublicationSegment, sourceID string, value posttext.Value, accountID string) (string, *posttext.Projection, error) {
	var owned []TrackedLink
	for _, source := range canonical {
		links, err := SourceTrackedLinks(source, accountID)
		if err != nil {
			return "", nil, err
		}
		if source.ID == sourceID {
			owned = links
		} else if len(links) > 0 {
			return "", nil, ErrTrackedLinkText
		}
	}
	value, err := projectTrackedLinks(value, owned)
	if err != nil {
		return "", nil, err
	}
	return singleMentionProjection(value)
}

func trackedMentionProjection(value posttext.Value, source models.PublicationSegment, accountID string) (string, *posttext.Projection, error) {
	links, err := SourceTrackedLinks(source, accountID)
	if err != nil {
		return "", nil, err
	}
	if err := posttext.Validate(value.Body, value.Mentions); err != nil {
		return "", nil, err
	}
	if value, err = projectTrackedLinks(value, links); err != nil {
		return "", nil, err
	}
	return singleMentionProjection(value)
}

func sourceMentionValue(source models.PublicationSegment, override *RenditionSourceOverride) (posttext.Value, error) {
	var settings map[string]any
	_ = json.Unmarshal([]byte(source.SettingsJSON), &settings)
	mentions, err := posttext.Read(settings)
	if err != nil {
		return posttext.Value{}, err
	}
	value := posttext.Value{Body: source.Body, Mentions: mentions}
	if override != nil && override.BodyOverride != nil {
		value.Body = *override.BodyOverride
		value.Mentions = override.Mentions
	}
	return value, posttext.Validate(value.Body, value.Mentions)
}
func singleMentionProjection(value posttext.Value) (string, *posttext.Projection, error) {
	if err := posttext.Validate(value.Body, value.Mentions); err != nil {
		return "", nil, err
	}
	if value.Mentions == nil {
		return value.Body, nil, nil
	}
	return value.Body, &posttext.Projection{Mentions: *value.Mentions}, nil
}

// DeliveryMentions is the shared validation and provider-write projection.
func DeliveryMentions(canonical []models.PublicationSegment, sourceID, overridesJSON string, wholeOverride *string, settings map[string]any, joined bool, delivered, provider, authority, accountID string) (*posttext.Projection, error) {
	_, projection, err := DeliveryText(canonical, sourceID, overridesJSON, wholeOverride, settings, joined, delivered, provider, authority, accountID)
	return projection, err
}

// DeliveryText keeps stored authorship intact while projecting reusable mention
// snapshots and tracked URLs for reads, validation, text cards and the
// provider-write plan.
func DeliveryText(canonical []models.PublicationSegment, sourceID, overridesJSON string, wholeOverride *string, settings map[string]any, joined bool, delivered, provider, authority, accountID string) (string, *posttext.Projection, error) {
	body, projection, err := ResolveMentions(canonical, sourceID, overridesJSON, wholeOverride, settings, joined)
	if err != nil {
		return "", nil, err
	}
	outgoing := body
	if HasTrackedLinks(canonical) {
		if outgoing, projection, err = ResolveOutgoing(canonical, sourceID, overridesJSON, wholeOverride, settings, joined, accountID); err != nil {
			return "", nil, err
		}
	}
	projected, projection, err := posttext.ForDestination(outgoing, provider, authority, projection)
	if err != nil {
		return "", nil, err
	}
	if projected != body {
		switch {
		case strings.HasPrefix(delivered, body):
			delivered = projected + strings.TrimPrefix(delivered, body)
		case strings.HasPrefix(delivered, strings.TrimSpace(body)):
			delivered = strings.TrimSpace(projected) + strings.TrimPrefix(delivered, strings.TrimSpace(body))
		case strings.HasPrefix(delivered, projected), strings.HasPrefix(delivered, strings.TrimSpace(projected)):
		default:
			return "", nil, posttext.ErrInvalid
		}
	}
	projection, err = posttext.ForDelivery(projected, delivered, provider, authority, projection)
	return delivered, projection, err
}
