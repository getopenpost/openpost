package webhtml

import (
	"context"
	"fmt"
	"math/rand/v2"
	"slices"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
	"golang.org/x/net/html"
)

// unclosedTags is a page whose every paragraph opens all earlier tags again.
func unclosedTags(tags, paragraphs int) string {
	var page strings.Builder
	page.WriteString("<p>")
	for i := range tags {
		fmt.Fprintf(&page, "<b a%d>", i)
	}
	return page.String() + strings.Repeat("<p>x", paragraphs)
}

func attributes(count int) string {
	var list strings.Builder
	for i := range count {
		fmt.Fprintf(&list, " a%d", i)
	}
	return list.String()
}

func TestParseRefusesPagesThatCostFarMoreThanTheirSize(t *testing.T) {
	t.Parallel()
	var roots strings.Builder
	for i := range 1_500 {
		fmt.Fprintf(&roots, "<html a%d>", i)
	}
	for name, page := range map[string]string{
		"unclosed tags":           unclosedTags(500, 2_000),
		"many attributes":         "<html" + attributes(maxTagAttributes+1) + ">",
		"attributes added slowly": roots.String(),
		"very deep":               strings.Repeat("<div>", 600),
	} {
		require.Less(t, len(page), 20<<10, name)
		_, err := Parse(t.Context(), []byte(page))
		require.ErrorIs(t, err, ErrTooComplex, name)
	}
}

func TestParseStopsWithItsContext(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	_, err := Parse(ctx, []byte("<p>Hello"))
	require.ErrorIs(t, err, context.Canceled)
}

func TestParseKeepsOrdinaryPages(t *testing.T) {
	t.Parallel()
	article := strings.Repeat(`<p>It has <strong>bold</strong>, <em>soft</em> and <a href="/p">linked</a> words.`, 80)
	// 80 paragraphs with three elements and seven texts each, and the page around them.
	document, err := parse(t.Context(), []byte("<!doctype html><title>Long</title><body>"+article), 4_000)
	require.NoError(t, err)
	require.Len(t, document.Find("body > p > a"), 80)
	require.Equal(t, strings.Repeat("It has bold, soft and linked words.", 80), document.Find("body").Text())

	document, err = Parse(t.Context(), []byte(`<body><!-- note --><table><tr><td>a &lt;b&gt; &amp;amp;<td>c</table>`+
		`<textarea><b></textarea><script>if (a < b && "<p>") {}</script><noscript><img src="/x"></noscript>`+
		`<svg viewBox="0 0 2 2"><linearGradient id="g"/><image href="/i"/><path d="M0 0"/></svg><p>after`))
	require.NoError(t, err)
	require.Equal(t, "a <b> &amp;c", document.Find("table > tbody > tr > td").Text())
	require.Equal(t, "<b>", document.Find("textarea").Text())
	require.Equal(t, `if (a < b && "<p>") {}`, document.Find("script").Text())
	require.Equal(t, `<img src="/x">`, document.Find("noscript").Text())
	drawing, err := document.Drawing(t.Context(), document.Find("body > svg[viewBox]")[0])
	require.NoError(t, err)
	require.Equal(t, `<svg viewBox="0 0 2 2"><linearGradient id="g"></linearGradient><image href="/i"></image><path d="M0 0"></path></svg>`, drawing)
	require.Equal(t, "after", document.Find("body > p").Text())
	require.Empty(t, document.Find("svg *"))
	drawing, err = document.Drawing(t.Context(), document.Find("p")[0])
	require.NoError(t, err)
	require.Empty(t, drawing)

	document, err = Parse(t.Context(), []byte(`<openpost-drawing openpost-drawing="9">own</openpost-drawing><openpost-drawing a><math class="m"><mi>x</mi></math>`))
	require.NoError(t, err)
	require.Equal(t, "own", document.Find("openpost-drawing").First().Text())
	require.Equal(t, "x", document.Find("math.m").Text())
}

