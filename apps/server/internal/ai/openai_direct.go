package ai

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/openai/openai-go/v3/option"
)

// NewOpenAI shares the Chat Completions wire format with compatible gateways.
// A direct key must never inherit a configurable gateway URL or provider hints.
func NewOpenAI(key string, timeout time.Duration) (*OpenRouter, error) {
	c, err := NewOpenRouter(OpenRouterConfig{
		APIKey: key, BaseURL: "https://api.openai.com/v1", CompatibleEndpoint: true, Timeout: timeout,
		HTTPClient: &http.Client{
			Timeout:       timeout,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	})
	if err != nil {
		return nil, err
	}
	c.direct = true
	return c, nil
}

func (o *OpenRouter) ProviderName() string {
	if o.direct {
		return "openai"
	}
	if o.customEndpoint {
		return "compatible"
	}
	return "openrouter"
}

func (o *OpenRouter) providerError(err error) error {
	if !o.direct {
		return sanitizeOpenRouterError(err)
	}
	if errors.Is(err, context.Canceled) {
		return context.Canceled
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return context.DeadlineExceeded
	}
	return &ProviderError{Provider: "OpenAI", StatusCode: openRouterStatusCode(err)}
}

type cacheTokens struct {
	Read  int64 `json:"cached_tokens"`
	Write int64 `json:"cache_write_tokens"`
}

// Standard-tier prices per million tokens, https://developers.openai.com/api/docs/pricing.
// Both cache counters are already included in input. Decisions never bills output.
func lunaCost(model string, input, output int64, cache cacheTokens, searches int, decisions bool) *float64 {
	if model != "gpt-6-luna" || input <= 0 || output < 0 || cache.Read < 0 || cache.Write < 0 || cache.Read > input || cache.Write > input-cache.Read {
		return nil
	}
	prompt := float64(input-cache.Read-cache.Write)*.10 + float64(cache.Read)*.01 + float64(cache.Write)*.125
	completion := float64(output) * .50
	if decisions {
		completion = 0
	} else if input > 272000 {
		prompt *= 2
		completion *= 1.5
	}
	usd := (prompt+completion)/1e6 + float64(searches)*.01
	return &usd
}

func (o *OpenRouter) completionUsage(model string, costs openRouterCompletionUsage) Usage {
	u := openRouterUsage(costs)
	if o.direct {
		u.CostUSD = lunaCost(model, u.InputTokens, u.OutputTokens, costs.Details, 0, false)
	}
	return u
}

type directUsage struct {
	Input   *int64      `json:"input_tokens"`
	Output  *int64      `json:"output_tokens"`
	Total   *int64      `json:"total_tokens"`
	Details cacheTokens `json:"input_tokens_details"`
}

func (u directUsage) usage(model string, searches int, decisions bool) DecisionUsage {
	result := DecisionUsage{InputTokens: u.Input, OutputTokens: u.Output, TotalTokens: u.Total}
	if u.Input != nil && (decisions || u.Output != nil) {
		result.CostUSD = lunaCost(model, *u.Input, result.ToUsage().OutputTokens, u.Details, searches, decisions)
	}
	return result
}

// Ideate is the one writing feature that needs a hosted tool.
func (o *OpenRouter) research(ctx context.Context, r GenerateRequest) (GenerateResult, error) {
	if _, _, err := openRouterWebSearchTool(r.WebSearch); err != nil {
		return GenerateResult{}, err
	}
	body := map[string]any{
		"model": r.Model, "store": false,
		"instructions": r.SystemPrompt, "input": r.UserPrompt,
		"max_tool_calls": r.WebSearch.MaxUses, "tool_choice": "required",
		"tools": []any{map[string]any{"type": "web_search", "search_context_size": r.WebSearch.Context}},
	}
	if r.MaxOutputTokens > 0 {
		body["max_output_tokens"] = r.MaxOutputTokens
	}
	if r.ReasoningEffort != "" {
		body["reasoning"] = map[string]string{"effort": string(r.ReasoningEffort)}
	}
	if s := r.ResponseSchema; s != nil {
		body["text"] = map[string]any{"format": map[string]any{"type": "json_schema", "name": s.Name, "strict": true, "schema": compatibleResponseSchema(s.Schema)}}
	}
	var response struct {
		ID, Model, Status string
		Usage             directUsage
		Output            []struct {
			Type    string
			Content []struct{ Type, Text string }
		}
	}
	if err := o.client.Post(ctx, "responses", body, &response, option.WithMaxRetries(0)); err != nil {
		return GenerateResult{}, o.providerError(err)
	}
	var text strings.Builder
	searches := 0
	for _, item := range response.Output {
		if item.Type == "web_search_call" {
			searches++
		}
		for _, part := range item.Content {
			if part.Type == "output_text" {
				text.WriteString(part.Text)
			}
		}
	}
	result := GenerateResult{Model: response.Model, RequestID: response.ID, Usage: response.Usage.usage(r.Model, searches, false).ToUsage()}
	if response.Status != "completed" || searches == 0 || strings.TrimSpace(text.String()) == "" {
		return result, ErrEmptyResponse
	}
	result.Text = text.String()
	return result, nil
}

func openAIQuestion(name string, q Question) map[string]any {
	wire := map[string]any{"name": name, "type": q.Kind, "instructions": q.Instructions}
	switch q.Kind {
	case QuestionNoul:
		wire["type"] = "predicate"
		if q.Criteria != nil {
			wire["instructions"] = q.Instructions + "\nTrue: " + q.Criteria.True + "\nFalse: " + q.Criteria.False
		}
	case QuestionChoice:
		choices := make([]map[string]string, 0, len(q.Options))
		for _, v := range sortedKeys(q.Options) {
			choices = append(choices, map[string]string{"value": v, "description": q.Options[v]})
		}
		wire["choices"] = choices
	case QuestionScore:
		levels := make([]map[string]string, len(q.Levels))
		for i, s := range q.Levels {
			levels[i] = map[string]string{"label": strconv.Itoa(i), "description": s}
		}
		wire["levels"] = levels
	}
	return wire
}

func (o *OpenRouter) evaluateOpenAI(ctx context.Context, r EvaluationRequest) (EvaluationResult, error) {
	result := EvaluationResult{Model: r.Model, RequestedModel: r.Model, Method: DecisionMethodNative, Provider: "openai"}
	questions := make([]map[string]any, 0, len(r.Questions))
	for _, name := range sortedKeys(r.Questions) {
		questions = append(questions, openAIQuestion(name, r.Questions[name]))
	}
	var input any = r.State
	switch r.State[0] {
	case '{', '[':
		input = []any{map[string]any{"role": "user", "content": []any{map[string]any{"type": "input_json", "data": r.State}}}}
	case '"':
	default:
		input = string(r.State)
	}
	var response struct {
		ID, Model string
		Usage     directUsage
		Answers   []directAnswer
	}
	err := o.client.Post(ctx, "decisions", map[string]any{"model": r.Model, "input": input, "questions": questions}, &response, option.WithMaxRetries(0))
	if err != nil {
		return result, o.providerError(err)
	}
	result.RequestID = response.ID
	if response.Model != "" {
		result.Model = response.Model
	}
	result.Usage = response.Usage.usage(r.Model, 0, true)
	if len(response.Answers) != len(questions) {
		return result, ErrInvalidDecisionResponse
	}
	answers := make(map[string]Answer, len(questions))
	for _, item := range response.Answers {
		question, ok := r.Questions[item.Name]
		if _, duplicate := answers[item.Name]; !ok || duplicate {
			return result, ErrInvalidDecisionResponse
		}
		answer, err := item.decode(question)
		if err != nil {
			return result, err
		}
		answers[item.Name] = answer
	}
	result.Answers = answers
	return result, nil
}

type directAnswer struct {
	Name, Type, Choice             string
	Probability, Score, Confidence *float64
	Probabilities                  []struct {
		Value       json.RawMessage
		Probability *float64
	}
}

func (a directAnswer) decode(q Question) (Answer, error) {
	if a.Type == "refusal" {
		return Answer{Kind: q.Kind, Refused: true}, nil
	}
	if a.Confidence != nil && !validProbability(*a.Confidence) {
		return Answer{}, ErrInvalidDecisionResponse
	}
	if a.Type == "predicate" && q.Kind == QuestionNoul && a.Probability != nil && validProbability(*a.Probability) {
		return Answer{Kind: q.Kind, Probability: a.Probability}, nil
	}
	probs, err := a.distribution(q.Kind)
	if err != nil {
		return Answer{}, err
	}
	if a.Type == "choice" && q.Kind == QuestionChoice {
		return validateChoiceAnswer(a.Name, q, a.Choice, probs, a.Confidence)
	}
	if a.Type == "score" && q.Kind == QuestionScore && a.Score != nil {
		return validateScoreAnswer(a.Name, q, *a.Score, probs, nil, a.Confidence)
	}
	return Answer{}, ErrInvalidDecisionResponse
}

func (a directAnswer) distribution(kind QuestionKind) (map[string]float64, error) {
	probs := make(map[string]float64, len(a.Probabilities))
	for _, p := range a.Probabilities {
		var key string
		if kind == QuestionScore {
			key = string(p.Value)
		} else if json.Unmarshal(p.Value, &key) != nil {
			return nil, ErrInvalidDecisionResponse
		}
		if _, ok := probs[key]; ok || p.Probability == nil {
			return nil, ErrInvalidDecisionResponse
		}
		probs[key] = *p.Probability
	}
	return probs, nil
}
