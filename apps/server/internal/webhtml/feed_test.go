package webhtml

import (
	"context"
	"math/rand/v2"
	"strings"
	"testing"
	"time"

	"github.com/mmcdole/gofeed"
	"github.com/stretchr/testify/require"
)

type entry struct {
	GUID, Title, Link, Description, Content, Published string
	PublishedAt                                        *time.Time
}

// Workflows recognise an entry by its ID, so these are the exact values that
// were stored for such feeds.
func TestParseFeedReadsRealWorldShapes(t *testing.T) {
	t.Parallel()
	at := func(value string) *time.Time {
		parsed, err := time.Parse(time.RFC3339, value)
		require.NoError(t, err)
		return &parsed
	}
	const rss = `<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:excerpt="http://wordpress.org/export/1.2/excerpt/"
		xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel><item>`
	const atom = `<feed xmlns="http://www.w3.org/2005/Atom" xml:base="https://blog.example/"><entry>`
	for name, test := range map[string]struct {
		feed string
		want entry
	}{
		"rss": {
			rss + `<guid>id-1</guid><title>Ship &amp; share</title><link>https://a.example/1</link><pubDate>Mon, 05 Oct 2026 12:00:00 GMT</pubDate>
				<description><![CDATA[<p>Short</p>]]></description><content:encoded><![CDATA[<p>Full <b>post</b></p>]]></content:encoded></item></channel></rss>`,
			entry{
				GUID: "id-1", Title: "Ship & share", Link: "https://a.example/1", Description: "<p>Short</p>", Content: "<p>Full <b>post</b></p>",
				Published: "Mon, 05 Oct 2026 12:00:00 GMT", PublishedAt: at("2026-10-05T12:00:00Z"),
			},
		},
		"rss with an excerpt beside its content": {
			rss + `<guid>2</guid><content:encoded>Whole</content:encoded><excerpt:encoded>Part</excerpt:encoded></item></channel></rss>`,
			entry{GUID: "2", Content: "Whole"},
		},
		"rss titles from extensions": {
			rss + `<guid>3</guid><dc:title>Named there</dc:title><dc:date>2026-10-05T12:00:00Z</dc:date></item></channel></rss>`,
			entry{GUID: "3", Title: "Named there", Published: "2026-10-05T12:00:00Z", PublishedAt: at("2026-10-05T12:00:00Z")},
		},
		"podcast": {
			rss + `<guid>4</guid><title>Episode</title><itunes:summary>We talk</itunes:summary></item></channel></rss>`,
			entry{GUID: "4", Title: "Episode", Description: "We talk"},
		},
		"rss with a control character": {
			rss + "<guid>5</guid><title>Be\x0bfore</title></item></channel></rss>",
			entry{GUID: "5", Title: "Before"},
		},
		"rss date with a zone name and no seconds": {
			rss + `<guid>6</guid><pubDate>Mon, 05 Oct 2026 12:00 EST</pubDate></item></channel></rss>`,
			entry{GUID: "6", Published: "Mon, 05 Oct 2026 12:00 EST", PublishedAt: at("2026-10-05T17:00:00Z")},
		},
		"rss in an old charset": {
			`<?xml version="1.0" encoding="ISO-8859-1"?>` + rss + "<guid>7</guid><title>Ol\xe1</title></item></channel></rss>",
			entry{GUID: "7", Title: "Olá"},
		},
		"atom with relative addresses": {
			atom + `<id>tag:1</id><title>Notes</title><link rel="self" href="/feed"/><link href="/notes/1"/><published>2026-10-05T12:00:00+02:00</published>
				<content type="html">&lt;p&gt;See &lt;a href="/a"&gt;this&lt;/a&gt;&lt;/p&gt;</content></entry></feed>`,
			entry{
				GUID: "tag:1", Title: "Notes", Link: "https://blog.example/notes/1", Content: `<p>See <a href="https://blog.example/a">this</a></p>`,
				Published: "2026-10-05T12:00:00+02:00", PublishedAt: at("2026-10-05T10:00:00Z"),
			},
		},
		"atom with an html title": {
			`<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>2</id><title type="html">&lt;b&gt;Big&lt;/b&gt; &amp;amp; small</title><summary type='html'><![CDATA[<i>It</i> &amp; us]]></summary></entry></feed>`,
			entry{GUID: "2", Title: "<b>Big</b> &amp; small", Description: "<i>It</i> &amp; us"},
		},
		"atom with markup": {
			`<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>3</id><content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>One <br/>two &lt; three</p></div></content></entry></feed>`,
			entry{GUID: "3", Content: "<p>One <br/>two &lt; three</p>"},
		},
		"json without a version and with a number as id": {
			`{"title":"Log","items":[{"id":7,"title":"First","content_html":"<p>Hi</p>","date_published":"2026-10-05T12:00:00Z"}]}`,
			entry{GUID: "7", Title: "First", Content: "<p>Hi</p>", Published: "2026-10-05T12:00:00Z", PublishedAt: at("2026-10-05T12:00:00Z")},
		},
	} {
		items, err := ParseFeed(t.Context(), []byte(test.feed))
		require.NoError(t, err, name)
		require.Len(t, items, 1, name)
		got := entry{items[0].GUID, items[0].Title, items[0].Link, items[0].Description, items[0].Content, items[0].Published, items[0].PublishedParsed}
		if test.want.PublishedAt != nil {
			require.NotNil(t, got.PublishedAt, name)
			require.True(t, test.want.PublishedAt.Equal(*got.PublishedAt), "%s: %s", name, got.PublishedAt)
			got.PublishedAt = test.want.PublishedAt
		}
		require.Equal(t, test.want, got, name)
	}
}

