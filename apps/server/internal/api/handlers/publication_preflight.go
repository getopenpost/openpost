package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/publicationpreflight"
	"github.com/openpost/backend/internal/services/publicationsource"
	renditionservice "github.com/openpost/backend/internal/services/renditions"
	"github.com/openpost/backend/internal/services/voiceprofiles"
	"github.com/openpost/backend/internal/services/workspaceaccess"
)

type PreflightPublicationInput struct {
	Body struct {
		PublicationID    string                `json:"publication_id,omitempty" doc:"Saved post being edited. Requires expected_revision."`
		ExpectedRevision int                   `json:"expected_revision,omitempty" minimum:"1"`
		DisclosureReview bool                  `json:"disclosure_review,omitempty"`
		Draft            CreatePublicationBody `json:"draft" doc:"Current composer snapshot including unsaved edits and segment references."`
	}
}

type PreflightPublicationOutput struct {
	Body publicationpreflight.PreflightResult
}

func (h *PublicationHandler) SetPreflight(service *publicationpreflight.Service) {
	if service != nil {
		h.preflight = service
	}
}

func (h *PublicationHandler) registerPreflight(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "preflight-publication", Method: http.MethodPost, Path: "/publications/preflight",
		Summary: "Check a draft for possible omissions", Description: "Advisory only. Never saves the snapshot or changes provider readiness. Checks placeholders even without a configured decision model.",
		Tags: []string{tagPublications}, Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)}, Errors: []int{400, 403, 404, 409},
	}, h.checkDraft)
}

func (h *PublicationHandler) checkDraft(ctx context.Context, input *PreflightPublicationInput) (*PreflightPublicationOutput, error) {
	user := middleware.GetUserID(ctx)
	body := input.Body
	draft := body.Draft
	if err := requireWorkspaceLevel(ctx, h.db, draft.WorkspaceID, user, workspaceaccess.LevelEdit); err != nil {
		return nil, err
	}
	voiceID, saved, err := h.savedPreflightContext(ctx, input, user)
	if err != nil {
		return nil, err
	}
	normalizePublicationCreateBody(&draft)
	ids := uniqueNonEmpty(renditionAccountIDs(draft.Renditions))
	accounts, err := h.loadAccounts(ctx, draft.WorkspaceID, ids)
	if err != nil {
		return nil, err
	}
	if err := h.validateMediaBelongsToWorkspace(ctx, draft.WorkspaceID, allPublicationMediaIDs(draft.Media, draft.Segments, draft.Renditions)); err != nil {
		return nil, err
	}
	voices, err := voiceprofiles.New(h.db).Resolve(ctx, voiceprofiles.ResolveInput{WorkspaceID: draft.WorkspaceID, AccountIDs: ids, PublicationVoiceProfileID: voiceID})
	if err != nil && !errors.Is(err, voiceprofiles.ErrDefaultRequired) && !errors.Is(err, voiceprofiles.ErrNotFound) {
		return nil, huma.Error500InternalServerError("failed to resolve voice profiles")
	}
	sources := make([]renditionservice.Source, len(draft.Segments))
	seen := map[string]bool{}
	for i, source := range draft.Segments {
		if strings.TrimSpace(source.ID) == "" || seen[source.ID] {
			return nil, huma.Error400BadRequest("each draft segment needs a unique id")
		}
		seen[source.ID] = true
		sources[i].PublicationSegment = models.PublicationSegment{ID: source.ID, Position: i, Body: source.Body, Title: source.Title, Description: source.Description, URL: source.URL, SettingsJSON: mustJSON(source.Settings)}
		for _, item := range source.Media {
			sources[i].Media = append(sources[i].Media, models.PublicationSegmentMedia{MediaID: item.MediaID, Role: item.Role, AltText: item.AltText, ThumbnailTimestampMS: item.ThumbnailTimestampMS, SettingsJSON: mustJSON(item.Settings)})
		}
	}
	variants, err := h.preflightDestinations(ctx, draft, accounts, sources, saved, voices)
	if err != nil {
		return nil, err
	}
	return &PreflightPublicationOutput{Body: h.preflight.Check(ctx, draft.WorkspaceID, user, variants, body.DisclosureReview)}, nil
}

func (h *PublicationHandler) savedPreflightContext(ctx context.Context, input *PreflightPublicationInput, user string) (string, []models.Rendition, error) {
	body := input.Body
	var voiceID string
	var saved []models.Rendition
	if body.PublicationID != "" {
		if err := h.requireExternalPublicationAccounts(ctx, body.PublicationID); err != nil {
			return "", nil, err
		}
		post, err := h.loadPublicationForEdit(ctx, body.PublicationID, user)
		if err != nil {
			return "", nil, err
		}
		if post.WorkspaceID != body.Draft.WorkspaceID {
			return "", nil, huma.Error404NotFound("publication not found")
		}
		if post.Revision != body.ExpectedRevision {
			return "", nil, huma.Error409Conflict("This post changed somewhere else. Reload it before you continue.")
		}
		var metadata struct {
			Builder struct {
				VoiceID string `json:"voice_profile_id"`
			} `json:"builder"`
		}
		if json.Unmarshal([]byte(post.MetadataJSON), &metadata) == nil {
			voiceID = metadata.Builder.VoiceID
		}
		if err := h.db.NewSelect().Model(&saved).Column("id", "social_account_id", "target_key").Where("publication_id = ?", post.ID).Scan(ctx); err != nil {
			return "", nil, huma.Error500InternalServerError("failed to load destinations")
		}
	}
	return voiceID, saved, nil
}

