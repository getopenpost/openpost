package ai

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"

	openai "github.com/openai/openai-go/v3"
	"github.com/openai/openai-go/v3/option"
	"github.com/openai/openai-go/v3/packages/param"
	"github.com/openai/openai-go/v3/shared"
)

// chatTimeout bounds one streamed answer, which outlives the short timeout of
// a structured generation.
const chatTimeout = 90 * time.Second

// Chatter runs one streamed model turn that may call tools. The caller runs the
// tools and sends their results with the next turn.
type Chatter interface {
	Chat(ctx context.Context, request ChatRequest, onText func(string)) (ChatResult, error)
}

type ChatRole string

const (
	ChatRoleUser      ChatRole = "user"
	ChatRoleAssistant ChatRole = "assistant"
	ChatRoleTool      ChatRole = "tool"
)

type ChatTool struct {
	Name        string
	Description string
	Parameters  map[string]any
}

type ChatToolCall struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Arguments string `json:"arguments"`
	// Extra holds provider data that must return unchanged with the call, such
	// as Gemini thought signatures.
	Extra json.RawMessage `json:"extra,omitempty"`
}

type ChatMessage struct {
	Role       ChatRole
	Text       string
	ToolCalls  []ChatToolCall
	ToolCallID string
	Parts      []MultimodalPart
	// Reasoning holds provider reasoning blocks. Models that sign their
	// reasoning reject a tool result when these do not return unchanged.
	Reasoning json.RawMessage
}

type ChatRequest struct {
	Model string
	// System and Tools come first and stay the same through a conversation, so
	// providers can reuse their cached prefix.
	System          string
	Tools           []ChatTool
	Messages        []ChatMessage
	MaxOutputTokens int64
	ReasoningEffort ReasoningEffort
}

type ChatResult struct {
	Text      string
	ToolCalls []ChatToolCall
	Reasoning json.RawMessage
	Model     string
	RequestID string
	Usage     Usage
}

var _ Chatter = (*OpenRouter)(nil)

type openRouterChatDelta struct {
	Choices []struct {
		Delta struct {
			Content          string            `json:"content"`
			ReasoningDetails []json.RawMessage `json:"reasoning_details"`
			ToolCalls        []struct {
				Index    int    `json:"index"`
				ID       string `json:"id"`
				Function struct {
					Name      string `json:"name"`
					Arguments string `json:"arguments"`
				} `json:"function"`
				ExtraContent json.RawMessage `json:"extra_content"`
			} `json:"tool_calls"`
		} `json:"delta"`
	} `json:"choices"`
	Usage *openRouterCompletionUsage `json:"usage"`
}

func (o *OpenRouter) Chat(ctx context.Context, request ChatRequest, onText func(string)) (ChatResult, error) {
	if o.direct {
		request.ReasoningEffort = ReasoningEffortNone
	}
	params, options, err := buildOpenRouterChat(request, o.provider, o.requireZDR, o.customEndpoint)
	if err != nil {
		return ChatResult{}, err
	}
	if o.direct {
		options = append(options, option.WithMaxRetries(0), option.WithJSONSet("store", false))
	}
	stream := o.client.Chat.Completions.NewStreaming(ctx, params, options...)
	defer func() { _ = stream.Close() }()

	result := ChatResult{Model: strings.TrimSpace(request.Model)}
	answer := openRouterChatAnswer{calls: map[int]*ChatToolCall{}, onText: onText}
	for stream.Next() {
		chunk := stream.Current()
		if chunk.ID != "" {
			result.RequestID = chunk.ID
		}
		if chunk.Model != "" {
			result.Model = chunk.Model
		}
		var delta openRouterChatDelta
		if json.Unmarshal([]byte(chunk.RawJSON()), &delta) != nil {
			continue
		}
		if delta.Usage != nil {
			result.Usage = o.completionUsage(request.Model, *delta.Usage)
		}
		answer.add(delta)
	}
	answer.finish(&result)
	// Usage read so far still belongs to the caller's accounting record.
	if err := stream.Err(); err != nil {
		return result, o.providerError(err)
	}
	if err := ctx.Err(); err != nil {
		return result, err
	}
	if result.Text == "" && len(result.ToolCalls) == 0 {
		return result, ErrEmptyResponse
	}
	return result, nil
}

// openRouterChatAnswer puts the streamed pieces of one answer together.
type openRouterChatAnswer struct {
	text      strings.Builder
	reasoning []json.RawMessage
	calls     map[int]*ChatToolCall
	onText    func(string)
}

func (a *openRouterChatAnswer) add(delta openRouterChatDelta) {
	for _, choice := range delta.Choices {
		if part := choice.Delta.Content; part != "" {
			a.text.WriteString(part)
			if a.onText != nil {
				a.onText(part)
			}
		}
		a.reasoning = append(a.reasoning, choice.Delta.ReasoningDetails...)
		for _, part := range choice.Delta.ToolCalls {
			call := a.calls[part.Index]
			if call == nil {
				call = &ChatToolCall{}
				a.calls[part.Index] = call
			}
			if part.ID != "" {
				call.ID = part.ID
			}
			call.Name += part.Function.Name
			call.Arguments += part.Function.Arguments
			if len(part.ExtraContent) > 0 {
				call.Extra = part.ExtraContent
			}
		}
	}
}

