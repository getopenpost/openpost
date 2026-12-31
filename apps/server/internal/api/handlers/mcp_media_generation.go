package handlers

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"strings"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/services/mediageneration"
)

const (
	mcpToolGenerationModels   = "list_generation_models"
	mcpToolGenerationEstimate = "estimate_generation"
	mcpToolGenerationStart    = "generate_media"
	mcpToolGenerationStatus   = "get_generation"
)

type mcpGenerationModelsInput struct {
	WorkspaceID string `json:"workspace_id" minLength:"1"`
	Type        string `json:"type,omitempty" enum:"video,image,audio" doc:"Only models of this type."`
	Model       string `json:"model,omitempty" doc:"Model ID. Returns that model with the inputs and options of each mode."`
}

type mcpGenerationInput struct {
	WorkspaceID string              `json:"workspace_id" minLength:"1"`
	Model       string              `json:"model" minLength:"1" doc:"Model ID from list_generation_models."`
	Mode        string              `json:"mode" minLength:"1" doc:"One of the model's modes."`
	Prompt      string              `json:"prompt,omitempty" doc:"What to make, or what to change."`
	Inputs      map[string][]string `json:"inputs,omitempty" doc:"Media IDs by input name, for example {\"image\": [\"media-id\"]}."`
	Options     map[string]any      `json:"options,omitempty" doc:"Option values by name. Leave one out to use its default."`
	// Only generate_media takes a replay key; an estimate starts nothing.
	IdempotencyKey string `json:"idempotency_key,omitempty" minLength:"1" maxLength:"200" doc:"Optional replay key for safe retries."`
}

type mcpGenerationStatusInput struct {
	WorkspaceID  string `json:"workspace_id" minLength:"1"`
	GenerationID string `json:"generation_id" minLength:"1" doc:"ID returned by generate_media."`
}

type mcpGenerationModel struct {
	ID          string              `json:"id"`
	Name        string              `json:"name"`
	Type        string              `json:"type"`
	Description string              `json:"description,omitempty"`
	Modes       []mcpGenerationMode `json:"modes" nullable:"false"`
}

type mcpGenerationMode struct {
	ID      string                `json:"id"`
	Label   string                `json:"label"`
	Inputs  []ai.GenerationInput  `json:"inputs,omitempty"`
	Options []ai.GenerationOption `json:"options,omitempty"`
}

func (h *MCPHandler) SetMediaGeneration(service *mediageneration.Service) {
	h.mediaGeneration = service
}

func mcpGenerationTools() []mcpOperationDefinition {
	tool := func(name, title, description string, schema map[string]any, mode mcpOperationMode) mcpOperationDefinition {
		return mcpOperationDescriptor(map[string]any{"name": name, "title": title, "description": description, "inputSchema": schema}, mode, false, true)
	}
	estimate := mcpAuthoringSchema[mcpGenerationInput]()
	delete(estimate["properties"].(map[string]any), "idempotency_key")
	return []mcpOperationDefinition{
		tool(mcpToolGenerationModels, "List generation models", "Find a model that makes videos, images or audio with the workspace's own key. Returns the models and their modes. Pass model to read its inputs and options before generating.", mcpAuthoringSchema[mcpGenerationModelsInput](), mcpOperationQuery),
		tool(mcpToolGenerationEstimate, "Estimate a generation", "Price a generation before starting it. Returns cost_usd and starts nothing. Input files are sent to the provider to measure them.", estimate, mcpOperationExecute),
		tool(mcpToolGenerationStart, "Generate media", "Make, edit or extend a video, image or audio file. This spends the workspace's credit, so tell the user the estimate first. Returns a generation to follow with get_generation. Finished files are saved in Media.", mcpAuthoringSchema[mcpGenerationInput](), mcpOperationExecute),
		tool(mcpToolGenerationStatus, "Get a generation", "Check a generation started with generate_media. Returns its state and, once completed, result_media_ids to attach to a post or import into a video project. Images take seconds and videos take minutes.", mcpAuthoringSchema[mcpGenerationStatusInput](), mcpOperationQuery),
	}
}

