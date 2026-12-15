package ai

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestOpenRouterDecisionDoesNotRetryAnUncertainResponse(t *testing.T) {
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls++
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte(`{"error":{"message":"private provider detail"}}`))
	}))
	defer server.Close()
	adapter, err := NewOpenRouter(OpenRouterConfig{APIKey: "test-key", BaseURL: server.URL + "/api/v1"})
	require.NoError(t, err)
	_, err = adapter.Decide(t.Context(), DecisionRequest{Model: "typesafe/jev-1.13", Input: "A report", Criteria: "Is this a bug?"})
	require.Error(t, err)
	require.NotContains(t, err.Error(), "private provider detail")
	require.Equal(t, 1, calls)
}

func TestOpenRouterDecisionDoesNotFollowRedirects(t *testing.T) {
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if calls == 1 {
			w.Header().Set("Location", r.URL.Path+"/redirected")
			w.WriteHeader(http.StatusTemporaryRedirect)
			return
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()
	adapter, err := NewOpenRouter(OpenRouterConfig{APIKey: "test-key", BaseURL: server.URL + "/api/v1"})
	require.NoError(t, err)
	_, err = adapter.Decide(t.Context(), DecisionRequest{Model: "typesafe/jev-1.13", Input: "A report", Criteria: "Is this a bug?"})
	require.Error(t, err)
	require.Equal(t, 1, calls)
}

func TestCompatibleEndpointDecisionDoesNotRetryAnUncertainResponse(t *testing.T) {
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls++
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte(`{"error":{"message":"private gateway detail"}}`))
	}))
	defer server.Close()
	adapter, err := NewOpenRouter(OpenRouterConfig{APIKey: "gateway-key", BaseURL: server.URL + "/gateway/v1", CompatibleEndpoint: true})
	require.NoError(t, err)
	_, err = adapter.Decide(t.Context(), DecisionRequest{Model: "local-classifier", Input: "A report", Criteria: "Is this a bug?"})
	require.Error(t, err)
	require.NotContains(t, err.Error(), "private gateway detail")
	require.Equal(t, 1, calls)
}