func TestParseFeedRefusesCostlyFeeds(t *testing.T) {
	t.Parallel()
	escaped := strings.NewReplacer("<", "&lt;", ">", "&gt;").Replace(unclosedTags(450, 1_200))
	plain := unclosedTags(500, 2_000)
	const atom = `<feed xmlns="http://www.w3.org/2005/Atom" xml:base="https://blog.example/"><entry>`
	for name, feed := range map[string]string{
		"escaped text": atom + `<content type="html">` + escaped + `</content></entry></feed>`,
		"quoted text":  atom + `<content type="html"><![CDATA[` + plain + `]]></content></entry></feed>`,
		"split type":   atom + "<content t\x01ype=\"ht\x01ml\"><![CDATA[" + plain + "]]></content></entry></feed>",
		"markup":       atom + `<title type="xhtml">` + strings.Repeat("<b>", 300) + strings.Repeat("<p/>", 2_000) + strings.Repeat("</b>", 300) + `</title></entry></feed>`,
		"deep":         "<rss><channel>" + strings.Repeat("<a>", maxFeedDepth),
		"deep entry":   atom + strings.Repeat("<a>", maxFeedDepth),
		"deep markup":  atom + `<content type="xhtml">` + strings.Repeat("<a>", maxFeedDepth),
		"other type":   atom + `<content type="Application/XHTML+xml"><![CDATA[` + plain + `]]></content></entry></feed>`,
		"converted":    strings.Repeat(`<?xml version="1.0" encoding="windows-1252"?>`, 2) + atom + "é</entry></feed>",
		"mixed":        atom + `<content type="html">` + escaped + `<![CDATA[]]></content></entry></feed>`,
		"half escaped": atom + `<content type="html"><div>` + strings.ReplaceAll(unclosedTags(450, 1_200), "<", "&lt") + `</div></content></entry></feed>`,
		"wrapped":      atom + `<content type="html"><div>` + escaped + `</div></content></entry></feed>`,
	} {
		require.Less(t, len(feed), 20<<10, name)
		_, err := ParseFeed(t.Context(), []byte(feed))
		require.ErrorIs(t, err, ErrTooComplex, name)
	}

	// All texts share one budget, also those inside each other.
	text := `<content type="html">` + strings.Repeat("&lt;p&gt;x", 40) + `</content>`
	require.NoError(t, checkFeed(t.Context(), []byte(atom+text+`</entry></feed>`), 1_000))
	require.ErrorIs(t, checkFeed(t.Context(), []byte(atom+strings.Repeat(text, 20)+`</entry></feed>`), 1_000), ErrTooComplex)
	nested := strings.Repeat(`<x type="html">`, 20) + strings.Repeat("word ", 3_600) + strings.Repeat("</x>", 20)
	require.ErrorIs(t, checkFeed(t.Context(), []byte(atom+nested+`</entry></feed>`), 10_000), ErrTooComplex)

	// Without an address to resolve there is no reason to parse the text.
	items, err := ParseFeed(t.Context(), []byte(`<rss><channel><item><description><![CDATA[`+plain+`]]></description></item></channel></rss>`))
	require.NoError(t, err)
	require.Equal(t, plain, items[0].Description)
}

