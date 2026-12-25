package ai

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func newChatTestClient(t *testing.T, url string) *OpenRouter {
	t.Helper()
	client, err := NewOpenRouter(OpenRouterConfig{APIKey: "test-key", BaseURL: url + "/api/v1", MaxRetries: 1})
	require.NoError(t, err)
	return client
}

func TestOpenRouterChatStreamsTextAndCallsAndReturnsProviderData(t *testing.T) {
	var sent map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(body, &sent)
		w.Header().Set("Content-Type", "text/event-stream")
		for _, chunk := range []string{
			`{"id":"gen-1","model":"served","choices":[{"index":0,"delta":{"role":"assistant","content":"Made it "}}]}`,
			`{"id":"gen-1","model":"served","choices":[{"index":0,"delta":{"content":"bigger.","reasoning_details":[{"type":"reasoning.encrypted","data":"xyz"}]}}]}`,
			`{"id":"gen-1","model":"served","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call-1","type":"function","function":{"name":"video_edit","arguments":"{\"actions\""},"extra_content":{"google":{"thought_signature":"abc"}}}]}}]}`,
			`{"id":"gen-1","model":"served","choices":[{"index":0,"delta":{"tool_calls":[{"index":1,"id":"call-2","type":"function","function":{"name":"timeline_inspect","arguments":"{}"}},{"index":0,"function":{"arguments":":[]}"}}]}}]}`,
			`{"id":"gen-1","model":"served","choices":[],"usage":{"prompt_tokens":120,"completion_tokens":9,"total_tokens":129,"cost":0.0004,"prompt_tokens_details":{"cached_tokens":100}}}`,
		} {
			_, _ = fmt.Fprintf(w, "data: %s\n\n", chunk)
		}
		_, _ = io.WriteString(w, "data: [DONE]\n\n")
	}))
	defer server.Close()

	client := newChatTestClient(t, server.URL)
	var words []string
	result, err := client.Chat(context.Background(), ChatRequest{
		Model: "asked", System: "Edit the video.",
		Tools: []ChatTool{{Name: "video_edit", Description: "Edit", Parameters: map[string]any{"type": "object"}}},
		Messages: []ChatMessage{
			{Role: ChatRoleUser, Text: "Bigger title"},
			{Role: ChatRoleAssistant, ToolCalls: []ChatToolCall{{ID: "call-0", Name: "video_edit", Arguments: `{}`, Extra: json.RawMessage(`{"google":{"thought_signature":"old"}}`)}}, Reasoning: json.RawMessage(`[{"data":"before"}]`)},
			{Role: ChatRoleTool, ToolCallID: "call-0", Text: "done"},
		},
	}, func(text string) { words = append(words, text) })
	require.NoError(t, err)
	require.Equal(t, []string{"Made it ", "bigger."}, words)
	require.Equal(t, "Made it bigger.", result.Text)
	require.Equal(t, "served", result.Model)
	require.Equal(t, int64(120), result.Usage.InputTokens)
	require.Equal(t, int64(9), result.Usage.OutputTokens)
	require.JSONEq(t, `[{"type":"reasoning.encrypted","data":"xyz"}]`, string(result.Reasoning))
	require.Len(t, result.ToolCalls, 2)
	require.Equal(t, `{"actions":[]}`, result.ToolCalls[0].Arguments)
	require.JSONEq(t, `{"google":{"thought_signature":"abc"}}`, string(result.ToolCalls[0].Extra))
	require.Equal(t, "timeline_inspect", result.ToolCalls[1].Name)

	messages := sent["messages"].([]any)
	require.Len(t, messages, 4)
	assistant := messages[2].(map[string]any)
	require.Equal(t, []any{map[string]any{"data": "before"}}, assistant["reasoning_details"])
	call := assistant["tool_calls"].([]any)[0].(map[string]any)
	require.Equal(t, map[string]any{"google": map[string]any{"thought_signature": "old"}}, call["extra_content"])
	require.Equal(t, "call-0", messages[3].(map[string]any)["tool_call_id"])
	require.Equal(t, true, sent["stream"])
}

func TestOpenRouterChatHidesProviderErrors(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		_, _ = io.WriteString(w, `{"error":{"message":"the private prompt was: secret words"}}`)
	}))
	defer server.Close()
	_, err := newChatTestClient(t, server.URL).Chat(context.Background(), ChatRequest{Model: "asked", Messages: []ChatMessage{{Role: ChatRoleUser, Text: "secret words"}}}, nil)
	require.Error(t, err)
	require.False(t, strings.Contains(err.Error(), "secret words"))
}
