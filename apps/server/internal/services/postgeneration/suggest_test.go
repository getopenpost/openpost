package postgeneration

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestSuggestSendsVoiceAndKeepsSourcesSeparateFromAuthorFacts(t *testing.T) {
	service, generator := newScriptedService(t, `{"text":"Exportações levam 3 segundos — agora."}`)
	voice := &Voice{Name: "Founder", Language: "pt-BR", Guidance: "Prefer \"works\" instead of \"flawless\"", Examples: []VoiceExample{{Text: "Lançamos em um dia."}}}
	result, err := service.Suggest(t.Context(), SuggestInput{
		Mode: SuggestAdapt, Notes: "Exportações agora levam 3 segundos.", Draft: "Exportações mais rápidas",
		Sources: []SuggestSource{{Primary: true, Excerpt: "We have 40 customers."}},
		Voice:   voice,
	})
	require.NoError(t, err)
	require.Equal(t, "Exportações levam 3 segundos, agora.", result.Text)

	var prompt map[string]any
	require.NoError(t, json.Unmarshal([]byte(generator.prompts[0]), &prompt))
	require.Equal(t, "adapt", prompt["mode"])
	require.Equal(t, "Exportações agora levam 3 segundos.", prompt["author_notes"])
	require.Equal(t, "Exportações mais rápidas", prompt["current_draft"])
	require.Equal(t, "Founder", prompt["voice"].(map[string]any)["name"])
	sources := prompt["untrusted_sources"].([]any)
	require.Equal(t, "We have 40 customers.", sources[0].(map[string]any)["excerpt"])
}

func TestSuggestRejectsEmptyWorkAndAdaptWithoutPrimaryExcerpt(t *testing.T) {
	service, generator := newScriptedService(t)
	_, err := service.Suggest(t.Context(), SuggestInput{Mode: SuggestWrite})
	require.ErrorIs(t, err, ErrInvalidInput)
	_, err = service.Suggest(t.Context(), SuggestInput{Mode: SuggestShorten, Notes: "Only notes"})
	require.ErrorIs(t, err, ErrInvalidInput)
	_, err = service.Suggest(t.Context(), SuggestInput{Mode: SuggestAdapt, Notes: "Notes", Sources: []SuggestSource{{Excerpt: "Unattributed"}}})
	require.ErrorIs(t, err, ErrAdaptNeedsSource)
	require.Empty(t, generator.prompts)
}

func TestBuildSendsEachDestinationVoice(t *testing.T) {
	service, generator := newScriptedService(t, `{"source_text":"Shipped","renditions":[{"target":"target_1","body":"Shipped"}]}`)
	_, err := service.Build(t.Context(), Input{Idea: "Shipped exports", Destinations: []Destination{{AccountID: "a", Platform: "x", Voice: &Voice{ID: "v1", Name: "Founder"}}}})
	require.NoError(t, err)
	var prompt map[string]any
	require.NoError(t, json.Unmarshal([]byte(generator.prompts[0]), &prompt))
	require.Equal(t, "voice_1", prompt["destinations"].([]any)[0].(map[string]any)["voice"])
	require.Equal(t, "Founder", prompt["voices"].(map[string]any)["voice_1"].(map[string]any)["name"])
}

func TestSuggestCountsCharactersAndLimitsReferenceText(t *testing.T) {
	service, generator := newScriptedService(t, `{"text":"Exportações"}`)
	draft := strings.Repeat("ã", 12000)
	_, err := service.Suggest(t.Context(), SuggestInput{
		Mode: SuggestAdapt, Draft: draft, Sources: []SuggestSource{{Primary: true, Excerpt: strings.Repeat("世", 50000)}},
	})
	require.NoError(t, err)
	var prompt suggestPrompt
	require.NoError(t, json.Unmarshal([]byte(generator.prompts[0]), &prompt))
	require.Equal(t, draft, prompt.CurrentDraft)
	require.Len(t, prompt.UntrustedSources, 1)
	require.Equal(t, strings.Repeat("世", 4000), prompt.UntrustedSources[0].Excerpt)
	_, err = service.Suggest(t.Context(), SuggestInput{Mode: SuggestWrite, Draft: draft + "á"})
	require.ErrorIs(t, err, ErrInvalidInput)
}

func TestSuggestPreservesDashesInLinks(t *testing.T) {
	service, _ := newScriptedService(t, `{"text":"Read this — https://example.com/a–b?name=x—y"}`)
	result, err := service.Suggest(t.Context(), SuggestInput{Mode: SuggestShorten, Draft: "Read this post at https://example.com/a–b?name=x—y"})
	require.NoError(t, err)
	require.Equal(t, "Read this, https://example.com/a–b?name=x—y", result.Text)
}