func TestDrawingsAreTakenOutWhole(t *testing.T) {
	t.Parallel()
	const drawn = `<openpost-drawing openpost-drawing="0"></openpost-drawing>`
	for page, want := range map[string]string{
		`<p CLASS=x>a<svg><path/></svg>b</>`:      `<p CLASS=x>a` + drawn + `b</>`,
		`a<svg class="logo" a=">"><path></SVG >b`: `a<openpost-drawing openpost-drawing="0" class="logo" a="&gt;"></openpost-drawing>b`,
		`<svg/><i>`:                            drawn + `<i>`,
		`<svg><svg/><svg></svg><path/></svg>b`: drawn + `b`,
		`<svg><title><p>x</p></title><foreignObject><div></div></foreignObject></svg>b`: drawn + `b`,
		`<svg><g><p>x</svg>`:                drawn + `<p>x</svg>`,
		`<div><svg><g></div>b`:              `<div>` + drawn + `</div>b`,
		`<svg><font>a</font><font size=1>b`: drawn + `<font size=1>b`,
		`<svg><style>a<b></style></svg>`:    drawn + `<b></style></svg>`,
		`<svg><![CDATA[</svg><p>]]></svg>b`: drawn + `b`,
		`<svg><!-- </svg> --></svg>b`:       drawn + `b`,
		`<svg>never closed`:                 drawn,
		`<<svg></svg>b>`:                    `<` + drawn + `b>`,
		`<textarea><svg></textarea><script>"<math>"</script><!--<svg>-->`: `<textarea><svg></textarea><script>"<math>"</script><!--<svg>-->`,
		`<math><mi>x</mi><mo>&lt;</mo><mspace/><mn>2</mn></math>b`:        `<openpost-drawing openpost-drawing="0">x&lt;2</openpost-drawing>b`,
		`<math><mtext><b>&lt;svg></b></mtext></math>`:                     `<openpost-drawing openpost-drawing="0">&lt;svg&gt;</openpost-drawing>`,
	} {
		got, drawings, err := takeDrawings(t.Context(), []byte(page))
		require.NoError(t, err)
		require.Equal(t, want, string(got), page)
		require.Len(t, drawings, strings.Count(want, "</openpost-drawing>"), page)
	}
}

// pieces are tags that change what the parser does with the others. Each start
// has its end next to it.
var pieces = strings.Split(`<p>|</p>|x|<p>|<b>|</b>|<a b c>|</a>|<i>|</i>|<font x>|</font>|<font size=1>|</font>|<nobr>|</nobr>|<table>|</table>|`+
	`<tr>|</tr>|<td>|</td>|<caption>|</caption>|<div>|</div>|<div x y>|</div>|<section>|</section>|<svg>|</svg>|<svg/>|<path/>|<math>|</math>|`+
	`<mi>|</mi>|<mglyph>|</mglyph>|<annotation-xml>|</annotation-xml>|<annotation-xml encoding="text/html">|</annotation-xml>|<g>|</g>|`+
	`<path>|</path>|<foreignObject>|</foreignObject>|<desc>|</desc>|<title>|</title>|<style>|</style>|<script>|</script>|<noscript>|</noscript>|`+
	`<textarea>|</textarea>|<xmp>|</xmp>|<iframe>|</iframe>|<select>|</select>|<option>|</option>|<button>|</button>|<li>|</li>|<ul>|</ul>|`+
	`<h1>|</h1>|<br>|</br>|<html a>|</html>|<head>|</head>|<body b c>|</body>|<template>|</template>|<applet>|</applet>|<frameset>|</frameset>|`+
	`<form>|</form>|<img>|<input/>|<!--|-->|<!x>|</>|<![CDATA[|]]>|<|>|"|&lt;|<x-y>|</x-y>|<plaintext>|x y`, "|")

// checkPrice reports whether markup is affordable, and that the parser then
// makes no more of it than its price.
func checkPrice(t *testing.T, markup string) bool {
	nodes, err := price(t.Context(), []byte(markup), 60_000)
	if err != nil {
		require.ErrorIs(t, err, ErrTooComplex)
		return false
	}
	root, err := html.Parse(strings.NewReader(markup))
	if err != nil {
		return false
	}
	require.LessOrEqual(t, countNodes(root), nodes, markup)
	return true
}

// checkPage reports that a page keeps no drawing that the parser would enter.
func checkPage(t *testing.T, markup string) {
	page, _, err := takeDrawings(t.Context(), []byte(markup))
	require.NoError(t, err)
	tokenizer := html.NewTokenizer(strings.NewReader(string(page)))
	for kind := tokenizer.Next(); kind != html.ErrorToken; kind = tokenizer.Next() {
		if name, _ := tokenizer.TagName(); kind == html.StartTagToken || kind == html.SelfClosingTagToken {
			require.NotContains(t, []string{"svg", "math"}, string(name), markup)
		}
	}
	checkPrice(t, string(page))
}

