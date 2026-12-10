package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/openpost/backend/internal/textutil"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/planningruns"
	"github.com/openpost/backend/internal/services/publicationdiscovery"
	"github.com/openpost/backend/internal/services/ratelimit"
	"github.com/openpost/backend/internal/services/voiceprofiles"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

const (
	publicationDiscoveryPath              = "/publication-opportunities/discover"
	publicationDiscoveryTag               = "Publication Discovery"
	publicationDiscoveryRequestsPerMinute = 6
)

type PublicationDiscoveryHandler struct {
	db         *bun.DB
	auth       middleware.Authenticator
	discoverer publicationdiscovery.Discoverer
	voices     *voiceprofiles.Service
	limiter    *ratelimit.Limiter
	runs       *planningruns.Service
}

func (handler *PublicationDiscoveryHandler) SetPlanningRuns(runs *planningruns.Service) {
	handler.runs = runs
}

func NewPublicationDiscoveryHandler(
	db *bun.DB,
	authenticator middleware.Authenticator,
	discoverer publicationdiscovery.Discoverer,
) *PublicationDiscoveryHandler {
	return &PublicationDiscoveryHandler{
		db: db, auth: authenticator, discoverer: discoverer, voices: voiceprofiles.New(db),
		limiter: ratelimit.New(),
	}
}

type DiscoverPublicationOpportunitiesInput struct {
	IdempotencyKey string `header:"Idempotency-Key" maxLength:"160" doc:"Optional key that returns the original run when a request is repeated"`
	Body           struct {
		WorkspaceID        string                                          `json:"workspace_id" required:"true" doc:"Workspace whose editor is requesting opportunities"`
		Focus              string                                          `json:"focus,omitempty" maxLength:"1000" doc:"Optional subject, project, niche, or current objective"`
		Audience           string                                          `json:"audience,omitempty" maxLength:"500" doc:"People the opportunities should matter to"`
		VoiceProfileID     string                                          `json:"voice_profile_id,omitempty" doc:"Optional Workspace Voice Profile; defaults to the Workspace identity"`
		Platforms          []string                                        `json:"platforms" minItems:"1" maxItems:"32" uniqueItems:"true" doc:"Selected native destination platforms"`
		RecentPublications []publicationdiscovery.RecentPublicationSummary `json:"recent_publications,omitempty" maxItems:"30" doc:"Recent Publications used only to avoid repetition"`
		Limit              int                                             `json:"limit,omitempty" minimum:"1" maximum:"8" default:"6" doc:"Maximum opportunity cards to return"`
	}
}

// PublicationDiscoveryRun is a discovery request. Poll it until state is
// ready, failed or cancelled; result is present only when ready.
type PublicationDiscoveryRun struct {
	ID           string                                `json:"id"`
	WorkspaceID  string                                `json:"workspace_id"`
	State        string                                `json:"state" enum:"queued,running,ready,failed,cancelled"`
	Revision     int                                   `json:"revision"`
	Result       *publicationdiscovery.DiscoveryResult `json:"result,omitempty"`
	ErrorMessage string                                `json:"error_message,omitempty"`
	CreatedAt    time.Time                             `json:"created_at"`
	UpdatedAt    time.Time                             `json:"updated_at"`
}

type PublicationDiscoveryRunOutput struct {
	Body PublicationDiscoveryRun
}

type PublicationDiscoveryRunPathInput struct {
	ID string `path:"id" maxLength:"64"`
}

