package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"reflect"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/services/aiusage"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/services/mediageneration"
	"github.com/uptrace/bun"
)

const (
	// A request may take this many model answers. The last one has no tools, so
	// it always ends in words.
	editorAssistantMaxSteps      = 12
	editorAssistantMaxOutput     = 4000
	editorAssistantMaxImages     = 4
	editorAssistantMaxImageBytes = 768 * 1024
	editorAssistantMaxResult     = 16000
	// Text a request may carry in all, about 60,000 tokens.
	editorAssistantMaxText = 240_000
)

var errEditorAssistantStyle = errors.New("selected style is unavailable")

type EditorAgentAssistantHandler struct {
	db          *bun.DB
	auth        middleware.Authenticator
	entitlement entitlements.Service
	chatter     ai.Chatter
	model       string
	edition     string
	parts       editorAssistantParts
	// mediaGeneration is nil where media cannot be generated.
	mediaGeneration *mediageneration.Service
}

// NewEditorAgentAssistantHandler needs a generator that can call tools. Any
// other one leaves the assistant unavailable.
func NewEditorAgentAssistantHandler(db *bun.DB, auth middleware.Authenticator, entitlement entitlements.Service, generator ai.Generator, model, edition string) *EditorAgentAssistantHandler {
	chatter, _ := generator.(ai.Chatter)
	return &EditorAgentAssistantHandler{
		db: db, auth: auth, entitlement: entitlement, chatter: chatter, model: model, edition: edition,
		parts: editorAssistantParts{Facts: true, Commands: true, Instructions: true},
	}
}

func (h *EditorAgentAssistantHandler) SetMediaGeneration(service *mediageneration.Service) {
	h.mediaGeneration = service
}

func (h *EditorAgentAssistantHandler) generation(ctx context.Context, workspaceID string) editorAssistantGeneration {
	if h.mediaGeneration == nil {
		return editorAssistantGenerationOff
	}
	connected, err := h.mediaGeneration.Connected(ctx, workspaceID)
	switch {
	case err != nil:
		// Editing works without it, so the request goes on.
		log.Printf("editor assistant could not check the generation key (%T)", err)
		return editorAssistantGenerationOff
	case connected:
		return editorAssistantGenerationOn
	default:
		return editorAssistantGenerationNeedsKey
	}
}

type editorAssistantStatusInput struct {
	WorkspaceID string `query:"workspace_id" required:"true"`
}

type editorAssistantStatusOutput struct {
	Body struct {
		Available bool   `json:"available"`
		Reason    string `json:"reason,omitempty"`
	}
}

type editorAssistantMessage struct {
	Role       string            `json:"role" enum:"user,assistant,tool"`
	Content    string            `json:"content" maxLength:"120000"`
	ToolCalls  []ai.ChatToolCall `json:"tool_calls,omitempty" maxItems:"16" doc:"Calls of an assistant message, returned unchanged"`
	ToolCallID string            `json:"tool_call_id,omitempty" doc:"The call a tool message answers"`
	Reasoning  json.RawMessage   `json:"reasoning,omitempty" doc:"Provider reasoning of an assistant message, returned unchanged"`
	Images     [][]byte          `json:"images,omitempty" maxItems:"4" doc:"JPEG, PNG or WebP pictures the model should see"`
}

type editorAssistantInput struct {
	Body struct {
		WorkspaceID  string                   `json:"workspace_id" minLength:"1"`
		ProjectID    string                   `json:"project_id" minLength:"1"`
		EditorKind   string                   `json:"editor_kind" enum:"video,image"`
		SessionID    string                   `json:"session_id,omitempty" doc:"Connected editor session, used to look up commands"`
		TurnID       string                   `json:"turn_id" format:"uuid" doc:"Identifies one request and all its model answers"`
		Commands     string                   `json:"commands,omitempty" maxLength:"60000" doc:"The commands that most often fit this editor, one per line"`
		Context      string                   `json:"context,omitempty" maxLength:"60000" doc:"The open project when the request was made"`
		StyleID      string                   `json:"style_id,omitempty"`
		StyleVersion int                      `json:"style_version,omitempty" minimum:"0"`
		Messages     []editorAssistantMessage `json:"messages" minItems:"1" maxItems:"80"`
	}
}

