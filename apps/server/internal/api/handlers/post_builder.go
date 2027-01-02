package handlers

import (
	"context"
	"errors"
	"log"
	"net/http"
	"slices"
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

type PostBuilderStatusOutput struct {
	Body struct {
		Rewrite bool `json:"rewrite" doc:"Whether this server can rewrite selected text"`
	}
}

type RewritePostTextInput struct {
	Body struct {
		WorkspaceID      string            `json:"workspace_id" required:"true" minLength:"1" doc:"Workspace ID"`
		Intent           string            `json:"intent" required:"true" enum:"shorter,clearer,punchier,spelling,instruction,fit" doc:"What to do with the selected text. instruction follows the instruction field; fit shortens until the whole post is inside every limit."`
		Instruction      string            `json:"instruction,omitempty" maxLength:"300" doc:"One line from the author. Required for instruction and not allowed otherwise."`
		Before           string            `json:"before,omitempty" maxLength:"12000" doc:"Post text before the selection"`
		Selection        string            `json:"selection" required:"true" minLength:"1" maxLength:"12000" doc:"Text to replace"`
		After            string            `json:"after,omitempty" maxLength:"12000" doc:"Post text after the selection"`
		Mentions         []string          `json:"mentions,omitempty" maxItems:"50" doc:"Selected mentions whose text must survive exactly. Links, handles and hashtags are found in the text."`
		Limits           []RewriteLimitDTO `json:"limits,omitempty" maxItems:"12" doc:"Networks this text goes to. Required for fit."`
		SocialAccountIDs []string          `json:"social_account_ids,omitempty" maxItems:"100" uniqueItems:"true" doc:"Accounts this text goes to. One voice shared by all of them is used; otherwise the Workspace default."`
		VoiceProfileID   string            `json:"voice_profile_id,omitempty" doc:"Voice chosen for this post"`
	}
}

type RewriteLimitDTO struct {
	Platform      string `json:"platform" minLength:"1" maxLength:"64" doc:"Network that counts the text"`
	MaxCharacters int    `json:"max_characters" minimum:"1" maximum:"100000" doc:"Characters it accepts for the whole post"`
}

type RewritePostTextOutput struct {
	Body postgeneration.RewriteResult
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
	return &PostBuilderHandler{db: db, auth: auth, builder: builder, limiter: ratelimit.NewShared(db)}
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
		Errors:      []int{400, 402, 403, 429, 502, 503},
	}, h.generate)
	huma.Register(api, huma.Operation{
		OperationID: "get-post-builder-status",
		Method:      http.MethodGet,
		Path:        "/post-builder/status",
		Summary:     "Check which writing help is available",
		Tags:        []string{tagPublications},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{401},
	}, h.status)
	huma.Register(api, huma.Operation{
		OperationID: "rewrite-post-text",
		Method:      http.MethodPost,
		Path:        "/post-builder/rewrite",
		Summary:     "Rewrite selected post text",
		Description: "Returns up to three replacements for the selected text, in the Workspace's voice. Links, mentions and hashtags are kept, and nothing is saved.",
		Tags:        []string{tagPublications},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 402, 403, 422, 429, 502, 503},
	}, h.rewrite)
	huma.Register(api, huma.Operation{
		OperationID: "suggest-scratchpad-draft",
		Method:      http.MethodPost,
		Path:        "/scratchpad/suggest",
		Summary:     "Suggest a draft for a Scratchpad item",
		Description: "Writes one original draft from the item's notes and the current draft text in the effective voice. Saved sources guide structure only. It does not save anything.",
		Tags:        []string{tagPublications},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 402, 403, 404, 409, 429, 502, 503},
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
	if !h.limiter.Allow(ratelimit.Per("post-builder", postBuilderRequestsPerMinute, time.Minute), ratelimit.User(userID)) {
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
	resolved, err := voiceprofiles.New(h.db).ForWriting(ctx, voiceprofiles.ResolveInput{Actor: middleware.Actor(ctx), WorkspaceID: workspaceID, AccountIDs: accountIDs})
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

func (h *PostBuilderHandler) status(context.Context, *struct{}) (*PostBuilderStatusOutput, error) {
	output := &PostBuilderStatusOutput{}
	output.Body.Rewrite = h.db != nil && h.builder != nil
	return output, nil
}

func (h *PostBuilderHandler) rewrite(ctx context.Context, input *RewritePostTextInput) (*RewritePostTextOutput, error) {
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
		return nil, huma.Error503ServiceUnavailable("AI writing help is not set up on this server")
	}
	if !h.limiter.Allow(ratelimit.Per("post-builder", postBuilderRequestsPerMinute, time.Minute), ratelimit.User(userID)) {
		return nil, huma.Error429TooManyRequests("Too many rewrites in a row. Try again in a minute.")
	}
	limits := make([]postgeneration.TextLimit, 0, len(body.Limits))
	for _, limit := range body.Limits {
		limits = append(limits, postgeneration.TextLimit{Platform: limit.Platform, MaxCharacters: limit.MaxCharacters})
	}
	result, err := h.builder.Rewrite(ctx, postgeneration.RewriteInput{
		WorkspaceID: workspaceID, UserID: userID,
		Intent: postgeneration.RewriteIntent(body.Intent), Instruction: body.Instruction,
		Before: body.Before, Selection: body.Selection, After: body.After,
		Keep: body.Mentions, Limits: limits,
		Voice: h.rewriteVoice(ctx, workspaceID, body.VoiceProfileID, body.SocialAccountIDs),
	})
	if err != nil {
		log.Printf("AI rewrite failed for workspace %s (%T)", workspaceID, err)
		return nil, rewriteError(err)
	}
	return &RewritePostTextOutput{Body: result}, nil
}

// rewriteVoice picks the one voice the edited text is written in: the post's own choice,
// the voice every account shares, or the Workspace default. Rewriting works without one.
func (h *PostBuilderHandler) rewriteVoice(ctx context.Context, workspaceID, voiceID string, accountIDs []string) *postgeneration.Voice {
	voices := voiceprofiles.New(h.db)
	if voiceID = strings.TrimSpace(voiceID); voiceID != "" {
		if profile, err := voices.Get(ctx, workspaceID, voiceID); err == nil {
			return writingVoice(voices.WithOwnPosts(ctx, middleware.Actor(ctx), workspaceID, accountIDs, profile))
		}
	}
	if len(accountIDs) > 0 {
		resolved, err := voices.ForWriting(ctx, voiceprofiles.ResolveInput{Actor: middleware.Actor(ctx), WorkspaceID: workspaceID, AccountIDs: accountIDs})
		if err == nil && len(resolved) > 0 {
			shared := resolved[0].Profile
			if !slices.ContainsFunc(resolved, func(other voiceprofiles.EffectiveProfile) bool { return other.Profile.ID != shared.ID }) {
				return writingVoice(shared)
			}
		}
	}
	profile, err := voices.Default(ctx, workspaceID)
	if err != nil {
		log.Printf("Voice resolution failed for a rewrite in workspace %s (%T)", workspaceID, err)
		return nil
	}
	return writingVoice(voices.WithOwnPosts(ctx, middleware.Actor(ctx), workspaceID, accountIDs, profile))
}

func rewriteError(err error) error {
	switch {
	case errors.Is(err, postgeneration.ErrInvalidInput):
		return huma.Error400BadRequest("Select fewer words.")
	case errors.Is(err, postgeneration.ErrInvalidResponse):
		return huma.Error422UnprocessableEntity("No version kept your links and facts.")
	default:
		return postBuilderError(err)
	}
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
	if !h.limiter.Allow(ratelimit.Per("post-builder", postBuilderRequestsPerMinute, time.Minute), ratelimit.User(userID)) {
		return nil, huma.Error429TooManyRequests("AI post building limit reached; try again in one minute")
	}

	h.assignVoices(ctx, workspaceID, destinations)
	result, err := h.builder.Build(contentreview.WithScope(ctx, workspaceID, userID, ""), postgeneration.Input{Idea: input.Body.Idea, Destinations: destinations})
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
	if err := requestAccounts(ctx, h.db, &accounts).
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
	if problem := allowanceProblem(err); problem != nil {
		return problem
	}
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
