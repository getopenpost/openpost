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
	canonical := make([]models.PublicationSegment, len(draft.Segments))
	seen := map[string]bool{}
	for i, source := range draft.Segments {
		if strings.TrimSpace(source.ID) == "" || seen[source.ID] {
			return nil, huma.Error400BadRequest("each draft segment needs a unique id")
		}
		seen[source.ID] = true
		canonical[i] = models.PublicationSegment{ID: source.ID, Body: source.Body, SettingsJSON: mustJSON(source.Settings)}
	}
	variants, err := h.preflightDestinations(ctx, draft, accounts, canonical, saved, voices)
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

func (h *PublicationHandler) preflightDestinations(ctx context.Context, draft CreatePublicationBody, accounts map[string]models.SocialAccount, canonical []models.PublicationSegment, saved []models.Rendition, voices []voiceprofiles.EffectiveProfile) ([]publicationpreflight.Variant, error) {
	variants := make([]publicationpreflight.Variant, 0, len(draft.Renditions))
	for _, r := range draft.Renditions {
		account, ok := accounts[r.SocialAccountID]
		if !ok {
			return nil, huma.Error400BadRequest("invalid destination")
		}
		cap := h.resolveRenditionCapability(ctx, h.db, &models.Publication{WorkspaceID: draft.WorkspaceID, Intent: draft.Intent, CreationPreset: draft.CreationPreset}, account, r, draft.Segments)
		v, err := preflightVariant(account, r, cap, canonical, draft.Segments)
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

func preflightSegments(r RenditionInput, cap capabilities.ResolvedCapability, canonical []models.PublicationSegment, sources []PublicationSegmentInput) []RenditionSegmentInput {
	segments := r.Segments
	if len(segments) == 0 {
		segments = make([]RenditionSegmentInput, len(sources))
		segments[0] = RenditionSegmentInput{Body: r.Body, Media: r.Media}
		if cap.SegmentStrategy == "join" && len(sources) > 1 {
			segments = []RenditionSegmentInput{joinedRenditionSegmentInput(canonical, sources, r)}
		}
	}
	return segments
}

func preflightVariant(account models.SocialAccount, r RenditionInput, cap capabilities.ResolvedCapability, canonical []models.PublicationSegment, sources []PublicationSegmentInput) (publicationpreflight.Variant, error) {
	v := publicationpreflight.Variant{
		AccountID: account.ID, OutputProfile: cap.OutputProfile,
		SupportsComment: platform.SupportsFirstComment(account.Platform) && slices.ContainsFunc(cap.Settings, func(s capabilities.SettingDefinition) bool {
			return s.Key == platform.FirstCommentSettingKey
		}),
	}
	segments := preflightSegments(r, cap, canonical, sources)
	if v.SupportsComment {
		v.FirstComment = platform.FirstCommentMessage(account.Platform, mergePublicationSettings(r.Settings, segments[0].Settings))
	}
	root := canonicalPublicationSegment(0, segments[0].PublicationSegmentID, canonical, sources)
	for i, seg := range segments {
		source := canonicalPublicationSegment(i, seg.PublicationSegmentID, canonical, sources)
		if source.ID == "" {
			return v, huma.Error400BadRequest("unknown source segment")
		}
		// Composer follow-ups share their root's source reference.
		if i > 0 && source.ID == root.ID && v.SupportsComment {
			_, v.FirstComment = renditionTextOverride(seg.BodyOverride, seg.Body, v.FirstComment)
			continue
		}
		joined := len(sources) > 1 && (len(segments) == 1 || len(seg.SourceOverrides) > 0)
		if len(seg.SourceOverrides) > 0 {
			var err error
			seg, err = normalizeJoinedSourceOverrides(seg, canonical, sources)
			if err != nil {
				return v, err
			}
		}
		if len(effectiveRenditionMedia(seg, source.ID, sources, joined)) > 0 {
			v.HasMedia = true
		}
		text, err := preflightCopy(account, r, seg, source, canonical, joined)
		if err != nil {
			return v, huma.Error400BadRequest("invalid destination text")
		}
		v.Segments = append(v.Segments, publicationpreflight.Segment{ID: source.ID, Text: text})
	}
	return v, nil
}

func preflightCopy(account models.SocialAccount, r RenditionInput, seg RenditionSegmentInput, source models.PublicationSegment, canonical []models.PublicationSegment, joined bool) (string, error) {
	field, caption, err := publicationsource.DeliveryCaption(seg.Settings, account.Platform, account.InstanceURL)
	if err != nil || field != "" {
		return caption, err
	}
	switch account.Platform {
	case capabilities.ProviderYouTube, capabilities.ProviderPeerTube:
		_, description := renditionTextOverride(seg.DescriptionOverride, seg.Description, r.Description)
		if description != "" || seg.DescriptionOverride != nil {
			return description, nil
		}
	case capabilities.ProviderFacebook:
		if description, _ := r.Settings["video_description"].(string); description != "" && (strings.Contains(r.OutputProfile, "video") || strings.Contains(r.OutputProfile, "reel")) {
			return description, nil
		}
	}
	base := source.Body
	if joined {
		base = joinedPublicationBody(canonical)
	}
	override, _ := renditionTextOverride(seg.BodyOverride, seg.Body, base)
	overrides := mustJSON(seg.SourceOverrides)
	authored := publicationsource.AuthoredBody(source, canonical, overrides, override, joined)
	delivered, _, err := publicationsource.DeliveryText(canonical, source.ID, overrides, override, seg.Settings, joined, authored, account.Platform, account.InstanceURL, account.ID)
	return delivered, err
}