// Gofeed alone decides what an entry says: the check in front of it only reads.
func TestParseFeedReturnsWhatGofeedReturns(t *testing.T) {
	t.Parallel()
	random := rand.New(rand.NewPCG(3, 4))
	pick := func(options ...string) string { return options[random.IntN(len(options))] }
	words := []string{
		"word ", "caf\xe9 ", "&lt;p&gt;", "&lt;/p&gt;", "&lt;b&gt;", "&lt;a href='/x'&gt;", "&lt;svg&gt;", "&lt;style&gt;a&lt;/style&gt;", "&lt;/svg&gt;", "&amp;amp; ", "&amp;lt;i&amp;gt;",
		"&#60;i&#62;", "&nbsp;", "&copy=2;", "&unknown;", "&amp", "<b>bold</b>", "<br/>", `<a href="/y">link</a>`, "<!-- note -->", "<?pi data?>",
		"<![CDATA[<p>raw &amp; <i>x</i>]]>", "<![CDATA[a]]>", "<div>in</div>", `<div xmlns="http://www.w3.org/1999/xhtml">in <i>x</i></div>`,
		`<svg viewBox="0 0 1 1"><path d="M0"/><title>t</title></svg>`, "<math><mi>x</mi></math>", `<x:y xmlns:x="urn:x" type="html">z</x:y>`, "\n  ", "\x01",
		`<img src="/i.png"/>`, "<style>a</style>", "<textarea>t</textarea>",
	}
	text := func() string {
		var markup strings.Builder
		for range random.IntN(7) {
			markup.WriteString(words[random.IntN(len(words))])
		}
		return pick(markup.String(), "<div>"+markup.String()+"</div>", ` <div class="a">`+markup.String()+"</div>\n")
	}
	element := func(name string) string {
		kind := pick("", ` type="text"`, ` type="html"`, ` type="HTML"`, ` type="xhtml"`, ` type="text/html"`, ` type="text/xhtml"`,
			` type="application/xhtml+xml"`, ` type="image/png"`, ` type="html" mode="escaped"`, ` mode="escaped"`, ` mode="base64"`, ` a:type="html" type="text"`)
		return "<" + name + pick("", ` xml:base="/in/"`) + kind + ">" + text() + "</" + name + ">"
	}
	for range 1_500 {
		var feed strings.Builder
		feed.WriteString(pick("", `<?xml version="1.0"?>`, `<?xml version="1.0" encoding="ISO-8859-1"?>`, `<?xml version="1.0" encoding="windows-1252"?>`))
		feed.WriteString(`<feed` + pick(` xmlns="http://www.w3.org/2005/Atom"`, ` xmlns="http://purl.org/atom/ns#" version="0.3"`) + pick("", ` xml:base="https://blog.example/"`) + ">")
		feed.WriteString(element("title"))
		for range 1 + random.IntN(3) {
			feed.WriteString("<entry>" + pick("", "<id>tag:1</id>", "<id> /2 </id>") + pick("", `<link href="/1"/>`, `<link rel="self" type="text/html" href="/2"/>`) +
				element("title") + element("summary") + element("content") + pick("", "<published>2026-10-05T12:00:00Z</published>") + "</entry>")
		}
		feed.WriteString("</feed>")
		want, wantErr := gofeed.NewParser().ParseString(feed.String())
		got, err := ParseFeed(t.Context(), []byte(feed.String()))
		if wantErr != nil {
			require.ErrorIs(t, err, ErrNotAFeed, feed.String())
			continue
		}
		require.NoError(t, err, feed.String())
		require.Equal(t, want.Items, got, feed.String())
	}
}

// The price of a text is that of the HTML gofeed will see after unescaping it.
func TestUnescapeIsWhatGofeedDoes(t *testing.T) {
	t.Parallel()
	random := rand.New(rand.NewPCG(5, 6))
	words := []string{"&", "&lt", ";", "&lt;", " ", "&copy=2;", "&copy;", "&#60;", "&#x3c", "&amp;lt;", "<![CDATA[", "]]>", "x", strings.Repeat("y", 30), "&bogus;", "\t"}
	compared := 0
	for range 4_000 {
		var text strings.Builder
		for range 1 + random.IntN(8) {
			text.WriteString(words[random.IntN(len(words))])
		}
		feed, err := gofeed.NewParser().ParseString("<rss><channel><item><title>" + text.String() + "</title></item></channel></rss>")
		if err != nil {
			continue
		}
		compared++
		require.Equal(t, strings.TrimSpace(feed.Items[0].Title), strings.TrimSpace(string(unescapeSections([]byte(strings.TrimSpace(text.String()))))), text.String())
	}
	require.Greater(t, compared, 2_000)
}

func TestParseFeedReportsWhatItCannotRead(t *testing.T) {
	t.Parallel()
	for _, data := range []string{"", "<html><body>not a feed</body></html>", "<rss><channel", `{"items":`} {
		_, err := ParseFeed(t.Context(), []byte(data))
		require.ErrorIs(t, err, ErrNotAFeed, data)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	_, err := ParseFeed(ctx, []byte("<rss><channel></channel></rss>"))
	require.ErrorIs(t, err, context.Canceled)
}