func TestOpenRouterEvaluateMultiQuestionNativeV1Contract(t *testing.T) {
	var gotPath string
	var gotBody map[string]any
	calls := 0

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		gotPath = r.URL.Path
		require.NoError(t, json.NewDecoder(r.Body).Decode(&gotBody))
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"id": "dec_123",
			"model": "typesafe/jev-1.13",
			"provider": "typesafe",
			"usage": {"input_tokens": 120, "output_tokens": 0, "cost": 0.000005},
			"answers": {
				"needs_reply": {"type": "noul", "noul": 0.91},
				"intent": {
					"type": "choice",
					"choice": "sales",
					"probabilities": {"sales": 0.84, "support": 0.12, "other": 0.04},
					"confidence": 0.78
				},
				"urgency": {
					"type": "score",
					"score": 1.65,
					"probabilities": {"0": 0.10, "1": 0.25, "2": 0.65},
					"legend": {"0": "No action needed", "1": "Ordinary reply", "2": "Urgent customer blocker"},
					"confidence": 0.71
				},
				"sensitive_check": {"type": "refusal"}
			}
		}`))
	}))
	defer server.Close()

	adapter, err := NewOpenRouter(OpenRouterConfig{
		APIKey:     "test-key",
		BaseURL:    server.URL + "/api/v1",
		Provider:   "typesafe",
		RequireZDR: true,
	})
	require.NoError(t, err)

	state, err := JSONState(map[string]any{"comment": "Does the starter plan include analytics?"})
	require.NoError(t, err)

	result, err := adapter.Evaluate(t.Context(), EvaluationRequest{
		Model: "typesafe/jev-1.13",
		State: state,
		Questions: map[string]Question{
			"needs_reply": NoulQuestion("Does the comment ask a genuine question?", &BinaryCriteria{
				True:  "Asks for concrete information",
				False: "Statement or rhetorical remark",
			}),
			"intent": ChoiceQuestion("Primary intent of the comment", map[string]string{
				"sales":   "Pricing or buying question",
				"support": "Help with an existing account",
				"other":   "Neither sales nor support",
			}),
			"urgency": ScoreQuestion("How urgent is a reply?", []string{
				"No action needed",
				"Ordinary reply",
				"Urgent customer blocker",
			}),
			"sensitive_check": NoulQuestion("Evaluate sensitive attribute", nil),
		},
	})
	require.NoError(t, err)
	require.Equal(t, 1, calls)
	require.Equal(t, "/api/v1/decisions", gotPath)
	require.Equal(t, DecisionMethodNative, result.Method)
	require.Equal(t, "dec_123", result.RequestID)
	require.Equal(t, "typesafe/jev-1.13", result.Model)
	require.Equal(t, "typesafe", result.Provider)
	require.NotNil(t, result.Usage.InputTokens)
	require.Equal(t, int64(120), *result.Usage.InputTokens)
	require.NotNil(t, result.Usage.OutputTokens)
	require.Equal(t, int64(0), *result.Usage.OutputTokens)
	require.NotNil(t, result.Usage.TotalTokens)
	require.Equal(t, int64(120), *result.Usage.TotalTokens)
	require.NotNil(t, result.Usage.CostUSD)
	require.InDelta(t, 0.000005, *result.Usage.CostUSD, 1e-9)

	// Verify wire request shape uses structured state and `criteria` across all three kinds.
	stateWire, ok := gotBody["state"].(map[string]any)
	require.True(t, ok)
	require.Equal(t, "Does the starter plan include analytics?", stateWire["comment"])
	providerWire := gotBody["provider"].(map[string]any)
	require.Equal(t, "deny", providerWire["data_collection"])
	require.Equal(t, true, providerWire["require_parameters"])
	require.Equal(t, true, providerWire["zdr"])
	require.Equal(t, false, providerWire["allow_fallbacks"])
	require.Equal(t, []any{"typesafe"}, providerWire["only"])

	qWire := gotBody["questions"].(map[string]any)
	noulWire := qWire["needs_reply"].(map[string]any)
	require.Equal(t, "noul", noulWire["type"])
	require.Equal(t, map[string]any{"true": "Asks for concrete information", "false": "Statement or rhetorical remark"}, noulWire["criteria"])
	choiceWire := qWire["intent"].(map[string]any)
	require.Equal(t, "choice", choiceWire["type"])
	require.Equal(t, map[string]any{"sales": "Pricing or buying question", "support": "Help with an existing account", "other": "Neither sales nor support"}, choiceWire["criteria"])
	scoreWire := qWire["urgency"].(map[string]any)
	require.Equal(t, "score", scoreWire["type"])
	require.Equal(t, []any{"No action needed", "Ordinary reply", "Urgent customer blocker"}, scoreWire["criteria"])

	// Verify validated typed accessors.
	prob, refused, err := result.Noul("needs_reply")
	require.NoError(t, err)
	require.False(t, refused)
	require.InDelta(t, 0.91, prob, 1e-9)

	_, refused, err = result.Noul("sensitive_check")
	require.NoError(t, err)
	require.True(t, refused)

	intent, err := result.Choice("intent")
	require.NoError(t, err)
	require.Equal(t, "sales", intent.Choice)
	margin, ok := intent.Margin()
	require.True(t, ok)
	require.InDelta(t, 0.72, margin, 1e-9)

	urgency, err := result.Score("urgency")
	require.NoError(t, err)
	require.NotNil(t, urgency.Score)
	require.InDelta(t, 1.65, *urgency.Score, 1e-9)
	require.Equal(t, "Urgent customer blocker", urgency.Legend["2"])
}

func TestOpenRouterDecideRejectsRefusal(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"id": "dec_refused",
			"model": "typesafe/jev-1.13",
			"usage": {"input_tokens": 12, "output_tokens": 0},
			"answers": {"matched": {"type": "refusal"}}
		}`))
	}))
	defer server.Close()

	adapter, err := NewOpenRouter(OpenRouterConfig{APIKey: "test-key", BaseURL: server.URL + "/api/v1"})
	require.NoError(t, err)

	res, err := adapter.Decide(t.Context(), DecisionRequest{Model: "typesafe/jev-1.13", Input: "text", Criteria: "criterion"})
	require.ErrorIs(t, err, ErrDecisionRefused)
	require.Equal(t, "dec_refused", res.RequestID)
	require.Equal(t, int64(12), res.Usage.InputTokens)
}

