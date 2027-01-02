package crossposts

import (
	"strings"
	"testing"

	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/posttext"
	"github.com/rivo/uniseg"
	"github.com/stretchr/testify/require"
)

func nobody(platform.AuthoredMention) (posttext.MentionTarget, bool) {
	return posttext.MentionTarget{}, false
}

func bodies(parts []copyText) []string {
	result := make([]string, len(parts))
	for i, part := range parts {
		result[i] = part.body
	}
	return result
}

func TestSplitKeepsWordsLinksNamesAndEmojiWhole(t *testing.T) {
	t.Parallel()
	link := "https://openpost.example/a-long-page"
	family := "👨‍👩‍👧‍👦"
	for name, test := range map[string]struct {
		text  string
		limit int
		want  []string
	}{
		"it fits":                     {"Short enough", 20, []string{"Short enough"}},
		"between paragraphs":          {"One two three.\n\nFour five.", 24, []string{"One two three.", "Four five."}},
		"between sentences":           {"One two three. Four five six.", 20, []string{"One two three.", "Four five six."}},
		"between words":               {"one two three four", 10, []string{"one two", "three four"}},
		"no stub before a long part":  {"Hi.\n\none two three four five", 18, []string{"Hi.\n\none two three", "four five"}},
		"a link on the limit":         {"Read this now " + link, 40, []string{"Read this now", link}},
		"an emoji on the limit":       {"four words and " + family + family, 16, []string{"four words and", family + family}},
		"a script without spaces":     {"今日は新しい機能を公開しました。", 10, []string{"今日は新しい機能を公", "開しました。"}},
		"a word longer than the part": {"supercalifragilistic", 10, nil},
		"a link longer than the part": {link, 10, nil},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			text := prepareText(platform.AuthoredPost{Text: test.text}, "", nobody)
			parts, possible := split(text, func(part copyText) bool { return uniseg.GraphemeClusterCount(part.body) <= test.limit })
			require.Equal(t, test.want != nil, possible)
			if test.want != nil {
				require.Equal(t, test.want, bodies(parts))
			}
		})
	}
}

func TestPeopleAreNamedWithoutReachingStrangers(t *testing.T) {
	t.Parallel()
	text := "Thanks @ana@social.example and @bo! Mail me@openpost.example or https://social.example/@ana"
	start := strings.Index(text, "@ana")
	post := platform.AuthoredPost{Text: text, Mentions: []platform.AuthoredMention{
		{Start: start, End: start + len("@ana@social.example"), Handle: "ana@social.example", DisplayName: "Ana Maria Silva"},
	}}
	result := prepareText(post, "", nobody)
	require.Equal(t, "Thanks Ana Maria Silva and bo! Mail me@openpost.example or https://social.example/@ana", result.body)

	// A name of several words stays together.
	short := post
	short.Text = "Thanks @ana@social.example for this"
	parts, possible := split(prepareText(short, "", nobody), func(part copyText) bool { return len(part.body) <= 19 })
	require.True(t, possible)
	require.Equal(t, []string{"Thanks", "Ana Maria Silva for", "this"}, bodies(parts))

	saved := posttext.MentionTarget{Provider: "workspace", Kind: "profile", ID: "ana"}
	result = prepareText(post, "", func(platform.AuthoredMention) (posttext.MentionTarget, bool) { return saved, true })
	require.Len(t, result.mentions, 1)
	span := result.mentions[0]
	require.Equal(t, "Ana Maria Silva", result.body[span.Start:span.End])
	require.Equal(t, "ana", span.Target.ID)
}

func TestTheRulesTagLeavesNoGap(t *testing.T) {
	t.Parallel()
	for written, want := range map[string]string{
		"Shipped today #post":              "Shipped today",
		"#post Shipped today":              "Shipped today",
		"Shipped #POST today":              "Shipped today",
		"Shipped today\n\n#post":           "Shipped today",
		"Shipped today\n\n#post #indie":    "Shipped today\n\n#indie",
		"One\n#post\nTwo":                  "One\nTwo",
		"Shipped #posts and a#post today":  "Shipped #posts and a#post today",
		"#post":                            "",
		"Obrigado #poste, #post obrigado!": "Obrigado #poste, obrigado!",
	} {
		require.Equal(t, want, prepareText(platform.AuthoredPost{Text: written}, "post", nobody).body, written)
	}
}

func TestAHashtagStandsOnItsOwn(t *testing.T) {
	t.Parallel()
	for text, want := range map[string]bool{
		"#launch":                               true,
		"Out now (#Launch)":                     true,
		"https://example.org/guide #launch":     true,
		"请看 https://example.org/guide，#launch":  true,
		"https://example.org/guide#launch":      false,
		"https://example.org/#/a/#launch":       false,
		"HTTPS://EXAMPLE.ORG/?next=/#launch ok": false,
		"#launchday":                            false,
		"re#launch":                             false,
	} {
		require.Equal(t, want, hasTag(text, "launch"), text)
	}
}
