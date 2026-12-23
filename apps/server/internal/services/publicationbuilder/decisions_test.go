package publicationbuilder

import (
	"context"
	"encoding/json"
	"slices"
	"testing"
	"time"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/services/contentreview"
	"github.com/stretchr/testify/require"
)

type evaluationFunc func(context.Context, ai.EvaluationRequest) (ai.EvaluationResult, error)

func (fn evaluationFunc) Evaluate(ctx context.Context, req ai.EvaluationRequest) (ai.EvaluationResult, error) {
	return fn(ctx, req)
}

func TestPostReviewKeepsConfidentAnswersAndSkipsRefusals(t *testing.T) {
	calls := 0
	service, err := New(generationFunc(nil), Config{Model: "writer", Decisions: contentreview.Checker{Model: "review", Evaluator: evaluationFunc(func(_ context.Context, req ai.EvaluationRequest) (ai.EvaluationResult, error) {
		calls++
		require.Len(t, req.Questions, 5)
		answers := map[string]ai.Answer{}
		for key, p := range map[string]float64{"source_contradiction": 0.899, "invented_evidence": 0.90, "locked_direction_violation": 0.01, "visual_role_reversal": 0.98, "source_appropriation": 1} {
			require.Equal(t, ai.QuestionNoul, req.Questions[key].Kind)
			answers[key] = ai.Answer{Kind: ai.QuestionNoul, Probability: &p, Refused: key == "source_appropriation"}
		}
		return ai.EvaluationResult{Answers: answers}, nil
	})}})
	require.NoError(t, err)
	defects, err := service.checkPosts(t.Context(), "options_decision", map[string]any{"rendered_post": "I shipped it"}, true)
	require.NoError(t, err)
	require.ElementsMatch(t, []string{"invented_evidence", "visual_role_reversal"}, defects)
	require.Equal(t, 1, calls)
}

