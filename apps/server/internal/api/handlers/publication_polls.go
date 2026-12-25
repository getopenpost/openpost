package handlers

import (
	"encoding/json"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/publicationpoll"
)

func publicationPollSources(segments []models.PublicationSegment) []map[string]any {
	sources := make([]map[string]any, 0, len(segments))
	for _, segment := range segments {
		var values map[string]any
		_ = json.Unmarshal([]byte(segment.SettingsJSON), &values)
		sources = append(sources, values)
	}
	return sources
}

func validatePublicationPoll(rendition models.Rendition, segment RenditionSegmentResponse, canonical []models.PublicationSegment, segmentCount int) []capabilities.ValidationIssue {
	var pollErr error
	code := "poll_resolution_required"
	if segmentCount == 1 && len(canonical) > 1 {
		_, _, pollErr = publicationpoll.ResolveJoined(publicationPollSources(canonical), rendition.SocialAccountID, rendition.Platform, rendition.OutputProfile, segment.Body, segment.Settings)
		code = "poll_join_conflict"
	} else {
		for _, source := range canonical {
			if source.ID != segment.PublicationSegmentID {
				continue
			}
			var values map[string]any
			_ = json.Unmarshal([]byte(source.SettingsJSON), &values)
			_, _, pollErr = publicationpoll.Resolve(values, rendition.SocialAccountID, rendition.Platform, rendition.OutputProfile, segment.Body, segment.Settings)
			break
		}
	}
	if pollErr == nil {
		return validatePublicationLink(rendition, segment, canonical, segmentCount)
	}
	return []capabilities.ValidationIssue{{Code: code, Message: pollErr.Error(), Severity: "error", Provider: rendition.Platform, Field: "poll", SegmentID: segment.ID, Scope: capabilities.SettingScopeSegment, ScopeID: segment.ID}}
}
