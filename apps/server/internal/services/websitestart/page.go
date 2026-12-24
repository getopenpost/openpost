package websitestart

import (
	"cmp"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/PuerkitoBio/goquery"
	"golang.org/x/net/html"
)

const (
	maxNameCharacters        = 80
	maxHeadlineCharacters    = 180
	maxDescriptionCharacters = 320
	maxLineCharacters        = 400
	maxLines                 = 120
	maxLineTotalCharacters   = 12_000
	minReadableWords         = 25
	loginPageWords           = 120
)

type line struct {
	text    string
	heading bool
	// page is the address of the page the line is on. The front page has none.
	page string
}

type page struct {
	WebsitePage
	lines []line
	words int
	// more lists the other pages that added lines.
	more []string
}

func readPage(document *goquery.Document, pageURL *url.URL) (page, error) {
	result := page{WebsitePage: WebsitePage{
		URL: pageURL.String(), Host: strings.TrimPrefix(pageURL.Hostname(), "www."),
	}}
	title := inline(document.Find("head title").First().Text(), maxHeadlineCharacters)
	result.lines = visibleLines(document)
	for _, item := range result.lines {
		result.words += countWords(item.text)
	}
	if document.Find(`input[type="password"]`).Length() > 0 && result.words < loginPageWords {
		return page{}, errLoginPage
	}
	result.Name = siteName(document, title, result.Host)
	result.Description = inline(meta(document, "og:description", "description", "twitter:description"), maxDescriptionCharacters)
	result.Headline = headline(document, title)
	result.Language = language(document)
	return result, nil
}

func meta(document *goquery.Document, names ...string) string {
	for _, name := range names {
		for _, attribute := range []string{"property", "name"} {
			value, _ := document.Find(`meta[` + attribute + `="` + name + `"]`).First().Attr("content")
			if value = strings.TrimSpace(value); value != "" {
				return value
			}
		}
	}
	return ""
}

var titleSeparator = regexp.MustCompile(`\s+[|·•–—-]\s+|:\s+`)

const maxTitleNameWords = 4

func siteName(document *goquery.Document, title, host string) string {
	label := strings.Split(host, ".")[0]
	key := letters(label)
	named := func(parts []string) string {
		for _, part := range parts {
			if candidate := letters(part); candidate != "" && (candidate == key || strings.Contains(key, candidate)) {
				return inline(part, maxNameCharacters)
			}
		}
		return ""
	}
	if name := meta(document, "og:site_name", "application-name", "apple-mobile-web-app-title"); name != "" {
		// Some sites put their promise behind their name here too.
		return cmp.Or(named(titleSeparator.Split(name, -1)), inline(name, maxNameCharacters))
	}
	parts := titleSeparator.Split(title, -1)
	if name := named(parts); name != "" {
		return name
	}
	if len(parts) > 1 {
		// Titles put the name at one end. The shorter end is the name, the longer one the promise.
		first, last := parts[0], parts[len(parts)-1]
		if utf8.RuneCountInString(last) < utf8.RuneCountInString(first) {
			first = last
		}
		return inline(first, maxNameCharacters)
	}
	// A short title over a matching heading is a name, such as a person's on their own site.
	heading, name := letters(headline(document, "")), letters(title)
	if heading != "" && name != "" && countWords(title) <= maxTitleNameWords && (strings.Contains(heading, name) || strings.Contains(name, heading)) {
		return inline(title, maxNameCharacters)
	}
	if label == "" {
		return host
	}
	return strings.ToUpper(label[:1]) + label[1:]
}

func headline(document *goquery.Document, title string) string {
	for _, selector := range []string{"h1", "h2"} {
		var found string
		document.Find(selector).EachWithBreak(func(_ int, selection *goquery.Selection) bool {
			if !skipped(selection.Nodes[0]) {
				found = inline(nodeText(selection.Nodes[0]), maxHeadlineCharacters)
			}
			return found == ""
		})
		if found != "" {
			return found
		}
	}
	return title
}

var languageTag = regexp.MustCompile(`^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$`)