func (handler *PublicationDiscoveryHandler) RegisterRoutes(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID:   "discover-publication-opportunities",
		Method:        http.MethodPost,
		Path:          publicationDiscoveryPath,
		Summary:       "Discover current content opportunities",
		Description:   "Starts a background search for tailored idea cards with selectable angles and platform treatments and returns at once. Poll GET /publication-opportunities/discover/{id} until it is ready. It never drafts or publishes a post.",
		Tags:          []string{publicationDiscoveryTag},
		DefaultStatus: http.StatusAccepted,
		Errors:        []int{400, 401, 403, 409, 429, 503},
		Middlewares:   huma.Middlewares{middleware.AuthMiddleware(api, handler.auth)},
	}, handler.discover)
	huma.Register(api, huma.Operation{
		OperationID: "get-publication-discovery-run", Method: http.MethodGet, Path: publicationDiscoveryPath + "/{id}",
		Summary: "Get a content opportunity search", Tags: []string{publicationDiscoveryTag}, Errors: []int{401, 403, 404, 503},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, handler.auth)},
	}, handler.getRun)
	huma.Register(api, huma.Operation{
		OperationID: "cancel-publication-discovery-run", Method: http.MethodPost, Path: publicationDiscoveryPath + "/{id}/cancel",
		Summary: "Cancel a content opportunity search", Tags: []string{publicationDiscoveryTag}, Errors: []int{401, 403, 404, 503},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, handler.auth)},
	}, handler.cancelRun)
}

func (handler *PublicationDiscoveryHandler) discover(
	ctx context.Context,
	input *DiscoverPublicationOpportunitiesInput,
) (*PublicationDiscoveryRunOutput, error) {
	if handler == nil || handler.db == nil || handler.discoverer == nil || !handler.runs.Available(planningruns.KindDiscovery) {
		return nil, huma.Error503ServiceUnavailable("Publication discovery is unavailable")
	}
	userID := strings.TrimSpace(middleware.GetUserID(ctx))
	if userID == "" {
		return nil, huma.Error401Unauthorized("authentication required")
	}
	workspaceID := strings.TrimSpace(input.Body.WorkspaceID)
	if workspaceID == "" {
		return nil, huma.Error400BadRequest(errWorkspaceIDRequired)
	}
	if err := requireWorkspaceLevel(ctx, handler.db, workspaceID, userID, workspaceaccess.LevelEdit); err != nil {
		return nil, err
	}
	if handler.limiter == nil || !handler.limiter.Allow("publication-discovery:"+userID, publicationDiscoveryRequestsPerMinute, time.Minute) {
		return nil, huma.Error429TooManyRequests("Publication discovery limit reached; try again in one minute")
	}
	voice, err := handler.loadDiscoveryVoice(ctx, workspaceID, input.Body.VoiceProfileID)
	if err != nil {
		return nil, err
	}
	recent, err := handler.loadDiscoveryRecentPublications(ctx, workspaceID, input.Body.RecentPublications)
	if err != nil {
		return nil, err
	}
	run, err := handler.runs.Create(ctx, workspaceActor(ctx, userID), workspaceID, planningruns.KindDiscovery, input.IdempotencyKey, publicationdiscovery.Input{
		Focus: input.Body.Focus, Audience: input.Body.Audience, Voice: voice,
		Platforms: input.Body.Platforms, RecentPublications: recent,
		Limit: input.Body.Limit,
	})
	if err != nil {
		return nil, planningRunError(err, "Publication discovery")
	}
	return discoveryRunOutput(run)
}

func (handler *PublicationDiscoveryHandler) getRun(ctx context.Context, input *PublicationDiscoveryRunPathInput) (*PublicationDiscoveryRunOutput, error) {
	if handler == nil || handler.runs == nil {
		return nil, huma.Error503ServiceUnavailable("Publication discovery is unavailable")
	}
	run, err := handler.runs.Get(ctx, workspaceActor(ctx, strings.TrimSpace(middleware.GetUserID(ctx))), planningruns.KindDiscovery, input.ID)
	if err != nil {
		return nil, planningRunError(err, "Publication discovery")
	}
	return discoveryRunOutput(run)
}

func (handler *PublicationDiscoveryHandler) cancelRun(ctx context.Context, input *PublicationDiscoveryRunPathInput) (*PublicationDiscoveryRunOutput, error) {
	if handler == nil || handler.runs == nil {
		return nil, huma.Error503ServiceUnavailable("Publication discovery is unavailable")
	}
	run, err := handler.runs.Cancel(ctx, workspaceActor(ctx, strings.TrimSpace(middleware.GetUserID(ctx))), planningruns.KindDiscovery, input.ID)
	if err != nil {
		return nil, planningRunError(err, "Publication discovery")
	}
	return discoveryRunOutput(run)
}