func (a *openRouterChatAnswer) finish(result *ChatResult) {
	result.Text = strings.TrimSpace(a.text.String())
	if len(a.reasoning) > 0 {
		result.Reasoning, _ = json.Marshal(a.reasoning)
	}
	for _, index := range slices.Sorted(maps.Keys(a.calls)) {
		call := *a.calls[index]
		if call.ID == "" {
			call.ID = fmt.Sprintf("call_%d", index)
		}
		result.ToolCalls = append(result.ToolCalls, call)
	}
}

func buildOpenRouterChat(request ChatRequest, provider string, requireZDR, customEndpoint bool) (openai.ChatCompletionNewParams, []option.RequestOption, error) {
	none := openai.ChatCompletionNewParams{}
	model := strings.TrimSpace(request.Model)
	if model == "" {
		return none, nil, errors.New("AI model is required")
	}
	if len(request.Messages) == 0 {
		return none, nil, errors.New("AI chat needs a message")
	}
	effort, err := openRouterReasoningEffort(request.ReasoningEffort)
	if err != nil {
		return none, nil, err
	}
	params := openai.ChatCompletionNewParams{
		Model: model, ReasoningEffort: effort,
		StreamOptions: openai.ChatCompletionStreamOptionsParam{IncludeUsage: param.NewOpt(true)},
	}
	if request.MaxOutputTokens > 0 {
		params.MaxCompletionTokens = param.NewOpt(request.MaxOutputTokens)
	}
	if system := strings.TrimSpace(request.System); system != "" {
		params.Messages = append(params.Messages, openai.SystemMessage(system))
	}
	for index, message := range request.Messages {
		converted, err := openRouterChatMessage(message)
		if err != nil {
			return none, nil, fmt.Errorf("AI chat message %d: %w", index+1, err)
		}
		params.Messages = append(params.Messages, converted)
	}
	for _, tool := range request.Tools {
		params.Tools = append(params.Tools, openai.ChatCompletionFunctionTool(shared.FunctionDefinitionParam{
			Name: tool.Name, Description: param.NewOpt(tool.Description), Parameters: tool.Parameters,
		}))
	}
	options := []option.RequestOption{option.WithRequestTimeout(chatTimeout)}
	if !customEndpoint {
		options = append(options, option.WithJSONSet("provider", openRouterProviderPreferences(provider, requireZDR)))
	}
	return params, options, nil
}

func openRouterChatMessage(message ChatMessage) (openai.ChatCompletionMessageParamUnion, error) {
	switch message.Role {
	case ChatRoleUser:
		content := []openai.ChatCompletionContentPartUnionParam{}
		if strings.TrimSpace(message.Text) != "" {
			content = append(content, openai.TextContentPart(message.Text))
		}
		for _, part := range message.Parts {
			items, err := openRouterMultimodalPartContent(part)
			if err != nil {
				return openai.ChatCompletionMessageParamUnion{}, err
			}
			content = append(content, items...)
		}
		if len(content) == 0 {
			return openai.ChatCompletionMessageParamUnion{}, errors.New("a user message needs text or media")
		}
		return openai.UserMessage(content), nil
	case ChatRoleTool:
		if message.ToolCallID == "" {
			return openai.ChatCompletionMessageParamUnion{}, errors.New("a tool result needs its call id")
		}
		return openai.ToolMessage(message.Text, message.ToolCallID), nil
	case ChatRoleAssistant:
		assistant := openai.ChatCompletionAssistantMessageParam{}
		if message.Text != "" {
			assistant.Content.OfString = param.NewOpt(message.Text)
		}
		for _, call := range message.ToolCalls {
			function := &openai.ChatCompletionMessageFunctionToolCallParam{
				ID:       call.ID,
				Function: openai.ChatCompletionMessageFunctionToolCallFunctionParam{Name: call.Name, Arguments: call.Arguments},
			}
			if len(call.Extra) > 0 {
				function.SetExtraFields(map[string]any{"extra_content": call.Extra})
			}
			assistant.ToolCalls = append(assistant.ToolCalls, openai.ChatCompletionMessageToolCallUnionParam{OfFunction: function})
		}
		if len(message.Reasoning) > 0 {
			assistant.SetExtraFields(map[string]any{"reasoning_details": message.Reasoning})
		}
		return openai.ChatCompletionMessageParamUnion{OfAssistant: &assistant}, nil
	}
	return openai.ChatCompletionMessageParamUnion{}, fmt.Errorf("unsupported role %q", message.Role)
}

func openRouterProviderPreferences(provider string, requireZDR bool) map[string]any {
	preferences := map[string]any{"data_collection": "deny", "require_parameters": true}
	if provider = strings.TrimSpace(provider); provider != "" {
		preferences["only"] = []string{provider}
		preferences["allow_fallbacks"] = false
	}
	if requireZDR {
		preferences["zdr"] = true
	}
	return preferences
}