// editorAssistantEvent is one NDJSON line of the assistant stream. The stream
// starts with "started" and ends with exactly one "done" or "error" line.
// Heartbeats keep proxies with an origin response timeout from closing it.
type editorAssistantEvent struct {
	Type         string                  `json:"type" enum:"started,heartbeat,text,message,result,done,error" doc:"Event kind"`
	Text         string                  `json:"text,omitempty" doc:"The next words of the reply, on text events"`
	Message      *editorAssistantMessage `json:"message,omitempty" doc:"The finished assistant message to send back with tool results, on message events"`
	Calls        []editorAssistantCall   `json:"calls,omitempty" doc:"Operations for the open editor to run, on message events"`
	CallID       string                  `json:"call_id,omitempty" doc:"The call this answers, on result events"`
	Operation    string                  `json:"operation,omitempty" doc:"The operation the server ran, on result events"`
	Result       string                  `json:"result,omitempty" doc:"What the call returned, on result events"`
	Failed       bool                    `json:"failed,omitempty" doc:"The call did not run, on result events"`
	Next         string                  `json:"next,omitempty" enum:"answer,tools" doc:"Whether the request is answered or waits for tool results, on done events"`
	Model        string                  `json:"model,omitempty" doc:"Model used, on done events"`
	InputTokens  int64                   `json:"input_tokens,omitempty" doc:"Input tokens, on done events"`
	OutputTokens int64                   `json:"output_tokens,omitempty" doc:"Output tokens, on done events"`
	Status       int                     `json:"status,omitempty" doc:"HTTP-equivalent status, on error events"`
	Detail       string                  `json:"detail,omitempty" doc:"Error detail, on error events"`
}

const editorAssistantHeartbeatInterval = 15 * time.Second

func (h *EditorAgentAssistantHandler) RegisterRoutes(api huma.API) {
	auth := huma.Middlewares{middleware.AuthMiddleware(api, h.auth)}
	huma.Register(api, huma.Operation{
		OperationID: "editor-agent-assistant-status", Method: http.MethodGet, Path: "/editor-agent/assistant/status",
		Summary: "Check editor assistant availability", Tags: []string{"Editor Agent"},
		Middlewares: auth, Errors: []int{401, 403},
	}, h.status)
	eventSchema := huma.SchemaFromType(api.OpenAPI().Components.Schemas, reflect.TypeFor[editorAssistantEvent]())
	huma.Register(api, huma.Operation{
		OperationID: "run-editor-agent-assistant", Method: http.MethodPost, Path: "/editor-agent/assistant",
		Summary:     "Get the editing assistant's next answer",
		Description: "Runs one model answer over the conversation and streams it as newline-delimited JSON events. When the answer calls operations, the open editor runs them and sends the conversation again with their results. Access and input checks fail as ordinary HTTP errors before streaming starts. Once streaming starts the status is 200 and a failure arrives as a terminal error event.",
		Responses: map[string]*huma.Response{
			"200": {Description: "NDJSON stream of assistant events, one JSON object per line", Content: map[string]*huma.MediaType{"application/x-ndjson": {Schema: eventSchema}}},
		},
		Tags:        []string{"Editor Agent"},
		Middlewares: auth, MaxBodyBytes: 6 * 1024 * 1024, Errors: []int{400, 401, 403, 429, 502, 503},
	}, h.run)
}

