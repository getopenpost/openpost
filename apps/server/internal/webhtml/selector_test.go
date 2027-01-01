package webhtml

import (
	"context"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

const shopPage = `<body class="font-sans"><header class="top"><nav><a id="start" class="btn md:block" href="/start">Start</a></nav></header>
<main><section class="hero"><div class="card"><p>One</p><button id="go" type="submit" class="bg-[#4f39f6] cta">Go</button></div></section>
<ul><li><a id="one" href="/1">1</a></li><li><a id="two" lang="pt-PT">2</a></li><li><a id="three" href="/3">3</a></li></ul></main>`

func TestSelectorsMatchAsInABrowser(t *testing.T) {
	t.Parallel()
	document, err := Parse(t.Context(), []byte(shopPage))
	require.NoError(t, err)
	nodes := document.Find("a, button")
	require.Len(t, nodes, 5)
	matcher := NewMatcher(t.Context())
	for selector, want := range map[string]string{
		`.btn.md\:block`:                        "start",
		`header > nav a.btn`:                    "start",
		`body header nav a`:                     "start",
		`body main section div .cta`:            "go",
		`button[type="submit"].bg-\[\#4f39f6\]`: "go",
		`p + button`:                            "go",
		`p ~ .cta`:                              "go",
		`a + a`:                                 "",
		`a:link`:                                "start one three",
		`li:nth-child(2) a`:                     "two",
		`li:nth-child(2n+1) > a`:                "one three",
		`li:not(:first-child) a`:                "two three",
		`li ~ li a`:                             "two three",
		`a:not(.btn, #two)`:                     "one three",
		`a:not(header a)`:                       "one two three",
		`a:lang(pt)`:                            "two",
		`HEADER>NAV>A`:                          "start",
		`.font-sans .hero > .card button:enabled`: "go",
		`*`:                "start go one two three",
		`a[href="/1"]`:     "one",
		`a[href$=" > b"]`:  "",
		`main main a`:      "",
		`a >`:              "",
		`a::before`:        "",
		`a, button`:        "",
		`:not(:not(.btn))`: "start",
		// A space or sign in brackets, or after the digits of an escape, joins nothing.
		`[ type = "submit" ]`:                      "go",
		`nav [href="/start"][class~='btn']`:        "start",
		`a:not([href = "/1"], [href ~= "x"], p a)`: "start two three",
		`.\62 tn.md\:block`:                        "start",
		`nav .\000062tn`:                           "start",
		`a:not(nav a, .x a, p > a)`:                "one two three",
		`li a:not( :nth-child( 2n + 1 ) )`:         "",
		`a:lang(pt):not(main nav)`:                 "two",
	} {
		compiled, found := matcher.Compile(selector), []string{}
		for _, node := range nodes {
			if compiled.Matches(node) {
				found = append(found, Attr(node, "id"))
			}
		}
		require.Equal(t, want, strings.Join(found, " "), selector)
	}
	count, known := matcher.Compile("a").Count(nodes, 2)
	require.Equal(t, 2, count, "counting stops at its limit")
	require.True(t, known)
	count, known = matcher.Compile("a >").Count(nodes, 2)
	require.Zero(t, count)
	require.True(t, known, "a selector that is not valid matches nothing")
}

func TestSelectorsThatSearchOrBacktrackAreNotTried(t *testing.T) {
	t.Parallel()
	matcher := NewMatcher(t.Context())
	for _, selector := range []string{
		`:has(a)`, `:contains("x")`, `:matches(x)`, `:containsOwn("x")`, `:haschild(a)`,
		`:not(x * * * a)`, `a:not(b c, d e f)`, `a:not(b :not(c d))`, `a:not(b :not(c, d e))`, `a:not(:not(b c) d)`,
		`a:not(b c:lang(x) d)`, `a:not(b\( c d)`, `a:not(b\62  c d)`, strings.Repeat("a", MaxSelectorLength+1),
	} {
		require.Nil(t, matcher.Compile(selector), selector)
		_, known := matcher.Compile(selector).Count(nil, 1)
		require.False(t, known, selector)
	}
}

func TestSelectorWorkIsBounded(t *testing.T) {
	t.Parallel()
	const levels = 60
	page := strings.Repeat("<div>", levels) + "<a>Go"
	document, err := Parse(t.Context(), []byte(page))
	require.NoError(t, err)
	link := document.Find("a")
	spent := func(matcher *Matcher) int { return maxSelectorWork - matcher.work }

	matcher := NewMatcher(t.Context())
	require.False(t, matcher.Compile("x"+strings.Repeat(" *", 30)+" a").Matches(link...))
	require.Less(t, spent(matcher), 30*(levels+10), "every ancestor is tested once for each part")

	// A test costs as much as the attributes it may read.
	long := strings.Repeat("c ", 8<<10)
	document, err = Parse(t.Context(), []byte(`<p class="`+long+`">`))
	require.NoError(t, err)
	matcher = NewMatcher(t.Context())
	require.True(t, matcher.Compile(".c").Matches(document.Find("p")...))
	require.Greater(t, spent(matcher), len(long)/4)

	document, err = Parse(t.Context(), []byte(strings.Repeat("<hr>", maxMatchSteps+2)))
	require.NoError(t, err)
	_, known := NewMatcher(t.Context()).Compile("p ~ hr").Count(document.Find("hr:last-child"), 1)
	require.False(t, known, "the walk over the siblings is too long")

	matcher = NewMatcher(t.Context())
	matcher.work = 10
	require.True(t, matcher.Compile("a").Matches(link...))
	_, known = matcher.Compile("body a").Count(link, 1)
	require.False(t, known, "the walk to <body> costs more than is left")
	require.Nil(t, matcher.Compile("a"), "nothing is left to spend")

	ctx, cancel := context.WithCancel(t.Context())
	selector := NewMatcher(ctx).Compile("a")
	require.True(t, selector.Matches(link...))
	cancel()
	_, known = selector.Count(link, 1)
	require.False(t, known)
}
