package handlers

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/google/uuid"
	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/mediageneration"
)

const generatedMediaSource = "media_generation"

type MediaGenerationHandler struct {
	service *mediageneration.Service
	auth    middleware.Authenticator
}

func NewMediaGenerationHandler(service *mediageneration.Service, auth middleware.Authenticator) *MediaGenerationHandler {
	return &MediaGenerationHandler{service, auth}
}

type MediaGenerationWorkspaceInput struct {
	WorkspaceID string `query:"workspace_id" required:"true" minLength:"1" maxLength:"200"`
}
type MediaGenerationConnectionOutput struct {
	Body mediageneration.GenerationConnection
}
type ConnectMediaGenerationInput struct {
	Body struct {
		WorkspaceID string `json:"workspace_id" minLength:"1" maxLength:"200"`
		Provider    string `json:"provider,omitempty" maxLength:"100" doc:"Provider the key is for. Defaults to the first one."`
		APIKey      string `json:"api_key" minLength:"1" maxLength:"4096" writeOnly:"true"`
	}
}
type MediaGenerationModelsOutput struct {
	Body struct {
		Models []ai.GenerationModel `json:"models" nullable:"false"`
	}
}
type EstimateMediaGenerationInput struct {
	Body mediageneration.MediaGenerationRequest
}
type EstimateMediaGenerationOutput struct {
	Body struct {
		CostMicrousd int64 `json:"cost_microusd" doc:"Estimated price in millionths of a US dollar"`
	}
}
type CreateMediaGenerationInput struct {
	IdempotencyKey string `header:"Idempotency-Key" required:"true" minLength:"8" maxLength:"200"`
	Body           mediageneration.MediaGenerationRequest
}
type MediaGenerationOutput struct {
	Body mediageneration.MediaGenerationRun
}
type GetMediaGenerationInput struct {
	ID string `path:"id" maxLength:"200"`
}
type ListMediaGenerationsOutput struct {
	Body struct {
		Runs []mediageneration.MediaGenerationRun `json:"runs" nullable:"false"`
	}
}

func (h *MediaGenerationHandler) RegisterRoutes(api huma.API) {
	op := func(id, method, path, summary string) huma.Operation {
		return huma.Operation{OperationID: id, Method: method, Path: path, Summary: summary, Tags: []string{"Media generation"}, MaxBodyBytes: 256 * 1024, Errors: []int{400, 403, 404, 409, 422, 503}, Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)}}
	}
	// Rejected keys must never come back in validation details.
	private := credentialAPI{api}
	connect := op("connect-media-generation", http.MethodPut, "/media-generation/connection", "Save the workspace key for generating media")
	connect.Description, connect.DefaultStatus = adminConnectionAccess, http.StatusNoContent
	huma.Register(private, connect, h.connect)
	disconnect := op("disconnect-media-generation", http.MethodDelete, "/media-generation/connection", "Remove the workspace key for generating media")
	disconnect.Description, disconnect.DefaultStatus = adminConnectionAccess, http.StatusNoContent
	huma.Register(private, disconnect, h.disconnect)
	huma.Register(api, op("get-media-generation-connection", http.MethodGet, "/media-generation/connection", "Read whether the workspace can generate media"), h.connection)
	huma.Register(api, op("list-media-generation-models", http.MethodGet, "/media-generation/models", "List the models, with the inputs and options each one takes"), h.models)
	huma.Register(api, op("estimate-media-generation", http.MethodPost, "/media-generation/estimate", "Price a generation without starting it"), h.estimate)
	huma.Register(api, op("create-media-generation", http.MethodPost, "/media-generations", "Generate a video, image or audio file"), h.create)
	huma.Register(api, op("get-media-generation", http.MethodGet, "/media-generations/{id}", "Read one generation and its results"), h.get)
	huma.Register(api, op("list-media-generations", http.MethodGet, "/media-generations", "Read the current user's recent generations"), h.list)
}

