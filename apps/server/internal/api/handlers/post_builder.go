package handlers

import (
	"context"
	"errors"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/contentreview"
	"github.com/openpost/backend/internal/services/postgeneration"
	"github.com/openpost/backend/internal/services/ratelimit"
	"github.com/openpost/backend/internal/services/voiceprofiles"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

const postBuilderRequestsPerMinute = 15

type PostBuilderHandler struct {
	db      *bun.DB
	auth    middleware.Authenticator
	builder postgeneration.Builder
	limiter *ratelimit.Limiter
}

type GeneratePostInput struct {
	Body struct {
		WorkspaceID      string   `json:"workspace_id" required:"true" doc:"Workspace ID"`
		Idea             string   `json:"idea" required:"true" minLength:"1" maxLength:"4000" doc:"Rough idea to turn into post copy"`
		SocialAccountIDs []string `json:"social_account_ids" required:"true" minItems:"1" maxItems:"12" uniqueItems:"true" doc:"Destinations to write for"`
	}
}

type GeneratePostOutput struct {
	Body struct {
		SourceText string                     `json:"source_text" doc:"Canonical publication copy"`
		Renditions []postgeneration.Rendition `json:"renditions" doc:"Destination-specific copy"`
		Model      string                     `json:"model" doc:"Model that generated the copy"`
	}
}

type ShortenPostInput struct {
	Body struct {
		WorkspaceID   string `json:"workspace_id" required:"true" doc:"Workspace ID"`
		Text          string `json:"text" required:"true" minLength:"1" maxLength:"12000" doc:"Post text to shorten"`
		Platform      string `json:"platform" required:"true" minLength:"1" maxLength:"64" doc:"Destination platform that counts the text"`
		MaxCharacters int    `json:"max_characters" required:"true" minimum:"1" maximum:"100000" doc:"Character limit the text must fit"`
	}
}

type ShortenPostOutput struct {
	Body postgeneration.ShortenResult
}

type SuggestScratchpadDraftInput struct {
	Body struct {
		WorkspaceID      string `json:"workspace_id" required:"true" minLength:"1" doc:"Workspace ID"`
		ItemID           string `json:"item_id" required:"true" minLength:"1" doc:"Saved Scratchpad item to write for"`
		ExpectedRevision int    `json:"expected_revision" required:"true" minimum:"1" doc:"Revision the author is looking at"`
		Text             string `json:"text" required:"true" maxLength:"12000" doc:"The author's current draft text, which may be unsaved"`
		VoiceProfileID   string `json:"voice_profile_id,omitempty" doc:"One-off voice. Defaults to the item's voice, then the Workspace default."`
		Mode             string `json:"mode" required:"true" enum:"write,shorten,adapt" doc:"write drafts from notes, shorten tightens the draft, adapt follows the structure of the first saved excerpt attached to the note"`
	}
}

type SuggestScratchpadDraftOutput struct {
	Body struct {
		Text           string `json:"text" doc:"Suggested original draft. Nothing is saved."`
		VoiceProfileID string `json:"voice_profile_id,omitempty" doc:"Voice the suggestion used"`
		VoiceName      string `json:"voice_name,omitempty"`
		ExampleCount   int    `json:"example_count" doc:"Voice examples the suggestion learned from"`
	}
}

func NewPostBuilderHandler(db *bun.DB, auth middleware.Authenticator, builder postgeneration.Builder) *PostBuilderHandler {
	return &PostBuilderHandler{db: db, auth: auth, builder: builder, limiter: ratelimit.New()}
}

func (h *PostBuilderHandler) RegisterRoutes(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "generate-post",
		Method:      http.MethodPost,
		Path:        "/post-builder/generate",
		Summary:     "Build publication copy from an idea",
		Description: "Creates canonical and destination-specific copy for review. It does not save, schedule, or publish anything.",
		Tags:        []string{tagPublications},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 403, 429, 502, 503},
	}, h.generate)
	huma.Register(api, huma.Operation{
		OperationID: "shorten-post",
		Method:      http.MethodPost,
		Path:        "/post-builder/shorten",
		Summary:     "Shorten post text to fit a character limit",
		Description: "Returns lightly edited copy that fits the limit, or truncated copy when meaning cannot be kept. It does not save anything.",
		Tags:        []string{tagPublications},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 403, 429, 502, 503},
	}, h.shorten)
	huma.Register(api, huma.Operation{
		OperationID: "suggest-scratchpad-draft",
		Method:      http.MethodPost,
		Path:        "/scratchpad/suggest",
		Summary:     "Suggest a draft for a Scratchpad item",
		Description: "Writes one original draft from the item's notes and the current draft text in the effective voice. Saved sources guide structure only. It does not save anything.",
		Tags:        []string{tagPublications},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 403, 404, 409, 429, 502, 503},
	}, h.suggest)
}

