package publicationbuilder

import (
	"strings"
	"testing"

	"github.com/openpost/backend/internal/ai"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// The posts are real answers to ideas that hold one fact.
func TestFourPostBuildReplacesAPostThatRetellsAnother(t *testing.T) {
	t.Parallel()
	first := map[string]string{
		"The result":      "People keep asking me for AI features. What they actually use is the boring stuff, like the calendar.",
		"The preference":  "People ask me for AI features. What they actually use is the boring stuff, like the calendar.",
		"The confession":  "When deciding what to build, pay attention to what people use. The calendar is a good example.",
		"The observation": "I think boring features deserve more credit. It’s easy to focus on AI requests and overlook the things people actually use, like the calendar.",
	}
	for _, scenario := range []struct{ name, second, label, text string }{
		{name: "replaced", second: "What boring feature would you miss first?", label: "A question", text: "What boring feature would you miss first?"},
		{name: "kept when the second try cannot be used", second: strings.Repeat("x", 281), label: "The preference", text: first["The preference"]},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			t.Parallel()
			model := &optionModel{}
			model.write = func(attempt int, request ai.GenerateRequest) optionDraft {
				label, prompt, _ := strings.Cut(request.UserPrompt, "\n")
				if attempt == 1 {
					return optionDraft{Text: first[label]}
				}
				assert.Equal(t, "The preference", label, "only the later twin is written again")
				assert.Contains(t, prompt, "posts_already_written")
				return optionDraft{Label: "A question", Point: "Asks the reader.", Text: scenario.second}
			}
			service, err := New(model, Config{Model: "writer"})
			require.NoError(t, err)
			result, err := service.Build(t.Context(), BuildInput{OptionCount: 4, Idea: "people ask for AI but use the calendar", DestinationPolicy: DestinationPolicyRequireAll, Destinations: []Destination{{AccountID: "x-1", Platform: "x", AllowedOutputProfiles: []OutputProfile{xPost}}}})
			require.NoError(t, err)
			require.Len(t, result.Options, 4)
			require.Equal(t, scenario.label, result.Options[1].Label)
			require.Equal(t, scenario.text, result.Options[1].CanonicalText)
			for index, label := range map[int]string{0: "The result", 2: "The confession", 3: "The observation"} {
				require.Equal(t, first[label], result.Options[index].CanonicalText)
			}
		})
	}
}
