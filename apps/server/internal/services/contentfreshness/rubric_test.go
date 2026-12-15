package contentfreshness

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/ai"
	"github.com/stretchr/testify/require"
)

func TestFreshnessEvidence(t *testing.T) {
	now := time.Date(2026, 1, 2, 1, 0, 0, 0, time.UTC)
	west, err := time.LoadLocation("America/Los_Angeles")
	require.NoError(t, err)
	for _, tc := range []struct {
		text, choice              string
		confidence, expiry, event float64
		want                      string
	}{
		{"Launching v2 today!", TimeSensitive, .85, .96, .8, TimeSensitive},
		{"Join our livestream this Friday", TimeSensitive, .93, .1, .98, TimeSensitive},
		{"Black Friday ends tonight!", TimeSensitive, .99, .99, .91, TimeSensitive},
		{"Today I learned to cache results", "evergreen", .97, .1, .1, "evergreen"},
		{"What we learned in 2025", "historical", .95, .02, .02, "historical"},
		{"On 2025-03-01 we launched v1", "historical", .91, .1, .2, "historical"},
		{"Join us every Friday", "evergreen", .9, .05, .1, "evergreen"},
		{"News this week", TimeSensitive, .84, .3, .7, Uncertain},
		{"Offer ends 2026-01-01", Uncertain, .5, .5, .1, TimeSensitive},
		{"Register by January 1, 2026", Uncertain, .6, .7, .1, TimeSensitive},
		{"Expires 2025-02-29", Uncertain, .7, .92, .1, Uncertain},
		{"Live at 3pm", "evergreen", .9, .12, .93, Uncertain},
	} {
		t.Run(tc.text, func(t *testing.T) {
			result := ai.EvaluationResult{Answers: map[string]ai.Answer{
				"freshness":                {Kind: ai.QuestionChoice, Choice: tc.choice, Probabilities: map[string]float64{tc.choice: tc.confidence}},
				"contains_expiry_language": {Kind: ai.QuestionNoul, Probability: &tc.expiry},
				"event_dependent":          {Kind: ai.QuestionNoul, Probability: &tc.event},
			}}
			got, err := classify(result, tc.text, now)
			require.NoError(t, err)
			require.Equal(t, tc.want, got.Freshness)
		})
	}
	require.False(t, expired("Offer ends 2026-01-01", now.In(west)))
	require.True(t, expired("Offer ends 2026-01-01", now))
}
