package publicationpreflight

import (
	"testing"

	"github.com/openpost/backend/internal/ai"
	"github.com/stretchr/testify/require"
)

func TestPreflightOffline(t *testing.T) {
	for _, text := range []string{"[INSERT LINK]", "Next: TODO", "Date TBD", "Hi {{name}}", "https://example.com/offer"} {
		report := New(nil, nil, "").Check(t.Context(), "ws", "user", []Variant{{Segments: []Segment{{ID: "one", Text: text}}}}, false)
		require.False(t, report.AIEvaluated)
		require.Len(t, report.Findings, 1)
		require.Equal(t, "unfinished_placeholder", report.Findings[0].Code)
	}
	require.False(t, unfinished("We replaced “TODO”, '[INSERT DATE]', `{{name}}` and \"TBD\" in TODOIST."))
}

func TestPreflightPerDestination(t *testing.T) {
	text := []Segment{{ID: "one", Text: "Screenshot below. Details in the comments."}}
	variants := []Variant{
		{AccountID: "a", Segments: text, SupportsComment: true},
		{AccountID: "b", Segments: text, HasMedia: true, SupportsComment: true, FirstComment: "Details"},
		{AccountID: "c", Segments: text, HasMedia: true},
	}
	b := newBatch(variants, false)
	require.Len(t, b.questions, 3)
	require.NotContains(t, b.questions, "disclosure_review_recommended")
	require.NotContains(t, b.questions, "voice_avoid_conflict")
	b.answers.Answers = map[string]ai.Answer{
		"promises_attachment":    {Kind: ai.QuestionNoul, Probability: new(0.90)},
		"promises_first_comment": {Kind: ai.QuestionNoul, Probability: new(0.95)},
		"unfinished_placeholder": {Kind: ai.QuestionNoul, Probability: new(0.899)},
	}
	require.Equal(t, []PreflightFinding{
		{Code: "missing_attachment", Severity: "warning", AccountID: "a", SegmentID: "one", Field: "media"},
		{Code: "missing_first_comment", Severity: "warning", AccountID: "a", SegmentID: "one", Field: "first_comment"},
		{Code: "first_comment_unsupported", Severity: "warning", AccountID: "c", SegmentID: "one", Field: "text"},
	}, b.findings(variants))
}