func (h *EditorAgentAssistantHandler) available(ctx context.Context, workspaceID, userID string) (bool, string, error) {
	if h.chatter == nil || strings.TrimSpace(h.model) == "" {
		return false, "not_configured", nil
	}
	allowed, err := workspaceEditAllowed(ctx, h.db, workspaceID, userID)
	if err != nil {
		return false, "", err
	}
	if !allowed {
		return false, "no_edit_access", nil
	}
	if h.edition != "cloud" {
		return true, "", nil
	}
	if h.entitlement == nil {
		return false, "billing_unavailable", nil
	}
	decision, err := h.entitlement.Check(ctx, entitlements.Request{
		WorkspaceID: workspaceID, UserID: userID,
		Limit: entitlements.LimitFeatureEditorAssistant, Amount: 1,
	})
	if err != nil {
		return false, "", err
	}
	if !decision.Allowed {
		return false, "paid_plan_required", nil
	}
	return true, "", nil
}

func (h *EditorAgentAssistantHandler) status(ctx context.Context, input *editorAssistantStatusInput) (*editorAssistantStatusOutput, error) {
	userID := middleware.GetUserID(ctx)
	if middleware.GetSessionID(ctx) == "" || middleware.GetTokenID(ctx) != "" {
		return nil, huma.Error401Unauthorized("Browser session required")
	}
	available, reason, err := h.available(ctx, input.WorkspaceID, userID)
	if err != nil {
		return nil, huma.Error503ServiceUnavailable("Could not check assistant availability")
	}
	output := new(editorAssistantStatusOutput)
	output.Body.Available = available
	output.Body.Reason = reason
	return output, nil
}

// step counts the answers the latest request already had.
func (input *editorAssistantInput) step() int {
	step := 0
	for _, message := range input.Body.Messages {
		switch message.Role {
		case "user":
			step = 0
		case "assistant":
			step++
		}
	}
	return step
}

func (h *EditorAgentAssistantHandler) chatRequest(ctx context.Context, input *editorAssistantInput, userID string, generation editorAssistantGeneration) (ai.ChatRequest, error) {
	text := len(input.Body.Context) + len(input.Body.Commands)
	for _, message := range input.Body.Messages {
		text += len(message.Content) + len(message.Reasoning)
		for _, call := range message.ToolCalls {
			text += len(call.Arguments)
		}
	}
	if text > editorAssistantMaxText {
		return ai.ChatRequest{}, huma.Error400BadRequest("This conversation is too long. Start a new one.")
	}
	step := input.step()
	if step >= editorAssistantMaxSteps {
		return ai.ChatRequest{}, huma.Error400BadRequest("This request has used all its steps. Send a new one.")
	}
	personal, err := h.editorAssistantPersonal(ctx, input, userID)
	if errors.Is(err, errEditorAssistantStyle) {
		return ai.ChatRequest{}, huma.Error400BadRequest("Selected style is unavailable")
	}
	if err != nil {
		return ai.ChatRequest{}, huma.Error503ServiceUnavailable("Could not load editing preferences")
	}
	system, err := editorAssistantSystem(input.Body.EditorKind, input.Body.Commands, h.parts, generation)
	if err != nil {
		return ai.ChatRequest{}, err
	}
	messages, err := editorAssistantMessages(input, personal, h.parts)
	if err != nil {
		return ai.ChatRequest{}, huma.Error400BadRequest(err.Error())
	}
	request := ai.ChatRequest{
		Model: h.model, System: system, Messages: messages,
		MaxOutputTokens: editorAssistantMaxOutput, ReasoningEffort: ai.ReasoningEffortLow,
	}
	if step == editorAssistantMaxSteps-1 {
		request.Messages = append(request.Messages, ai.ChatMessage{Role: ai.ChatRoleUser, Text: "No steps are left. Say in one or two sentences what is done and what is not."})
	} else {
		request.Tools = editorAssistantTools(input.Body.EditorKind, generation)
	}
	return request, nil
}