func TestCompatibleGatewayEvaluateMultiQuestionStructuredChat(t *testing.T) {
	var gotPath string
	var gotReferer string
	var gotBody map[string]any

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotReferer = r.Header.Get("HTTP-Referer")
		require.NoError(t, json.NewDecoder(r.Body).Decode(&gotBody))
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"id": "chatcmpl_42",
			"model": "local-classifier",
			"choices": [{
				"message": {
					"content": "{\"needs_reply\":{\"refused\":false,\"probability\":0.88},\"intent\":{\"refused\":false,\"choice\":\"support\",\"probabilities\":{\"sales\":0.15,\"support\":0.85},\"confidence\":0.70},\"urgency\":{\"refused\":false,\"score\":1.2,\"confidence\":0.65},\"blocked\":{\"refused\":true,\"probability\":0}}"
				}
			}],
			"usage": {"prompt_tokens": 90, "completion_tokens": 35, "total_tokens": 125}
		}`))
	}))
	defer server.Close()

	adapter, err := NewOpenRouter(OpenRouterConfig{
		APIKey:             "gateway-key",
		BaseURL:            server.URL + "/gateway/v1",
		CompatibleEndpoint: true,
		Provider:           "typesafe",
		RequireZDR:         true,
	})
	require.NoError(t, err)

	state, err := TextState("My export failed with 500")
	require.NoError(t, err)

	result, err := adapter.Evaluate(t.Context(), EvaluationRequest{
		Model: "local-classifier",
		State: state,
		Questions: map[string]Question{
			"needs_reply": NoulQuestion("Needs a reply?", nil),
			"intent":      ChoiceQuestion("Primary intent", map[string]string{"sales": "Sales", "support": "Support"}),
			"urgency":     ScoreQuestion("Urgency", []string{"Low", "Medium", "High"}),
			"blocked":     NoulQuestion("Disallowed check", nil),
		},
	})
	require.NoError(t, err)
	require.Equal(t, "/gateway/v1/chat/completions", gotPath)
	require.Empty(t, gotReferer)
	require.NotContains(t, gotBody, "provider")
	require.Equal(t, DecisionMethodStructuredChat, result.Method)
	require.Equal(t, "chatcmpl_42", result.RequestID)
	require.NotNil(t, result.Usage.TotalTokens)
	require.Equal(t, int64(125), *result.Usage.TotalTokens)

	prob, refused, err := result.Noul("needs_reply")
	require.NoError(t, err)
	require.False(t, refused)
	require.InDelta(t, 0.88, prob, 1e-9)

	_, refused, err = result.Noul("blocked")
	require.NoError(t, err)
	require.True(t, refused)

	intent, err := result.Choice("intent")
	require.NoError(t, err)
	require.Equal(t, "support", intent.Choice)
	margin, ok := intent.Margin()
	require.True(t, ok)
	require.InDelta(t, 0.70, margin, 1e-9)

	urgency, err := result.Score("urgency")
	require.NoError(t, err)
	require.InDelta(t, 1.2, *urgency.Score, 1e-9)
}

func TestEvaluateRejectsInvalidRequestsBeforeNetworkDispatch(t *testing.T) {
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls++
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()

	adapter, err := NewOpenRouter(OpenRouterConfig{APIKey: "test-key", BaseURL: server.URL + "/api/v1"})
	require.NoError(t, err)

	cases := []struct {
		name string
		req  EvaluationRequest
	}{
		{
			name: "missing model",
			req:  EvaluationRequest{State: json.RawMessage(`"ok"`), Questions: map[string]Question{"q": NoulQuestion("check", nil)}},
		},
		{
			name: "invalid JSON state",
			req:  EvaluationRequest{Model: "typesafe/jev-1.13", State: json.RawMessage(`{bad`), Questions: map[string]Question{"q": NoulQuestion("check", nil)}},
		},
		{
			name: "invalid question ID",
			req:  EvaluationRequest{Model: "typesafe/jev-1.13", State: json.RawMessage(`"ok"`), Questions: map[string]Question{"bad id!": NoulQuestion("check", nil)}},
		},
		{
			name: "mutually exclusive question fields",
			req: EvaluationRequest{Model: "typesafe/jev-1.13", State: json.RawMessage(`"ok"`), Questions: map[string]Question{
				"q": {Kind: QuestionNoul, Instructions: "check", Options: map[string]string{"a": "A", "b": "B"}},
			}},
		},
		{
			name: "choice needs at least two options",
			req:  EvaluationRequest{Model: "typesafe/jev-1.13", State: json.RawMessage(`"ok"`), Questions: map[string]Question{"q": ChoiceQuestion("pick", map[string]string{"only": "one"})}},
		},
		{
			name: "score needs at least two levels",
			req:  EvaluationRequest{Model: "typesafe/jev-1.13", State: json.RawMessage(`"ok"`), Questions: map[string]Question{"q": ScoreQuestion("rate", []string{"only"})}},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := adapter.Evaluate(t.Context(), tc.req)
			require.ErrorIs(t, err, ErrInvalidDecisionRequest)
		})
	}
	require.Zero(t, calls)
}

func TestEvaluateRejectsMalformedResponsesWhilePreservingUsage(t *testing.T) {
	cases := []struct {
		name string
		body string
	}{
		{
			name: "duplicate answer key",
			body: `{"id":"dec_1","model":"typesafe/jev-1.13","usage":{"input_tokens":15,"output_tokens":0},"answers":{"q":{"type":"noul","noul":0.4},"q":{"type":"noul","noul":0.6}}}`,
		},
		{
			name: "unexpected extra answer",
			body: `{"id":"dec_1","model":"typesafe/jev-1.13","usage":{"input_tokens":15,"output_tokens":0},"answers":{"q":{"type":"noul","noul":0.4},"extra":{"type":"noul","noul":0.2}}}`,
		},
		{
			name: "unknown choice option",
			body: `{"id":"dec_1","model":"typesafe/jev-1.13","usage":{"input_tokens":15,"output_tokens":0},"answers":{"q":{"type":"noul","noul":0.4},"c":{"type":"choice","choice":"invented"},"s":{"type":"score","score":1}}}`,
		},
		{
			name: "score out of bounds",
			body: `{"id":"dec_1","model":"typesafe/jev-1.13","usage":{"input_tokens":15,"output_tokens":0},"answers":{"q":{"type":"noul","noul":0.4},"c":{"type":"choice","choice":"a"},"s":{"type":"score","score":2.5}}}`,
		},
		{
			name: "choice probabilities do not sum to one",
			body: `{"id":"dec_1","model":"typesafe/jev-1.13","usage":{"input_tokens":15,"output_tokens":0},"answers":{"q":{"type":"noul","noul":0.4},"c":{"type":"choice","choice":"a","probabilities":{"a":0.5,"b":0.1}},"s":{"type":"score","score":1}}}`,
		},
		{
			name: "legend mismatch",
			body: `{"id":"dec_1","model":"typesafe/jev-1.13","usage":{"input_tokens":15,"output_tokens":0},"answers":{"q":{"type":"noul","noul":0.4},"c":{"type":"choice","choice":"a"},"s":{"type":"score","score":1,"legend":{"0":"Low","1":"Wrong"}}}}`,
		},
	}

	req := EvaluationRequest{
		Model: "typesafe/jev-1.13",
		State: json.RawMessage(`"hello"`),
		Questions: map[string]Question{
			"q": NoulQuestion("check", nil),
			"c": ChoiceQuestion("pick", map[string]string{"a": "A", "b": "B"}),
			"s": ScoreQuestion("rate", []string{"Low", "High"}),
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(tc.body))
			}))
			defer server.Close()

			adapter, err := NewOpenRouter(OpenRouterConfig{APIKey: "test-key", BaseURL: server.URL + "/api/v1"})
			require.NoError(t, err)

			result, err := adapter.Evaluate(t.Context(), req)
			require.ErrorIs(t, err, ErrInvalidDecisionResponse)
			require.Nil(t, result.Answers)
			require.Equal(t, "dec_1", result.RequestID)
			require.NotNil(t, result.Usage.InputTokens)
			require.Equal(t, int64(15), *result.Usage.InputTokens)
		})
	}
}