func (h *PostBuilderHandler) suggest(ctx context.Context, input *SuggestScratchpadDraftInput) (*SuggestScratchpadDraftOutput, error) {
	if h.db == nil {
		return nil, huma.Error503ServiceUnavailable("post builder is unavailable")
	}
	body := input.Body
	workspaceID := strings.TrimSpace(body.WorkspaceID)
	userID := middleware.GetUserID(ctx)
	if err := requireWorkspaceLevel(ctx, h.db, workspaceID, userID, workspaceaccess.LevelEdit); err != nil {
		return nil, err
	}
	if h.builder == nil {
		return nil, huma.Error503ServiceUnavailable("AI post building is not configured")
	}
	brief, err := loadWritingBrief(ctx, h.db, userID, mcpWritingInput{
		WorkspaceID: workspaceID, ItemID: strings.TrimSpace(body.ItemID), VoiceProfileID: strings.TrimSpace(body.VoiceProfileID),
	})
	if err != nil {
		return nil, err
	}
	if brief.Revision != body.ExpectedRevision {
		return nil, huma.Error409Conflict("This note changed. Reload it before asking for a suggestion.")
	}
	if !h.limiter.Allow("post-builder:"+userID, postBuilderRequestsPerMinute, time.Minute) {
		return nil, huma.Error429TooManyRequests("AI post building limit reached; try again in one minute")
	}

	var voice *postgeneration.Voice
	if len(brief.Voices) > 0 {
		v := brief.Voices[0]
		voice = writingVoice(voiceprofiles.Profile{ID: v.ID, Name: v.Name, Revision: v.Revision, Definition: v.Definition})
	}
	sources := make([]postgeneration.SuggestSource, 0, len(brief.Inspiration))
	// Own material and inspiration are separate items. The first excerpt
	// selected by the author provides the structure for an adaptation.
	chosen := false
	for _, reference := range brief.Inspiration {
		primary := !chosen && strings.TrimSpace(reference.SourceExcerpt) != ""
		chosen = chosen || primary
		sources = append(sources, postgeneration.SuggestSource{
			Primary: primary,
			Excerpt: reference.SourceExcerpt, Note: reference.Note,
		})
	}
	result, err := h.builder.Suggest(contentreview.WithScope(ctx, workspaceID, userID, brief.ItemID), postgeneration.SuggestInput{
		Mode: postgeneration.SuggestMode(body.Mode), Notes: brief.AuthorNotes, Draft: body.Text, Sources: sources, Voice: voice,
	})
	if err != nil {
		log.Printf("AI draft suggestion failed for workspace %s (%T)", workspaceID, err)
		return nil, suggestError(err)
	}
	output := &SuggestScratchpadDraftOutput{}
	output.Body.Text = result.Text
	if voice != nil {
		output.Body.VoiceProfileID, output.Body.VoiceName, output.Body.ExampleCount = voice.ID, voice.Name, len(voice.Examples)
	}
	return output, nil
}

func suggestError(err error) error {
	switch {
	case errors.Is(err, postgeneration.ErrAdaptNeedsSource):
		return huma.Error400BadRequest("To adapt, attach a source with a saved excerpt first.")
	case errors.Is(err, postgeneration.ErrInvalidInput):
		return huma.Error400BadRequest("Add a note or draft text first. Shortening needs draft text.")
	default:
		return postBuilderError(err)
	}
}

// writingVoice converts a profile into model guidance with the same rules as
// publication builds, so private interview answers never reach the model.
func writingVoice(profile voiceprofiles.Profile) *postgeneration.Voice {
	snapshot := publicationBuildVoiceSnapshot(profile)
	examples := make([]postgeneration.VoiceExample, 0, len(snapshot.Definition.Examples))
	for _, example := range snapshot.Definition.Examples {
		examples = append(examples, postgeneration.VoiceExample{Text: example.Body, Platform: example.Platform, WhyItFits: example.WhyItFits})
	}
	return &postgeneration.Voice{
		ID: profile.ID, Name: profile.Name, Identity: snapshot.Definition.Identity, Language: snapshot.Definition.Language,
		Guidance: snapshot.Definition.Guidance, Avoid: snapshot.Definition.Avoidances, Examples: examples,
	}
}

// assignVoices adds each account's effective voice. Generation still works
// without one, so a resolution failure is logged rather than returned.
func (h *PostBuilderHandler) assignVoices(ctx context.Context, workspaceID string, destinations []postgeneration.Destination) {
	accountIDs := make([]string, 0, len(destinations))
	for _, destination := range destinations {
		accountIDs = append(accountIDs, destination.AccountID)
	}
	resolved, err := voiceprofiles.New(h.db).Resolve(ctx, voiceprofiles.ResolveInput{WorkspaceID: workspaceID, AccountIDs: accountIDs})
	if err != nil {
		log.Printf("Voice resolution failed for post builder in workspace %s (%T)", workspaceID, err)
		return
	}
	byAccount := make(map[string]*postgeneration.Voice, len(resolved))
	byProfile := map[string]*postgeneration.Voice{}
	for _, effective := range resolved {
		voice, ok := byProfile[effective.Profile.ID]
		if !ok {
			voice = writingVoice(effective.Profile)
			byProfile[effective.Profile.ID] = voice
		}
		byAccount[effective.AccountID] = voice
	}
	for i := range destinations {
		destinations[i].Voice = byAccount[destinations[i].AccountID]
	}
}

