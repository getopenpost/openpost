package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"maps"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/publicationlink"
	"github.com/openpost/backend/internal/services/publicationsource"
	"github.com/openpost/backend/internal/services/publicationtracking"
	"github.com/uptrace/bun"
)

// Full segment updates from clients predating tracking omit the key. Retain
// the existing choices by canonical ID. An explicit empty list removes them.
func mergeTrackingChoices(ctx context.Context, tx bun.IDB, inputs []PublicationSegmentInput, existing map[string]models.PublicationSegment) error {
	const key = publicationsource.TrackedLinksKey
	for i := range inputs {
		input := &inputs[i]
		if _, ok := input.Settings[key]; ok {
			links, err := publicationsource.ReadTrackedLinks(input.Settings)
			if err != nil {
				return huma.Error400BadRequest(err.Error())
			}
			if len(links) == 0 {
				delete(input.Settings, key)
			}
			continue
		}
		prev, ok := existing[input.ID]
		if !ok {
			continue
		}
		links, err := publicationsource.AllTrackedLinks(prev)
		if err != nil {
			return err
		}
		if len(links) == 0 {
			continue
		}
		inherited := map[string]any{key: links}
		if prev.Body != input.Body {
			inherited, err = remapSharedTrackedLinks(ctx, tx, prev, input.Body, inherited)
			if err != nil {
				return err
			}
			retained, err := publicationsource.ReadTrackedLinks(inherited)
			if err != nil || len(retained) != len(links) {
				return huma.Error409Conflict("The edit changes a tracked URL. Reload the post and choose which links to track.")
			}
		}
		if input.Settings == nil {
			input.Settings = map[string]any{}
		}
		input.Settings[key] = inherited[key]
	}
	return nil
}

// validateTrackedLinkInputs checks new tracking choices before they are stored.
func validateTrackedLinkInputs(ctx context.Context, db bun.IDB, workspaceID string, inputs []PublicationSegmentInput, previous []models.PublicationSegment) error {
	next := make([]map[string]any, 0, len(inputs))
	tracked := false
	for _, input := range inputs {
		next = append(next, input.Settings)
		tracked = tracked || input.Settings[publicationsource.TrackedLinksKey] != nil
	}
	if !tracked {
		return nil
	}
	err := publicationtracking.ValidateAssignments(ctx, db, workspaceID, next, publicationPollSources(previous))
	if errors.Is(err, publicationtracking.ErrUnavailable) || errors.Is(err, publicationsource.ErrTrackedLinks) {
		return huma.Error400BadRequest(err.Error())
	}
	return err
}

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

// remapSharedTrackedLinks follows tracking through a plain-text edit of the
// shared body. Accounts with their own version of this text are left alone.
func remapSharedTrackedLinks(ctx context.Context, db bun.IDB, segment models.PublicationSegment, body string, settings map[string]any) (map[string]any, error) {
	if settings[publicationsource.TrackedLinksKey] == nil {
		return settings, nil
	}
	var rows []struct {
		AccountID string  `bun:"social_account_id"`
		Override  *string `bun:"body_override"`
		SegmentID string  `bun:"publication_segment_id"`
		Sources   string  `bun:"source_overrides_json"`
	}
	if err := db.NewSelect().TableExpr("rendition_segments AS output").
		ColumnExpr("rendition.social_account_id, output.body_override, output.publication_segment_id, output.source_overrides_json").
		Join("JOIN renditions AS rendition ON rendition.id = output.rendition_id").
		Where("rendition.publication_id = ?", segment.PublicationID).Scan(ctx, &rows); err != nil {
		return nil, err
	}
	own := map[string]bool{}
	for _, row := range rows {
		if row.Override != nil && row.SegmentID == segment.ID {
			own[row.AccountID] = true
		}
		for _, source := range readRenditionSourceOverrides(row.Sources) {
			if source.PublicationSegmentID == segment.ID && source.BodyOverride != nil {
				own[row.AccountID] = true
			}
		}
	}
	next := maps.Clone(settings)
	if err := publicationsource.RemapTrackedLinks(segment.Body, body, next, func(accountID string) bool { return own[accountID] }); err != nil {
		return nil, huma.Error400BadRequest(err.Error())
	}
	return next, nil
}
