package memegeneration

import (
	"context"
	"errors"
	"testing"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/services/contentreview"
	"github.com/stretchr/testify/require"
)

type captionEvaluator func(context.Context, ai.EvaluationRequest) (ai.EvaluationResult, error)

func (fn captionEvaluator) Evaluate(ctx context.Context, request ai.EvaluationRequest) (ai.EvaluationResult, error) {
	return fn(ctx, request)
}

func TestCaptionRoleReviewSharesStructuralRetryBudget(t *testing.T) {
	const reversed = `{"candidates":[{"template_id":"drake","caption_lines":["more features","more code"],"rationale":"Prefer features.","alt_text":"A preference."}]}`
	const corrected = `{"candidates":[{"template_id":"drake","caption_lines":["more code","more features"],"rationale":"Prefer features.","alt_text":"A preference."}]}`
	for _, tc := range []struct {
		name, first, second string
		checks, calls       int
	}{
		{"reversal", reversed, corrected, 1, 2},
		{"malformed correction", reversed, "broken", 1, 2},
		{"invalid first", "broken", corrected, 1, 2},
		{"reversal after structural repair", "broken", reversed, 1, 2},
		{"no candidates", `{"candidates":[]}`, "", 0, 1},
		{"refusal", corrected, "", 1, 1},
		{"unavailable", corrected, "", 1, 1},
		{"cancelled", corrected, "", 1, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			checks, calls := 0, 0
			service, err := New(generationFunc(func(_ context.Context, req ai.GenerateRequest) (ai.GenerateResult, error) {
				calls++
				raw := tc.first
				if calls > 1 {
					raw = tc.second
					if tc.first == reversed {
						require.Contains(t, req.UserPrompt, "visual_role_reversal")
					}
				}
				return ai.GenerateResult{Text: raw, Usage: ai.Usage{TotalTokens: 10}}, nil
			}), "writer")
			require.NoError(t, err)
			service.SetContentReview(contentreview.Checker{Model: "judge", Evaluator: captionEvaluator(func(_ context.Context, req ai.EvaluationRequest) (ai.EvaluationResult, error) {
				checks++
				require.Len(t, req.Questions, 1)
				require.Equal(t, ai.QuestionNoul, req.Questions["visual_role_reversal"].Kind)
				require.Contains(t, string(req.State), `"caption_roles":["reject","prefer"]`)
				require.NotContains(t, string(req.State), "unused")
				if tc.first == reversed {
					require.Contains(t, string(req.State), `"caption_lines":["more features","more code"]`)
				}
				if tc.name == "unavailable" {
					return ai.EvaluationResult{}, errors.New("offline")
				}
				if tc.name == "cancelled" {
					cancel()
				}
				probability := 0.90
				if tc.name == "invalid first" {
					probability = 0.89
				}
				return ai.EvaluationResult{Answers: map[string]ai.Answer{"visual_role_reversal": {Kind: ai.QuestionNoul, Probability: &probability, Refused: tc.name == "refusal"}}}, nil
			})})
			result, err := service.Suggest(ctx, Input{Idea: "Prefer more features over more code", CandidateCount: 1, Templates: []Template{{ID: "unused", Name: "Unused", LineCount: 1}, {ID: "drake", Name: "Drake", LineCount: 2, Semantics: SemanticHint{CaptionRoles: []string{"reject", "prefer"}}}}})
			require.Equal(t, tc.calls, calls)
			require.Equal(t, tc.checks, checks)
			if tc.name == "cancelled" {
				require.ErrorIs(t, err, context.Canceled)
				return
			}
			if tc.name == "malformed correction" || tc.name == "reversal after structural repair" {
				require.ErrorIs(t, err, ErrInvalidResponse)
				return
			}
			require.NoError(t, err)
			require.Equal(t, int64(tc.calls*10), result.Usage.TotalTokens)
			if tc.name == "no candidates" {
				require.Empty(t, result.Candidates)
				return
			}
			require.Len(t, result.Candidates, 1)
			require.Equal(t, []string{"more code", "more features"}, result.Candidates[0].CaptionLines)
		})
	}
}