func (h *PostBuilderHandler) shorten(ctx context.Context, input *ShortenPostInput) (*ShortenPostOutput, error) {
	if h.db == nil {
		return nil, huma.Error503ServiceUnavailable("post builder is unavailable")
	}
	workspaceID := strings.TrimSpace(input.Body.WorkspaceID)
	userID := middleware.GetUserID(ctx)
	if err := requireWorkspaceLevel(ctx, h.db, workspaceID, userID, workspaceaccess.LevelEdit); err != nil {
		return nil, err
	}
	if h.builder == nil {
		return nil, huma.Error503ServiceUnavailable("AI post building is not configured")
	}
	if !h.limiter.Allow("post-builder:"+userID, postBuilderRequestsPerMinute, time.Minute) {
		return nil, huma.Error429TooManyRequests("AI post building limit reached; try again in one minute")
	}
	result, err := h.builder.Shorten(ctx, postgeneration.ShortenInput{
		Text:          input.Body.Text,
		Platform:      input.Body.Platform,
		MaxCharacters: input.Body.MaxCharacters,
	})
	if err != nil {
		log.Printf("AI post shortening failed for workspace %s (%T)", workspaceID, err)
		return nil, postBuilderError(err)
	}
	return &ShortenPostOutput{Body: result}, nil
}

func (h *PostBuilderHandler) generate(ctx context.Context, input *GeneratePostInput) (*GeneratePostOutput, error) {
	if h.db == nil {
		return nil, huma.Error503ServiceUnavailable("post builder is unavailable")
	}
	workspaceID := strings.TrimSpace(input.Body.WorkspaceID)
	if err := requireWorkspaceLevel(ctx, h.db, workspaceID, middleware.GetUserID(ctx), workspaceaccess.LevelEdit); err != nil {
		return nil, err
	}
	if h.builder == nil {
		return nil, huma.Error503ServiceUnavailable("AI post building is not configured")
	}

	destinations, err := h.loadDestinations(ctx, workspaceID, input.Body.SocialAccountIDs)
	if err != nil {
		return nil, err
	}
	userID := middleware.GetUserID(ctx)
	if !h.limiter.Allow("post-builder:"+userID, postBuilderRequestsPerMinute, time.Minute) {
		return nil, huma.Error429TooManyRequests("AI post building limit reached; try again in one minute")
	}

	h.assignVoices(ctx, workspaceID, destinations)
	result, err := h.builder.Build(ctx, postgeneration.Input{Idea: input.Body.Idea, Destinations: destinations})
	if err != nil {
		log.Printf("AI post building failed for workspace %s (%T)", workspaceID, err)
		return nil, postBuilderError(err)
	}
	output := &GeneratePostOutput{}
	output.Body.SourceText = result.SourceText
	output.Body.Renditions = result.Renditions
	output.Body.Model = result.Model
	return output, nil
}

func (h *PostBuilderHandler) loadDestinations(ctx context.Context, workspaceID string, accountIDs []string) ([]postgeneration.Destination, error) {
	if len(accountIDs) == 0 {
		return nil, huma.Error400BadRequest("Choose at least one destination account to write for.")
	}
	var accounts []models.SocialAccount
	if err := h.db.NewSelect().Model(&accounts).
		Column("id", "platform").
		Where("workspace_id = ?", workspaceID).
		Where("is_active = TRUE").
		Where("id IN (?)", bun.List(accountIDs)).
		Scan(ctx); err != nil {
		return nil, huma.Error503ServiceUnavailable("failed to load post destinations")
	}
	byID := make(map[string]models.SocialAccount, len(accounts))
	for _, account := range accounts {
		byID[account.ID] = account
	}
	destinations := make([]postgeneration.Destination, 0, len(accountIDs))
	seen := make(map[string]struct{}, len(accountIDs))
	for _, accountID := range accountIDs {
		accountID = strings.TrimSpace(accountID)
		account, ok := byID[accountID]
		if accountID == "" || !ok {
			return nil, huma.Error400BadRequest("One of these accounts is not available in this workspace. Reconnect it or remove it.")
		}
		if _, duplicate := seen[accountID]; duplicate {
			return nil, huma.Error400BadRequest("destinations must be unique")
		}
		seen[accountID] = struct{}{}
		destinations = append(destinations, postgeneration.Destination{
			AccountID: account.ID,
			Platform:  account.Platform,
			Profile:   models.ContentProfileShortText,
		})
	}
	return destinations, nil
}

func postBuilderError(err error) error {
	if errors.Is(err, postgeneration.ErrInvalidInput) {
		return huma.Error400BadRequest("The idea or the chosen destinations could not be used. Check that the idea is not empty and the accounts are connected, then try again.")
	}
	var providerErr *ai.ProviderError
	if errors.As(err, &providerErr) && providerErr.StatusCode == http.StatusTooManyRequests {
		return huma.Error429TooManyRequests("AI post building is rate limited; try again later")
	}
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
		return huma.Error503ServiceUnavailable("AI post building timed out")
	}
	return huma.Error502BadGateway("AI post building failed")
}
