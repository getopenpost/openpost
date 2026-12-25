package handlers

import (
	"encoding/json"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/publicationlink"
	"github.com/openpost/backend/internal/services/publicationsource"
)

func validatePublicationLink(rendition models.Rendition, segment RenditionSegmentResponse, canonical []models.PublicationSegment, outputCount int) []capabilities.ValidationIssue {
	for _, source := range canonical {
		if source.ID != segment.PublicationSegmentID {
			continue
		}
		var values map[string]any
		_ = json.Unmarshal([]byte(source.SettingsJSON), &values)
		body := publicationsource.AuthoredBody(source, canonical, mustJSON(segment.SourceOverrides), segment.BodyOverride, outputCount == 1 && len(canonical) > 1)
		var destination map[string]any
		_ = json.Unmarshal([]byte(rendition.SettingsJSON), &destination)
		_, err := publicationlink.ResolveEffective(values, rendition.SocialAccountID, rendition.Platform, body, destination, segment.Settings, len(segment.Media))
		if err != nil {
			return []capabilities.ValidationIssue{{Code: "link_choice_invalid", Message: err.Error(), Severity: "error", Provider: rendition.Platform, Field: "url", SegmentID: segment.ID, Scope: capabilities.SettingScopeSegment, ScopeID: segment.ID}}
		}
	}
	return nil
}