func (h *MCPHandler) callGenerationTool(ctx context.Context, userID, name string, args map[string]any) (any, *mcpError) {
	if h.mediaGeneration == nil {
		return nil, mcpErrorFromProblem(mediaGenerationError(mediageneration.ErrUnavailable))
	}
	workspaceID := workspaceIDFromMCPArguments(args)
	if rpcErr := h.ensureWorkspaceAccess(ctx, userID, workspaceID); rpcErr != nil {
		return nil, rpcErr
	}
	switch name {
	case mcpToolGenerationModels:
		return h.listGenerationModels(ctx, userID, workspaceID, args)
	case mcpToolGenerationStatus:
		var input mcpGenerationStatusInput
		if decodeMCPArguments(args, &input) != nil {
			return nil, &mcpError{Code: mcpCodeInvalidParams, Message: "invalid get_generation arguments"}
		}
		run, err := h.mediaGeneration.Get(ctx, workspaceActor(ctx, userID), input.GenerationID)
		if err == nil && run.WorkspaceID != workspaceID {
			err = mediageneration.ErrNotFound
		}
		return mcpGenerationResult(run, err)
	}
	var input mcpGenerationInput
	if decodeMCPArguments(args, &input) != nil {
		return nil, &mcpError{Code: mcpCodeInvalidParams, Message: "invalid " + name + " arguments"}
	}
	request := mediageneration.MediaGenerationRequest{WorkspaceID: workspaceID, Model: input.Model, Mode: input.Mode, Prompt: input.Prompt, Inputs: input.Inputs, Options: input.Options}
	if name == mcpToolGenerationEstimate {
		cost, err := h.mediaGeneration.Estimate(ctx, workspaceActor(ctx, userID), request)
		if err != nil {
			return nil, mcpErrorFromProblem(mediaGenerationError(err))
		}
		return map[string]any{
			"content":           []mcpContent{{Type: "text", Text: "Estimated price. Nothing was started."}},
			"structuredContent": map[string]any{"cost_usd": float64(cost) / 1_000_000},
		}, nil
	}
	key := "mcp:" + uuid.NewString()
	if replay := strings.TrimSpace(input.IdempotencyKey); replay != "" {
		hash := sha256.Sum256([]byte(replay))
		key = "mcp:" + hex.EncodeToString(hash[:])
	}
	return mcpGenerationResult(h.mediaGeneration.Create(ctx, workspaceActor(ctx, userID), key, request))
}

func (h *MCPHandler) listGenerationModels(ctx context.Context, userID, workspaceID string, args map[string]any) (any, *mcpError) {
	var input mcpGenerationModelsInput
	if decodeMCPArguments(args, &input) != nil {
		return nil, &mcpError{Code: mcpCodeInvalidParams, Message: "invalid list_generation_models arguments"}
	}
	connected, err := h.mediaGeneration.Connected(ctx, workspaceID)
	if err == nil && !connected {
		err = mediageneration.ErrNotConnected
	}
	if err != nil {
		return nil, mcpErrorFromProblem(mediaGenerationError(err))
	}
	available, err := h.mediaGeneration.Models(ctx, workspaceActor(ctx, userID), workspaceID)
	if err != nil {
		return nil, mcpErrorFromProblem(mediaGenerationError(err))
	}
	found := []mcpGenerationModel{}
	for _, model := range available {
		if (input.Type != "" && model.Type != input.Type) || (input.Model != "" && model.ID != input.Model) {
			continue
		}
		item := mcpGenerationModel{ID: model.ID, Name: model.Name, Type: model.Type, Description: model.Description}
		for _, mode := range model.Modes {
			entry := mcpGenerationMode{ID: mode.ID, Label: mode.Label}
			if input.Model != "" {
				entry.Inputs, entry.Options = mode.Inputs, mode.Options
			}
			item.Modes = append(item.Modes, entry)
		}
		found = append(found, item)
	}
	if input.Model != "" && len(found) == 0 {
		return nil, &mcpError{Code: mcpCodeInvalidParams, Message: "There is no model with this ID. Call list_generation_models without model to see them."}
	}
	return map[string]any{
		"content":           []mcpContent{{Type: "text", Text: "Generation models."}},
		"structuredContent": map[string]any{"models": found},
	}, nil
}

func mcpGenerationResult(run mediageneration.MediaGenerationRun, err error) (any, *mcpError) {
	if err != nil {
		return nil, mcpErrorFromProblem(mediaGenerationError(err))
	}
	text := "Generation in progress. Check it again with get_generation."
	switch run.State {
	case mediageneration.StateCompleted:
		text = "Generation completed. The files are in Media."
	case mediageneration.StateFailed:
		text = "Generation failed: " + run.ErrorMessage
	}
	return map[string]any{
		"content":           []mcpContent{{Type: "text", Text: text}},
		"structuredContent": map[string]any{"generation": run},
	}, nil
}