func language(document *goquery.Document) string {
	value, _ := document.Find("html").First().Attr("lang")
	value = strings.ReplaceAll(strings.TrimSpace(value), "_", "-")
	if !languageTag.MatchString(value) || len(value) > 20 {
		return ""
	}
	return value
}

// visibleLines returns the page's own sentences in reading order. Menus, forms,
// consent notices and text hidden from readers are not the site speaking.
func visibleLines(document *goquery.Document) []line {
	collector := lineCollector{seen: map[string]struct{}{}}
	for _, body := range document.Find("body").Nodes {
		collector.walk(body, false)
	}
	collector.flush(false)
	return collector.lines
}

type lineCollector struct {
	lines   []line
	pending strings.Builder
	seen    map[string]struct{}
	total   int
}

func (collector *lineCollector) walk(node *html.Node, heading bool) {
	if len(collector.lines) >= maxLines || collector.total >= maxLineTotalCharacters {
		return
	}
	switch node.Type {
	case html.TextNode:
		if collector.pending.Len() < maxLineCharacters*4 {
			collector.pending.WriteString(node.Data)
		}
		return
	case html.ElementNode:
		if skipped(node) {
			return
		}
	default:
		return
	}
	block := blockElements[node.Data]
	if block {
		collector.flush(heading)
	}
	inside := heading || headingElements[node.Data]
	for child := node.FirstChild; child != nil; child = child.NextSibling {
		collector.walk(child, inside)
	}
	if block {
		collector.flush(inside)
	} else {
		collector.pending.WriteByte(' ')
	}
}

func (collector *lineCollector) flush(heading bool) {
	text := inline(collector.pending.String(), maxLineCharacters)
	collector.pending.Reset()
	if countWords(text) < 3 {
		return
	}
	if _, repeated := collector.seen[text]; repeated {
		return
	}
	collector.seen[text] = struct{}{}
	collector.lines = append(collector.lines, line{text: text, heading: heading})
	collector.total += utf8.RuneCountInString(text)
}

var (
	headingElements = map[string]bool{"h1": true, "h2": true, "h3": true, "h4": true, "h5": true, "h6": true}
	blockElements   = map[string]bool{
		"address": true, "article": true, "blockquote": true, "body": true, "br": true, "dd": true, "div": true,
		"dl": true, "dt": true, "figcaption": true, "figure": true, "h1": true, "h2": true, "h3": true, "h4": true,
		"h5": true, "h6": true, "header": true, "hr": true, "li": true, "main": true, "ol": true, "p": true,
		"section": true, "summary": true, "details": true, "table": true, "td": true, "th": true, "tr": true, "ul": true,
	}
	silentElements = map[string]bool{
		"script": true, "style": true, "noscript": true, "template": true, "svg": true, "canvas": true, "iframe": true,
		"nav": true, "footer": true, "form": true, "button": true, "select": true, "textarea": true, "dialog": true,
		"object": true, "video": true, "audio": true,
		// Other people's words, such as a customer's praise, are not how the site writes.
		"blockquote": true,
	}
	hiddenStyle = regexp.MustCompile(`(?i)display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0|text-indent\s*:\s*-\d{3,}|(left|top)\s*:\s*-\d{3,}`)
	transparent = regexp.MustCompile(`(?i)opacity\s*:\s*0(\.0+)?\s*(;|$)`)
	// An element that starts transparent and moved is waiting to arrive, not hiding.
	entrance      = regexp.MustCompile(`(?i)transform\s*:|will-change\s*:|filter\s*:`)
	notTheSite    = regexp.MustCompile(`(?i)cookie|consent|gdpr|testimonial`)
	hiddenClass   = regexp.MustCompile(`(?i)(^|\s)(sr-only|visually-hidden|screen-reader-text|hidden)(\s|$)`)
	shownWhenWide = regexp.MustCompile(`(^|\s)(sm|md|lg|xl|2xl|min-\[[^\]]+\]):(block|flex|grid|contents|table|inline[a-z-]*)(\s|$)`)
	// React streams late parts of a page inside hidden elements and moves them into place.
	streamedPart = regexp.MustCompile(`^S:[0-9a-f]+$`)
)