func discoveryRunOutput(run planningruns.Run) (*PublicationDiscoveryRunOutput, error) {
	output := &PublicationDiscoveryRunOutput{Body: PublicationDiscoveryRun{
		ID: run.ID, WorkspaceID: run.WorkspaceID, State: run.State, Revision: run.Revision,
		ErrorMessage: run.ErrorMessage, CreatedAt: run.CreatedAt, UpdatedAt: run.UpdatedAt,
	}}
	if run.Result != nil {
		var result publicationdiscovery.DiscoveryResult
		if err := json.Unmarshal(run.Result, &result); err != nil {
			return nil, huma.Error503ServiceUnavailable("Publication discovery result could not be read")
		}
		output.Body.Result = &result
	}
	return output, nil
}

func (handler *PublicationDiscoveryHandler) loadDiscoveryVoice(
	ctx context.Context,
	workspaceID string,
	profileID string,
) (publicationdiscovery.VoiceContext, error) {
	if handler.voices == nil {
		return publicationdiscovery.VoiceContext{}, huma.Error503ServiceUnavailable("Voice Profiles are unavailable")
	}
	var (
		profile voiceprofiles.Profile
		err     error
	)
	if profileID = strings.TrimSpace(profileID); profileID == "" {
		profile, err = handler.voices.Default(ctx, workspaceID)
	} else {
		profile, err = handler.voices.Get(ctx, workspaceID, profileID)
	}
	if err != nil {
		return publicationdiscovery.VoiceContext{}, publicationBuildVoiceError(err)
	}
	return publicationdiscovery.VoiceContext{Name: profile.Name, Definition: profile.Definition}, nil
}

func (handler *PublicationDiscoveryHandler) loadDiscoveryRecentPublications(
	ctx context.Context,
	workspaceID string,
	supplied []publicationdiscovery.RecentPublicationSummary,
) ([]publicationdiscovery.RecentPublicationSummary, error) {
	var rows []models.Publication
	if err := handler.db.NewSelect().Model(&rows).
		Where("workspace_id = ?", workspaceID).
		OrderExpr("updated_at DESC").
		Limit(30).
		Scan(ctx); err != nil {
		return nil, huma.Error503ServiceUnavailable("Recent Publications could not be loaded")
	}
	recent := make([]publicationdiscovery.RecentPublicationSummary, 0, 30)
	seen := make(map[string]struct{}, 30)
	appendRecent := func(item publicationdiscovery.RecentPublicationSummary) {
		item.Summary = strings.TrimSpace(item.Summary)
		key := strings.ToLower(item.Summary)
		if item.Summary == "" || item.PublishedAt.IsZero() || len(recent) >= 30 {
			return
		}
		if _, duplicate := seen[key]; duplicate {
			return
		}
		seen[key] = struct{}{}
		recent = append(recent, item)
	}
	for _, row := range rows {
		summary := textutil.FirstNonEmpty(row.SourceText, row.Title)
		publishedAt := row.UpdatedAt
		if row.Status == models.PublicationStatusPublished && !row.ActualRunAt.IsZero() {
			publishedAt = row.ActualRunAt
		}
		if publishedAt.IsZero() {
			publishedAt = row.CreatedAt
		}
		appendRecent(publicationdiscovery.RecentPublicationSummary{
			PublishedAt: publishedAt.UTC(), Summary: boundedDiscoverySummary(summary),
		})
	}
	for _, item := range supplied {
		appendRecent(item)
	}
	return recent, nil
}

func boundedDiscoverySummary(value string) string {
	characters := []rune(strings.TrimSpace(value))
	if len(characters) <= 800 {
		return string(characters)
	}
	return strings.TrimSpace(string(characters[:799])) + "…"
}