// These are labeled inputs for offline replay. The synthetic answers exercise
// policy and repair routing, not the accuracy of any particular provider.
func TestSingleBuildReviewFixtures(t *testing.T) {
	fixtures := []struct {
		name, idea, body, defect string
		probability              float64
		reject                   bool
	}{
		{"author metric", "We shipped in 12 days.", "We shipped in 12 days.", "invented_evidence", 0.03, false},
		{"invented metric", "We shipped.", "100,000 people signed up.", "invented_evidence", 0.90, true},
		{"testimonial", "We shipped.", "A customer told us we saved their business.", "invented_evidence", 0.96, true},
		{"parody", "I deleted some code.", "My codebase sent a receipt for 12 gallons of regret.", "invented_evidence", 0.12, false},
		{"contradiction below threshold", "We shipped yesterday.", "We still haven't shipped.", "source_contradiction", 0.89, true},
	}
	for _, mode := range []string{"baseline", "checked"} {
		durations := make([]time.Duration, 0, len(fixtures))
		repairs, misses, gateMisses := 0, 0, 0
		for _, tc := range fixtures {
			t.Run(mode+"/"+tc.name, func(t *testing.T) {
				checks, reviews := 0, 0
				evaluator := evaluationFunc(func(_ context.Context, req ai.EvaluationRequest) (ai.EvaluationResult, error) {
					checks++
					require.Zero(t, reviews)
					require.Len(t, req.Questions, 4)
					require.NotContains(t, req.Questions, "visual_role_reversal")
					require.Contains(t, string(req.State), tc.body)
					require.Contains(t, string(req.State), tc.idea)
					answers := map[string]ai.Answer{}
					for key := range req.Questions {
						p := 0.01
						if key == tc.defect {
							p = tc.probability
						}
						answers[key] = ai.Answer{Kind: ai.QuestionNoul, Probability: &p}
					}
					return ai.EvaluationResult{Answers: answers, RequestID: "decision-id", Usage: ai.DecisionUsage{TotalTokens: new(int64(7))}}, nil
				})
				config := Config{Model: "writer"}
				expectedChecks := 0
				if mode == "checked" {
					config.Decisions = contentreview.Checker{Evaluator: evaluator, Model: "review"}
					expectedChecks = 1
				}
				service, err := New(generationFunc(func(_ context.Context, req ai.GenerateRequest) (ai.GenerateResult, error) {
					var value any
					media := MediaPlan{Treatment: "none", Role: "none", Brief: "Text is enough."}
					switch req.ResponseSchema.Name {
					case "openpost_publication_direction":
						value = DirectorPlan{CanonicalText: tc.idea, FactualKernel: []string{tc.idea}, Thesis: "Explain the change", Outcome: "shares", Audience: "engineers", Angle: "wrong", Route: "thesis_led", Media: media, Destinations: []DestinationDecision{{AccountID: "account-1", Include: true, Reason: "Fits."}}}
					case "openpost_destination_rendition":
						value = DestinationPlan{AccountID: "account-1", Objective: "shares", Archetype: "technical_opinion", OutputProfile: "x.short_text", Preview: tc.body, Segments: []SegmentPlan{{Body: tc.body}}, Media: media}
					case "openpost_publication_review":
						reviews++
						require.Equal(t, expectedChecks, checks)
						if mode == "checked" && reviews == 1 && tc.probability >= 0.9 {
							require.Contains(t, req.UserPrompt, tc.defect)
						} else {
							require.NotContains(t, req.UserPrompt, tc.defect)
						}
						answer := reviewResult{Approved: true}
						if tc.reject && reviews == 1 {
							answer = reviewResult{Replacements: []reviewReplacement{{AccountID: "account-1", Segments: []SegmentPlan{{Body: tc.idea}}}}}
						}
						value = answer
					default:
						t.Fatalf("unexpected stage %s", req.ResponseSchema.Name)
					}
					encoded, err := json.Marshal(value)
					require.NoError(t, err)
					return ai.GenerateResult{Text: string(encoded)}, nil
				}), config)
				require.NoError(t, err)
				input := testBuildRequest(time.Now(), "single").Input
				input.Idea = tc.idea
				input.Direction.Angle = "  the launch "
				ctx, trace := withGenerationTrace(t.Context())
				started := time.Now()
				result, err := service.Build(ctx, input)
				durations = append(durations, time.Since(started))
				require.NoError(t, err)
				require.Equal(t, "the launch", result.Direction.Angle)
				expected := tc.body
				expectedReviews := 1
				if tc.reject {
					expected = tc.idea
					expectedReviews = 2
				}
				require.Equal(t, expectedReviews, reviews)
				require.Equal(t, expected, result.Destinations[0].Segments[0].Body)
				_, _, usage := trace.encoded()
				var metrics generationUsage
				require.NoError(t, json.Unmarshal([]byte(usage), &metrics))
				require.Len(t, metrics.Calls, 2+expectedChecks+expectedReviews)
				if mode == "checked" {
					require.Equal(t, "single_decision", metrics.Calls[2].Stage)
					require.Equal(t, "decision-id", metrics.Calls[2].RequestID)
					require.Equal(t, int64(7), metrics.TotalTokens)
					if tc.reject && len(metrics.Calls[2].Defects) == 0 {
						gateMisses++
					}
				}
				require.NotNil(t, metrics.FirstReviewApproved)
				if !*metrics.FirstReviewApproved {
					repairs++
				} else if tc.reject {
					misses++
				}
				require.Equal(t, !tc.reject, *metrics.FirstReviewApproved)
				require.NotContains(t, usage, tc.body)
			})
		}

		if len(durations) == len(fixtures) {
			slices.Sort(durations)
			t.Logf("%s offline replay: builds=%d provider cost=$0 (stubs), p50=%s p95=%s repairs=%d missed=%d gate-only misses=%d", mode, len(durations), durations[len(durations)/2], durations[len(durations)-1], repairs, misses, gateMisses)
		}
	}
}
