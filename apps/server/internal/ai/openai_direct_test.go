package ai

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestDirectOpenAI(t *testing.T) {
	var request map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		request = nil
		_ = json.NewDecoder(r.Body).Decode(&request)
		if r.Header.Get("Authorization") != "Bearer test-key" || r.Header.Get("X-Title") != "" {
			t.Error("wrong provider headers")
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/decisions":
			fmt.Fprint(w, `{"id":"dec","model":"gpt-6-luna","usage":{"input_tokens":1000,"output_tokens":3,"total_tokens":1003,"input_tokens_details":{"cached_tokens":100,"cache_write_tokens":200}},"answers":[{"name":"reply","type":"predicate","probability":0.8},{"name":"kind","type":"choice","choice":"help","probabilities":[{"value":"help","probability":0.9},{"value":"other","probability":0.1}],"confidence":0.9},{"name":"rank","type":"score","score":0.9,"probabilities":[{"value":0,"probability":0.1},{"value":1,"probability":0.9}]}]}`)
		case "/v1/chat/completions":
			if request["stream"] == true {
				w.Header().Set("Content-Type", "text/event-stream")
				fmt.Fprint(w, "data: "+`{"id":"a","choices":[{"delta":{"content":"OK"}}],"usage":{"prompt_tokens":1000,"completion_tokens":100,"total_tokens":1100}}`+"\n\ndata: [DONE]\n\n")
			} else {
				fmt.Fprint(w, `{"id":"a","choices":[{"message":{"content":"OK"}}],"usage":{"prompt_tokens":1000,"completion_tokens":100,"total_tokens":1100}}`)
			}
		case "/v1/responses":
			fmt.Fprint(w, `{"id":"r","status":"completed","model":"gpt-6-luna","output":[{"type":"web_search_call","status":"completed"},{"type":"message","content":[{"type":"output_text","text":"OK"}]}],"usage":{"input_tokens":1000,"output_tokens":100,"total_tokens":1100}}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	client, err := NewOpenRouter(OpenRouterConfig{APIKey: "test-key", BaseURL: server.URL + "/v1", CompatibleEndpoint: true})
	require.NoError(t, err)
	client.direct = true
	state, _ := JSONState(map[string]any{"comment": "Help"})
	result, err := client.Evaluate(context.Background(), EvaluationRequest{Model: "gpt-6-luna", State: state, Questions: map[string]Question{"reply": NoulQuestion("Reply?", nil), "kind": ChoiceQuestion("Classify", map[string]string{"help": "Help", "other": "Other"}), "rank": ScoreQuestion("Rank", []string{"Low", "High"})}})
	require.NoError(t, err)
	require.NotContains(t, request, "provider")
	require.Len(t, request["questions"], 3)
	require.Equal(t, "openai", result.Provider)
	require.Equal(t, "help", result.Answers["kind"].Choice)
	require.Equal(t, 0.9, *result.Answers["rank"].Score)
	require.InDelta(t, 0.000096, *result.Usage.CostUSD, 1e-10)
	chat, err := client.Chat(context.Background(), ChatRequest{Model: "gpt-6-luna", ReasoningEffort: ReasoningEffortLow, Messages: []ChatMessage{{Role: ChatRoleUser, Text: "Hi"}}, Tools: []ChatTool{{Name: "list", Parameters: map[string]any{"type": "object"}}}}, nil)
	require.NoError(t, err)
	require.Equal(t, "none", request["reasoning_effort"])
	require.Equal(t, false, request["store"])
	require.InDelta(t, 0.00015, *chat.Usage.CostUSD, 1e-10)
	req := GenerateRequest{Model: "gpt-6-luna", UserPrompt: "Write"}
	out, err := client.Generate(t.Context(), req)
	require.NoError(t, err)
	require.Equal(t, "OK", out.Text)
	require.InDelta(t, 0.00015, *out.Usage.CostUSD, 1e-10)
	req.WebSearch = WebSearchConfig{Enabled: true, MaxResults: 3, MaxUses: 2, MaxTotalResults: 6, MaxCharactersPerResult: 100, Context: WebSearchContextLow}
	out, err = client.Generate(t.Context(), req)
	require.NoError(t, err)
	require.Equal(t, false, request["store"])
	require.Equal(t, float64(2), request["max_tool_calls"])
	require.InDelta(t, 0.01015, *out.Usage.CostUSD, 1e-10)
}