func (h *MediaGenerationHandler) connection(ctx context.Context, input *MediaGenerationWorkspaceInput) (*MediaGenerationConnectionOutput, error) {
	if h.service == nil {
		return nil, mediaGenerationError(mediageneration.ErrUnavailable)
	}
	connection, err := h.service.Connection(ctx, workspaceActor(ctx, middleware.GetUserID(ctx)), input.WorkspaceID)
	return &MediaGenerationConnectionOutput{Body: connection}, mediaGenerationError(err)
}

func (h *MediaGenerationHandler) connect(ctx context.Context, input *ConnectMediaGenerationInput) (*struct{}, error) {
	if h.service == nil {
		return nil, mediaGenerationError(mediageneration.ErrUnavailable)
	}
	return nil, mediaGenerationError(h.service.Connect(ctx, workspaceActor(ctx, middleware.GetUserID(ctx)), input.Body.WorkspaceID, input.Body.Provider, input.Body.APIKey))
}

func (h *MediaGenerationHandler) disconnect(ctx context.Context, input *MediaGenerationWorkspaceInput) (*struct{}, error) {
	if h.service == nil {
		return nil, mediaGenerationError(mediageneration.ErrUnavailable)
	}
	return nil, mediaGenerationError(h.service.Disconnect(ctx, workspaceActor(ctx, middleware.GetUserID(ctx)), input.WorkspaceID))
}

func (h *MediaGenerationHandler) models(ctx context.Context, input *MediaGenerationWorkspaceInput) (*MediaGenerationModelsOutput, error) {
	if h.service == nil {
		return nil, mediaGenerationError(mediageneration.ErrUnavailable)
	}
	models, err := h.service.Models(ctx, workspaceActor(ctx, middleware.GetUserID(ctx)), input.WorkspaceID)
	out := &MediaGenerationModelsOutput{}
	out.Body.Models = models
	return out, mediaGenerationError(err)
}

func (h *MediaGenerationHandler) estimate(ctx context.Context, input *EstimateMediaGenerationInput) (*EstimateMediaGenerationOutput, error) {
	if h.service == nil {
		return nil, mediaGenerationError(mediageneration.ErrUnavailable)
	}
	cost, err := h.service.Estimate(ctx, workspaceActor(ctx, middleware.GetUserID(ctx)), input.Body)
	out := &EstimateMediaGenerationOutput{}
	out.Body.CostMicrousd = cost
	return out, mediaGenerationError(err)
}

func (h *MediaGenerationHandler) create(ctx context.Context, input *CreateMediaGenerationInput) (*MediaGenerationOutput, error) {
	if h.service == nil {
		return nil, mediaGenerationError(mediageneration.ErrUnavailable)
	}
	run, err := h.service.Create(ctx, workspaceActor(ctx, middleware.GetUserID(ctx)), input.IdempotencyKey, input.Body)
	return &MediaGenerationOutput{Body: run}, mediaGenerationError(err)
}

func (h *MediaGenerationHandler) get(ctx context.Context, input *GetMediaGenerationInput) (*MediaGenerationOutput, error) {
	if h.service == nil {
		return nil, mediaGenerationError(mediageneration.ErrUnavailable)
	}
	run, err := h.service.Get(ctx, workspaceActor(ctx, middleware.GetUserID(ctx)), input.ID)
	return &MediaGenerationOutput{Body: run}, mediaGenerationError(err)
}

func (h *MediaGenerationHandler) list(ctx context.Context, input *MediaGenerationWorkspaceInput) (*ListMediaGenerationsOutput, error) {
	if h.service == nil {
		return nil, mediaGenerationError(mediageneration.ErrUnavailable)
	}
	runs, err := h.service.List(ctx, workspaceActor(ctx, middleware.GetUserID(ctx)), input.WorkspaceID)
	out := &ListMediaGenerationsOutput{}
	out.Body.Runs = runs
	return out, mediaGenerationError(err)
}

