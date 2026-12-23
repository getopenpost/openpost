package publicationbuilder

import (
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/stretchr/testify/require"
)

func TestLongReleaseNotesKeepTheirTitleAndLink(t *testing.T) {
	t.Parallel()
	const link = "https://github.com/example/app/releases/tag/v2"
	notes := "App v2\n\n" + strings.Repeat("- Uma correção pequena.\n", 2_000) + "\n" + link

	idea := FitIdea(notes)

	require.LessOrEqual(t, utf8.RuneCountInString(idea), 20_000)
	require.Greater(t, utf8.RuneCountInString(idea), 19_000)
	require.True(t, strings.HasPrefix(idea, "App v2\n"))
	require.True(t, strings.HasSuffix(idea, "pequena.\n\n[...]\n\n"+link), "lines stay whole and the link survives")

	require.Equal(t, "Short.", FitIdea(" Short. "))
	require.Equal(t, 20_000, utf8.RuneCountInString(FitIdea(strings.Repeat("é", 30_000))), "one endless line is cut")
}
