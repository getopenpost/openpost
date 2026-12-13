package workflows

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestTrackedLinkStepsNeedADestinationAndAnExplicitReference(t *testing.T) {
	t.Parallel()
	definition := func(inputs map[string]Value, text string) Definition {
		return Definition{Schema: 1, Source: Source{Kind: "manual"}, Steps: []Step{
			{ID: "link", Kind: KindCreateLink, Name: "Link", Inputs: inputs},
			{ID: "report", Kind: KindLinkReport, Name: "Clicks", Inputs: map[string]Value{"link_id": {Reference: "link.id"}}},
			{ID: "draft", Kind: KindDraft, Name: "Draft", Inputs: map[string]Value{"text": {Literal: text}}},
		}}
	}
	destination := map[string]Value{"destination": {Reference: "source.url"}}
	require.NoError(t, Validate(definition(destination, "Read {{link.short_url}}, {{report.clicks}} clicks"), true))
	require.ErrorContains(t, Validate(definition(nil, "Read it"), true), "configure destination")
	require.ErrorContains(t, Validate(definition(destination, "{{link.long_url}}"), true), "does not exist")
}