func mediaGenerationError(err error) error {
	var refused *ai.MediaRefused
	var input *mediageneration.InputError
	switch {
	case err == nil:
		return nil
	case errors.As(err, &refused):
		// The provider knows its models, so its own words explain a refusal best.
		return huma.Error422UnprocessableEntity(refused.Message)
	case errors.As(err, &input):
		return huma.Error422UnprocessableEntity(input.Message)
	case errors.Is(err, ai.ErrMediaKey):
		return huma.Error409Conflict("The provider does not accept this API key")
	case errors.Is(err, mediageneration.ErrNotConnected):
		return huma.Error409Conflict("Add an API key for AI generation in workspace settings to generate media")
	case errors.Is(err, mediageneration.ErrInvalid):
		return huma.Error400BadRequest("Check the model, prompt, files and settings")
	case errors.Is(err, mediageneration.ErrForbidden):
		return huma.Error403Forbidden("Only a workspace admin signed in through a browser can change this key")
	case errors.Is(err, mediageneration.ErrAccess), errors.Is(err, sql.ErrNoRows):
		return huma.Error403Forbidden("This workspace is not available for media generation")
	case errors.Is(err, mediageneration.ErrNotFound):
		return huma.Error404NotFound("Generation not found")
	case errors.Is(err, mediageneration.ErrConflict):
		return huma.Error409Conflict("This request key was already used with different settings")
	default:
		return huma.Error503ServiceUnavailable("Media generation is unavailable. Try again later")
	}
}

// ImportGeneratedMedia takes a finished file through ordinary Media admission.
// The stable ID makes a repeated import return the media saved the first time.
func (h *MediaHandler) ImportGeneratedMedia(ctx context.Context, input mediageneration.MediaImport) (string, error) {
	mediaID := uuid.NewSHA1(uuid.NameSpaceURL, fmt.Appendf(nil, "openpost:media-generation:%s:%s:%d", input.WorkspaceID, input.RunID, input.Position)).String()
	saved, err := h.db.NewSelect().Model((*models.MediaAttachment)(nil)).Where("id = ? AND workspace_id = ? AND source = ?", mediaID, input.WorkspaceID, generatedMediaSource).Exists(ctx)
	if err != nil {
		return "", err
	}
	if !saved {
		content, size, err := input.Open(ctx)
		if err != nil {
			return "", err
		}
		defer content.Close()
		upload := mediaUploadBytesInput{
			StableID: mediaID, WorkspaceID: input.WorkspaceID, Filename: input.Filename, DeclaredMimeType: input.ContentType, Size: size,
			Source: generatedMediaSource, AssetKind: "library", RetentionClass: "library", ParentMediaID: h.existingParent(ctx, input),
		}
		limit, err := h.prepareReaderUpload(ctx, &upload)
		if err != nil {
			return "", err
		}
		if strings.HasPrefix(input.ContentType, "image/") {
			if upload.Content, err = io.ReadAll(io.LimitReader(content, limit)); err == nil {
				_, err = h.processUploadBytes(ctx, upload)
			}
		} else {
			_, err = h.processStreamUpload(ctx, upload, content, limit)
		}
		if err != nil {
			return "", err
		}
	}
	recipe := models.MediaGenerationRecipe{MediaID: mediaID, WorkspaceID: input.WorkspaceID, CreatedByID: input.UserID, Kind: "ai_media", RendererKey: input.Provider, TemplateID: input.RunID, RecipeJSON: input.Recipe, CreatedAt: time.Now().UTC()}
	_, err = h.db.NewInsert().Model(&recipe).On("CONFLICT (media_id) DO NOTHING").Exec(ctx)
	return mediaID, err
}

// existingParent drops a source file deleted while its result was being made.
func (h *MediaHandler) existingParent(ctx context.Context, input mediageneration.MediaImport) string {
	if input.SourceMediaID == "" {
		return ""
	}
	found, err := h.db.NewSelect().Model((*models.MediaAttachment)(nil)).Where("id = ? AND workspace_id = ?", input.SourceMediaID, input.WorkspaceID).Exists(ctx)
	if err != nil || !found {
		return ""
	}
	return input.SourceMediaID
}