func (h *EditorAgentAssistantHandler) run(ctx context.Context, input *editorAssistantInput) (*huma.StreamResponse, error) {
	if middleware.GetSessionID(ctx) == "" || middleware.GetTokenID(ctx) != "" {
		return nil, huma.Error401Unauthorized("Browser session required")
	}
	userID := middleware.GetUserID(ctx)
	available, reason, err := h.available(ctx, input.Body.WorkspaceID, userID)
	if err != nil {
		return nil, huma.Error503ServiceUnavailable("Could not check assistant availability")
	}
	if !available {
		return nil, huma.Error403Forbidden("Hosted editor assistant unavailable: " + reason)
	}
	generation := h.generation(ctx, input.Body.WorkspaceID)
	request, err := h.chatRequest(ctx, input, userID, generation)
	if err != nil {
		return nil, err
	}
	return &huma.StreamResponse{Body: func(hctx huma.Context) {
		hctx.SetHeader("Content-Type", "application/x-ndjson")
		hctx.SetHeader("Cache-Control", "no-cache")
		hctx.SetHeader("X-Accel-Buffering", "no")
		hctx.SetStatus(http.StatusOK)
		streamEvents(hctx, editorAssistantHeartbeatInterval,
			editorAssistantEvent{Type: "started"}, editorAssistantEvent{Type: "heartbeat"},
			func(ctx context.Context, emit func(editorAssistantEvent)) *editorAssistantEvent {
				return h.answer(ctx, input, request, userID, generation, emit)
			})
	}}, nil
}

// answer runs one model turn, answers the calls that need no editor and hands
// the rest to the browser.
func (h *EditorAgentAssistantHandler) answer(ctx context.Context, input *editorAssistantInput, request ai.ChatRequest, userID string, generation editorAssistantGeneration, emit func(editorAssistantEvent)) *editorAssistantEvent {
	usage := aiusage.NewService(h.db)
	step := input.step()
	identity := aiusage.EditorIdentity{Operation: input.Body.EditorKind + "_assistant", WorkspaceID: input.Body.WorkspaceID, UserID: userID, ProjectID: input.Body.ProjectID, RunID: input.Body.TurnID, Step: step}
	result, err := usage.Chat(ctx, identity, h.chatter, request, func(text string) {
		emit(editorAssistantEvent{Type: "text", Text: text})
	})
	if err != nil {
		log.Printf("editor assistant generation failed (%T)", err)
		return &editorAssistantEvent{Type: "error", Status: http.StatusBadGateway, Detail: "Hosted editor assistant failed"}
	}
	done := editorAssistantEvent{Type: "done", Next: "answer", Model: result.Model, InputTokens: result.Usage.InputTokens, OutputTokens: result.Usage.OutputTokens}
	message := &editorAssistantMessage{Role: "assistant", Content: result.Text, ToolCalls: result.ToolCalls, Reasoning: result.Reasoning}
	if len(result.ToolCalls) == 0 {
		emit(editorAssistantEvent{Type: "message", Message: message})
		return &done
	}

	var browser, server []editorAssistantCall
	var refused []editorAssistantEvent
	for _, call := range result.ToolCalls {
		read, err := readEditorAssistantCall(input.Body.EditorKind, call, generation)
		switch {
		case err != nil:
			refused = append(refused, editorAssistantEvent{Type: "result", CallID: call.ID, Operation: read.Operation, Result: err.Error(), Failed: true})
		case editorAssistantServerOperation(read.Operation):
			server = append(server, read)
		default:
			browser = append(browser, read)
		}
	}
	if len(refused) == len(result.ToolCalls) {
		_ = usage.Invalid(ctx, input.Body.TurnID, step)
	}
	// The browser starts on its calls while the server answers its own.
	emit(editorAssistantEvent{Type: "message", Message: message, Calls: browser})
	for _, event := range refused {
		emit(event)
	}
	for _, call := range server {
		text, err := h.runServerCall(ctx, input, userID, call)
		event := editorAssistantEvent{Type: "result", CallID: call.ID, Operation: call.Operation, Result: text}
		if err != nil {
			event.Result, event.Failed = err.Error(), true
		}
		emit(event)
	}
	done.Next = "tools"
	return &done
}