// tangledPage opens a few elements, one of them formatting, and closes them in
// any order, many times over. Then it repeats something short: whatever is still
// open then, every round pays for. The parser keeps few formatting elements that
// look the same, so each one is different.
func tangledPage(seed uint64) string {
	random := rand.New(rand.NewPCG(seed, 2))
	var pattern, ends []string
	open := func(pair int) {
		pattern = append(pattern, pieces[2*pair])
		ends = append(ends, pieces[2*pair+1])
	}
	svg := slices.Index(pieces, "<svg>") / 2
	formatting, drawing := random.IntN(4), random.IntN(6)
	for i := range 1 + random.IntN(5) {
		switch i {
		case formatting:
			open(2 + random.IntN(6))
		case drawing:
			open(svg)
		default:
			open(random.IntN(len(pieces) / 2))
		}
	}
	random.Shuffle(len(ends), func(i, j int) { ends[i], ends[j] = ends[j], ends[i] })
	pattern = append(pattern, ends...)
	for range random.IntN(3) {
		pattern = slices.Insert(pattern, random.IntN(len(pattern)+1), pieces[random.IntN(len(pieces))])
	}
	repeated := []string{"<p>", "x"}
	if random.IntN(4) == 0 {
		repeated = []string{pieces[random.IntN(len(pieces))], pieces[random.IntN(len(pieces))]}
	}
	var page strings.Builder
	count := 0
	write := func(parts []string, times int) {
		for range times {
			for _, piece := range parts {
				if name := strings.Trim(piece, "<>"); isFormatting(strings.Fields(name + " .")[0]) {
					count++
					piece = fmt.Sprintf("<%s n%d>", name, count)
				}
				page.WriteString(piece)
			}
		}
	}
	write(pattern, 15)
	write(repeated, 60)
	return page.String()
}

func TestPriceIsNeverTooLow(t *testing.T) {
	t.Parallel()
	affordable := 0
	for seed := range uint64(8_000) {
		page := tangledPage(seed)
		checkPage(t, page)
		if checkPrice(t, page) {
			affordable++
		}
	}
	require.Greater(t, affordable, 4_000)
}

// The end tags and comments here mean one thing in a drawing and another in HTML.
func TestPriceHoldsWhereDrawingsReadDifferently(t *testing.T) {
	t.Parallel()
	for _, pattern := range []string{
		"<div><b n%d><svg><![CDATA[></svg></b>]]></svg></div>",
		"<div><b n%d><svg><title><style></title></svg></b></style></title></svg></div>",
		"<div><b n%d><svg><style><b><!--</style></svg></b>--></style></svg></div>",
		"<svg><script><!----!><script></script><b n%d>--></script></svg>",
		"<div><b n%d><svg><desc><p></desc></svg></b></div>",
		"<div><b n%d><math><mi><mglyph><p></mglyph></mi></math></b></div>",
	} {
		var page strings.Builder
		for i := range 20 {
			fmt.Fprintf(&page, pattern, i)
		}
		checkPrice(t, page.String()+strings.Repeat("<p>x", 200))
	}
}

func FuzzPrice(f *testing.F) {
	f.Add(uint64(1), "<p><b><svg><style><i></style></svg><p>")
	f.Fuzz(func(t *testing.T, seed uint64, markup string) {
		if len(markup) > 1<<10 {
			return
		}
		for _, page := range []string{tangledPage(seed), markup, strings.Repeat(markup, 10) + strings.Repeat("<p>x", 40)} {
			checkPage(t, page)
			checkPrice(t, page)
		}
	})
}

// countNodes counts nodes and their attributes.
func countNodes(node *html.Node) int {
	count := 1 + len(node.Attr)
	for child := node.FirstChild; child != nil; child = child.NextSibling {
		count += countNodes(child)
	}
	return count
}

func TestTextReadersNeedNoTree(t *testing.T) {
	t.Parallel()
	links, err := LinkTags(t.Context(), []byte(`<head><link rel="icon" sizes="64x64" href="/icon.png">`+unclosedTags(500, 2_000)))
	require.NoError(t, err)
	require.Equal(t, []LinkTag{{Rel: "icon", Href: "/icon.png", Sizes: "64x64"}}, links)

	text, err := PlainText(t.Context(), `<p>Hello <strong>world</strong><script>alert(1)</script><style>.a{}</style><script/>more()</script></p>`)
	require.NoError(t, err)
	require.Equal(t, "Hello world", text)

	text, err = ParagraphText(t.Context(), `<p>First line<br>Second line</p><p>Next &amp; final</p>`)
	require.NoError(t, err)
	require.Equal(t, "First line\nSecond line\n\nNext & final", text)

	text, err = InlineText(t.Context(), `<p>Builder of <b>tools</b></p><p>Sails<br/>weekends</p>`)
	require.NoError(t, err)
	require.Equal(t, "Builder of tools Sails weekends", text)

	text, err = FallbackText(t.Context(), []byte(`<title>Shop</title><nav><ul><li>Home<li>About</ul></nav><p>Open daily`))
	require.NoError(t, err)
	require.Equal(t, "Open daily", strings.TrimSpace(text))

	text, err = extractText(t.Context(), "<p>one<p>two<p>three", textModePlain, 4)
	require.ErrorIs(t, err, ErrTooComplex)
	require.Equal(t, "onetwo", text)

	text, err = BodyText(t.Context(), "<style>p{}</style>"+unclosedTags(500, 2_000))
	require.NoError(t, err)
	require.Equal(t, strings.Repeat("x", 2_000), text)
}
