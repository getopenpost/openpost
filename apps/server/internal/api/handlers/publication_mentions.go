package handlers

import (
	"errors"
	"maps"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/posttext"
	"github.com/openpost/backend/internal/services/publicationsource"
)

func validatePublicationMentions(rendition models.Rendition, account models.SocialAccount, segment RenditionSegmentResponse, canonical []models.PublicationSegment, outputCount int) []capabilities.ValidationIssue {
	_, err := publicationsource.DeliveryMentions(canonical, segment.PublicationSegmentID, mustJSON(segment.SourceOverrides), segment.BodyOverride, segment.Settings, outputCount == 1 && len(canonical) > 1, segment.Body, rendition.Platform, account.InstanceURL, rendition.SocialAccountID)
	if err == nil {
		_, _, err = publicationsource.DeliveryCaption(segment.Settings, rendition.Platform, account.InstanceURL)
	}
	if err == nil {
		return nil
	}
	if errors.Is(err, publicationsource.ErrTrackedLinks) || errors.Is(err, publicationsource.ErrTrackedLinkText) {
		return []capabilities.ValidationIssue{trackedLinkIssue(rendition, segment.ID, err)}
	}
	return []capabilities.ValidationIssue{{Code: "mention_choice_invalid", Message: err.Error(), Severity: "error", Provider: rendition.Platform, Field: "mentions", SegmentID: segment.ID, Scope: capabilities.SettingScopeSegment, ScopeID: segment.ID}}
}

func projectSegmentMentionText(segment RenditionSegmentResponse, rendition models.Rendition, account models.SocialAccount, canonical []models.PublicationSegment, outputCount int) RenditionSegmentResponse {
	body, _, err := publicationsource.DeliveryText(canonical, segment.PublicationSegmentID, mustJSON(segment.SourceOverrides), segment.BodyOverride, segment.Settings, outputCount == 1 && len(canonical) > 1, segment.Body, rendition.Platform, account.InstanceURL, rendition.SocialAccountID)
	if err == nil {
		segment.Description = posttext.ProjectEquivalentText(segment.Description, segment.Body, body)
		if body != segment.Body {
			segment.Settings = maps.Clone(segment.Settings)
			for _, key := range []string{"description", "video_description"} {
				if value, ok := segment.Settings[key].(string); ok {
					segment.Settings[key] = posttext.ProjectEquivalentText(value, segment.Body, body)
				}
			}
		}
		segment.Body = body
		segment = projectTrackedLinkCard(segment, rendition, canonical, outputCount == 1 && len(canonical) > 1)
	}
	if field, caption, err := publicationsource.DeliveryCaption(segment.Settings, rendition.Platform, account.InstanceURL); err == nil && field != "" {
		segment.Description = caption
		segment.Settings = maps.Clone(segment.Settings)
		segment.Settings[field] = caption
	}
	return segment
}

func projectRenditionMentionText(output RenditionResponse, rendition models.Rendition, account models.SocialAccount, canonical []models.PublicationSegment) RenditionResponse {
	for i, segment := range output.Segments {
		output.Segments[i] = projectSegmentMentionText(segment, rendition, account, canonical, len(output.Segments))
		if i == 0 && (output.Description == segment.Description || segment.Settings[publicationsource.CaptionMentionsKey] != nil) {
			output.Description = output.Segments[i].Description
		}
	}
	if len(output.Segments) > 0 {
		output.Body = output.Segments[0].Body
	}
	return output
}