func (h *PublicationHandler) preflightDestinations(ctx context.Context, draft CreatePublicationBody, accounts map[string]models.SocialAccount, sources []renditionservice.Source, saved []models.Rendition, voices []voiceprofiles.EffectiveProfile) ([]publicationpreflight.Variant, error) {
	post := &models.Publication{WorkspaceID: draft.WorkspaceID, Title: draft.Title, Intent: draft.Intent, CreationPreset: draft.CreationPreset, ContentProfile: draft.ContentProfile, SourceURL: draft.SourceURL}
	authoring, err := h.authoring(ctx, h.db, post, sources, accounts, allPublicationMediaIDs(draft.Media, draft.Segments, draft.Renditions))
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to read the draft")
	}
	variants := make([]publicationpreflight.Variant, 0, len(draft.Renditions))
	for _, r := range draft.Renditions {
		account, ok := accounts[r.SocialAccountID]
		if !ok {
			return nil, huma.Error400BadRequest("invalid destination")
		}
		written, err := authoring.Variant(r)
		if err != nil {
			return nil, publicationMutationHTTPError(err, "failed to check the draft")
		}
		v, err := preflightVariant(account, written, sources)
		if err != nil {
			return nil, err
		}
		for _, row := range saved {
			if row.SocialAccountID == account.ID && (r.TargetKey == "" || r.TargetKey == row.TargetKey) {
				v.RenditionID = row.ID
				break
			}
		}
		for _, voice := range voices {
			if voice.AccountID == account.ID {
				d := voice.Profile.Definition
				v.Avoid = slices.Concat(d.ForbiddenPhrases, d.DislikedPatterns)
			}
		}
		variants = append(variants, v)
	}
	if len(variants) == 0 {
		shared := publicationpreflight.Variant{}
		for _, seg := range draft.Segments {
			shared.Segments = append(shared.Segments, publicationpreflight.Segment{ID: seg.ID, Text: seg.Body})
			shared.HasMedia = shared.HasMedia || len(seg.Media) > 0
		}
		variants = append(variants, shared)
	}
	return variants, nil
}

func preflightVariant(account models.SocialAccount, written renditionservice.Variant, sources []renditionservice.Source) (publicationpreflight.Variant, error) {
	capability := renditionCapability(account, written.Rendition)
	v := publicationpreflight.Variant{
		AccountID: account.ID, OutputProfile: written.OutputProfile,
		SupportsComment: platform.SupportsFirstComment(account.Platform) && slices.ContainsFunc(capability.Settings, func(s capabilities.SettingDefinition) bool {
			return s.Key == platform.FirstCommentSettingKey
		}),
	}
	settings := decodeStoredSettings(written.SettingsJSON)
	root := written.Outputs[0]
	if v.SupportsComment {
		v.FirstComment = platform.FirstCommentMessage(account.Platform, mergePublicationSettings(settings, decodeStoredSettings(root.SettingsJSON)))
	}
	for i, output := range written.Outputs {
		// Composer follow-ups share their root's source reference.
		if i > 0 && output.PublicationSegmentID == root.PublicationSegmentID && v.SupportsComment {
			v.FirstComment = output.Body
			continue
		}
		v.HasMedia = v.HasMedia || len(output.Media) > 0
		text, err := preflightCopy(account, written, output, sources)
		if err != nil {
			return v, huma.Error400BadRequest("invalid destination text")
		}
		v.Segments = append(v.Segments, publicationpreflight.Segment{ID: output.PublicationSegmentID, Text: text})
	}
	return v, nil
}

func preflightCopy(account models.SocialAccount, written renditionservice.Variant, output renditionservice.Output, sources []renditionservice.Source) (string, error) {
	settings := decodeStoredSettings(output.SettingsJSON)
	field, caption, err := publicationsource.DeliveryCaption(settings, account.Platform, account.InstanceURL)
	if err != nil || field != "" {
		return caption, err
	}
	switch account.Platform {
	case capabilities.ProviderYouTube, capabilities.ProviderPeerTube:
		if output.DescriptionOverride != nil {
			return *output.DescriptionOverride, nil
		}
		if written.Description != "" {
			return written.Description, nil
		}
	case capabilities.ProviderFacebook:
		description, _ := decodeStoredSettings(written.SettingsJSON)["video_description"].(string)
		if description != "" && (strings.Contains(written.OutputProfile, "video") || strings.Contains(written.OutputProfile, "reel")) {
			return description, nil
		}
	}
	canonical, joined := renditionservice.SourceRows(sources), len(written.Outputs) == 1 && len(sources) > 1
	delivered, _, err := publicationsource.DeliveryText(canonical, output.PublicationSegmentID, output.SourceOverridesJSON, output.BodyOverride, settings, joined, output.Body, account.Platform, account.InstanceURL, account.ID)
	return delivered, err
}