func skipped(node *html.Node) bool {
	if silentElements[node.Data] {
		return true
	}
	streamed := slices.ContainsFunc(node.Attr, func(attribute html.Attribute) bool {
		return attribute.Key == "id" && streamedPart.MatchString(attribute.Val)
	})
	return slices.ContainsFunc(node.Attr, func(attribute html.Attribute) bool {
		return (!streamed || attribute.Key != "hidden") && hidesText(attribute, node.Data == "body")
	})
}

// namesNotice reports whether a class or id says that the element is a notice.
// Utility classes can mention one in a value without being one.
func namesNotice(value string) bool {
	return slices.ContainsFunc(strings.Fields(value), func(name string) bool {
		return !strings.ContainsAny(name, "[(") && notTheSite.MatchString(name)
	})
}

func hidesText(attribute html.Attribute, body bool) bool {
	switch attribute.Key {
	case "hidden":
		return true
	case "aria-hidden":
		return attribute.Val == "true"
	case "role":
		return attribute.Val == "navigation" || attribute.Val == "dialog" || attribute.Val == "alertdialog"
	case "style":
		return hiddenStyle.MatchString(attribute.Val) || transparent.MatchString(attribute.Val) && !entrance.MatchString(attribute.Val)
	case "id":
		return !body && namesNotice(attribute.Val)
	case "class":
		return !body && (namesNotice(attribute.Val) || hiddenClass.MatchString(attribute.Val) && !shownWhenWide.MatchString(attribute.Val))
	}
	return false
}

func nodeText(node *html.Node) string {
	var text strings.Builder
	var walk func(*html.Node)
	walk = func(current *html.Node) {
		if current.Type == html.TextNode {
			text.WriteString(current.Data)
			return
		}
		if current != node && current.Type == html.ElementNode && skipped(current) {
			return
		}
		for child := current.FirstChild; child != nil; child = child.NextSibling {
			walk(child)
		}
		if current != node {
			text.WriteByte(' ')
		}
	}
	walk(node)
	return text.String()
}

var spaceBeforePunctuation = regexp.MustCompile(`\s+([.,;:!?])(\s|$)`)

func inline(text string, limit int) string {
	text = strings.Map(func(character rune) rune {
		switch {
		case unicode.IsSpace(character):
			return ' '
		case unicode.IsControl(character), unicode.Is(unicode.Cf, character) && character != '\u200d':
			return -1
		default:
			return character
		}
	}, strings.ToValidUTF8(text, ""))
	text = strings.Join(strings.Fields(text), " ")
	text = spaceBeforePunctuation.ReplaceAllString(text, "$1$2")
	runes := []rune(text)
	if len(runes) <= limit {
		return text
	}
	cut := string(runes[:limit])
	// Prefer ending on a whole sentence, then on a whole word.
	if end := strings.LastIndexAny(cut, ".!?。！？"); end > len(cut)/2 {
		_, size := utf8.DecodeRuneInString(cut[end:])
		return cut[:end+size]
	}
	if end := strings.LastIndexByte(cut, ' '); end > len(cut)/2 {
		cut = cut[:end]
	}
	return strings.TrimSpace(cut)
}

// countWords also counts languages that write without spaces, where about two
// characters make a word.
func countWords(text string) int {
	words, unspaced := 0, 0
	for _, field := range strings.Fields(text) {
		dense := 0
		for _, character := range field {
			if unicode.In(character, unicode.Han, unicode.Hiragana, unicode.Katakana, unicode.Thai, unicode.Lao, unicode.Khmer, unicode.Myanmar) {
				dense++
			}
		}
		if dense == 0 {
			words++
		}
		unspaced += dense
	}
	return words + (unspaced+1)/2
}

func letters(text string) string {
	return strings.Map(func(character rune) rune {
		if unicode.IsLetter(character) || unicode.IsDigit(character) {
			return unicode.ToLower(character)
		}
		return -1
	}, text)
}

// addressOf returns the page that has this line.
func (site page) addressOf(text string) string {
	for _, item := range site.lines {
		if item.text == text && item.page != "" {
			return item.page
		}
	}
	return site.URL
}
