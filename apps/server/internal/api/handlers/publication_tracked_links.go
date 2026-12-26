package handlers

import (
	"encoding/json"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/publicationlink"
	"github.com/openpost/backend/internal/services/publicationsource"
)

func trackedLinkIssue(rendition models.Rendition, segmentID string, err error) capabilities.ValidationIssue {
	issue := capabilities.ValidationIssue{Code: "tracked_link_invalid", Message: err.Error(), Severity: "error", Provider: rendition.Platform, OutputProfile: rendition.OutputProfile, Field: publicationsource.TrackedLinksKey, SegmentID: segmentID, Scope: capabilities.SettingScopeDestination, ScopeID: rendition.ID}
	if segmentID != "" {
		issue.Scope, issue.ScopeID = capabilities.SettingScopeSegment, segmentID
	}
	return issue
}

// projectTrackedLinkCard points the automatic link card at the same tracked
// address as the text. Custom and legacy card choices keep their own URL.
func projectTrackedLinkCard(segment RenditionSegmentResponse, rendition models.Rendition, canonical []models.PublicationSegment, joined bool) RenditionSegmentResponse {
	if !publicationsource.HasTrackedLinks(canonical) {
		return segment
	}
	body, _, err := publicationsource.ResolveOutgoing(canonical, segment.PublicationSegmentID, mustJSON(segment.SourceOverrides), segment.BodyOverride, segment.Settings, joined, rendition.SocialAccountID)
	if err != nil {
		return segment
	}
	for _, source := range canonical {
		if source.ID != segment.PublicationSegmentID {
			continue
		}
		var values, destination map[string]any
		_ = json.Unmarshal([]byte(source.SettingsJSON), &values)
		_ = json.Unmarshal([]byte(rendition.SettingsJSON), &destination)
		if values[publicationlink.SettingsKey] == nil {
			return segment
		}
		if settings, err := publicationlink.ResolveEffective(values, rendition.SocialAccountID, rendition.Platform, body, destination, segment.Settings, len(segment.Media)); err == nil {
			segment.Settings = settings
		}
	}
	return segment
}
