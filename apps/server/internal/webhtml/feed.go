package webhtml

import (
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"

	"github.com/mmcdole/gofeed"
	"github.com/openpost/backend/internal/bounded"
	"golang.org/x/net/html"
	"golang.org/x/net/html/charset"
)

const (
	maxFeedTokens = 250_000
	maxFeedDepth  = 512
	// maxFeedNodes caps what the HTML in all texts of a feed costs together.
	maxFeedNodes = 2_000_000
	// feedKindBytes is how much of a feed gofeed looks at to tell its kind.
	feedKindBytes = 4_096
)

// ErrNotAFeed reports content that is not an RSS, Atom or JSON feed.
var ErrNotAFeed = errors.New("content is not a readable feed")

// FeedItem is one entry of a feed.
type FeedItem = gofeed.Item

// ParseFeed reads the items of an RSS, Atom or JSON feed. Gofeed gets the data
// as it came: callers recognise entries by what it returns.
func ParseFeed(ctx context.Context, data []byte) ([]*FeedItem, error) {
	if err := checkFeed(ctx, data, maxFeedNodes); err != nil {
		return nil, err
	}
	parser := gofeed.NewParser()
	// Looking for a picture would parse the HTML of every item without limits.
	parser.RSSTranslator = &gofeed.DefaultRSSTranslator{DisableContentImageScan: true}
	feed, err := parser.Parse(bytes.NewReader(data))
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrNotAFeed, err)
	}
	return feed.Items, nil
}

// checkFeed bounds the tokens and depth of an XML feed, and the HTML in those
// texts that gofeed parses without limits: Atom texts with "html" in their type.
// Where the XML is broken, gofeed stops too.
//
//nolint:gocyclo // One pass over the tokens of a feed.
func checkFeed(ctx context.Context, data []byte, nodes int) error {
	if gofeed.DetectFeedType(bytes.NewReader(data[:min(len(data), feedKindBytes)])) == gofeed.FeedTypeJSON {
		return nil
	}
	source := newFeedSource(data)
	type element struct {
		start int64
		kind  string // the type, when it says HTML
	}
	var open []element
	budget := feedBudget{nodes}
	for count := 0; ; count++ {
		if count == maxFeedTokens {
			return ErrTooComplex
		}
		if count%contextCheckInterval == 0 && ctx.Err() != nil {
			return ctx.Err()
		}
		token, err := source.decoder.Token()
		if source.refused {
			return ErrTooComplex
		}
		if err != nil {
			return nil //nolint:nilerr // Gofeed meets the same error and reports it.
		}
		switch token := token.(type) {
		case xml.StartElement:
			if len(open) == maxFeedDepth {
				return ErrTooComplex
			}
			started := element{start: source.decoder.InputOffset()}
			for _, attribute := range token.Attr {
				if attribute.Name.Local == "type" {
					started.kind = strings.ToLower(attribute.Value)
				}
			}
			open = append(open, started)
		case xml.EndElement:
			if len(open) == 0 {
				continue
			}
			ended := open[len(open)-1]
			open = open[:len(open)-1]
			if !strings.Contains(ended.kind, "html") {
				continue
			}
			inner := source.text[ended.start:source.decoder.InputOffset()]
			inner = bytes.TrimSpace(inner[:max(0, bytes.LastIndex(inner, []byte("</")))])
			if err := budget.text(ctx, inner, ended.kind); err != nil {
				return err
			}
		}
	}
}

// feedSource reads the XML of a feed the way gofeed does, and keeps the text
// that its decoder has read from.
type feedSource struct {
	decoder   *xml.Decoder
	text      []byte
	converted bool // from the charset the feed declares
	refused   bool // because of what that would cost
}

func newFeedSource(data []byte) *feedSource {
	// Gofeed drops these bytes too. XML does not allow them.
	source := &feedSource{text: slices.DeleteFunc(slices.Clone(data), func(char byte) bool {
		return char < ' ' && char != '\t' && char != '\n' && char != '\r'
	})}
	source.decoder = xml.NewDecoder(bytes.NewReader(source.text))
	source.decoder.Strict = false
	source.decoder.CharsetReader = source.convert
	return source
}

func (s *feedSource) convert(label string, rest io.Reader) (io.Reader, error) {
	reader, err := charset.NewReaderLabel(label, rest)
	if err != nil {
		return nil, err
	}
	// One byte becomes at most three in UTF-8. But each further declaration
	// would convert the text once more.
	limit := 3*int64(len(s.text)) + 1
	text, err := bounded.Prefix(reader, limit)
	if s.converted || int64(len(text)) == limit {
		s.refused = true
		return nil, ErrTooComplex
	}
	s.converted = true
	s.text = slices.Concat(s.text[:s.decoder.InputOffset()], text)
	return bytes.NewReader(text), err
}

// feedBudget is what is left for the HTML in a feed.
type feedBudget struct{ nodes int }

func (b *feedBudget) price(ctx context.Context, markup []byte) error {
	// An element can stand in many others of type html, and is read for each.
	b.nodes -= len(markup) / 32
	nodes, err := price(ctx, markup, min(maxParsedNodes, max(0, b.nodes)))
	b.nodes -= nodes
	return err
}

// text pays for every document gofeed makes of one Atom text: of what stands
// in the element, and of the HTML that is left when that was unescaped.
func (b *feedBudget) text(ctx context.Context, inner []byte, kind string) error {
	if bytes.Contains(inner, []byte("<![CDATA[")) {
		return b.price(ctx, unescapeSections(inner))
	}
	if bytes.IndexByte(inner, '<') >= 0 {
		if err := b.price(ctx, inner); err != nil {
			return err
		}
		inner = withoutWrapper(inner)
	}
	if !strings.Contains(kind, "xhtml") {
		inner = unescape(inner)
	}
	return b.price(ctx, inner)
}

// withoutWrapper returns the contents of the one <div> that stands around an
// Atom text, or the text as it was. The text must have been priced.
func withoutWrapper(text []byte) []byte {
	root, err := html.Parse(bytes.NewReader(text))
	if err != nil {
		return text
	}
	elements := (&Document{root: root}).Find("body > *")
	if len(elements) != 1 || elements[0].Data != "div" {
		return text
	}
	var contents bytes.Buffer
	for child := range elements[0].ChildNodes() {
		if html.Render(&contents, child) != nil {
			return text
		}
	}
	return contents.Bytes()
}

// unescapeSections unescapes text outside CDATA sections and takes the text
// inside them as it is.
func unescapeSections(text []byte) []byte {
	var result []byte
	for {
		before, rest, found := bytes.Cut(text, []byte("<![CDATA["))
		result = append(result, unescape(before)...)
		if !found {
			return result
		}
		section, after, _ := bytes.Cut(rest, []byte("]]>"))
		result = append(result, section...)
		text = after
	}
}

// unescape decodes entities the way gofeed does: only with their ";", which
// must come within 64 bytes and before any space.
func unescape(text []byte) []byte {
	var result []byte
	for {
		before, entity, found := bytes.Cut(text, []byte("&"))
		result = append(result, before...)
		if !found {
			return result
		}
		end := bytes.IndexAny(entity[:min(len(entity), 63)], "; \t\r\n")
		if end >= 0 && entity[end] == ';' {
			bare := html.UnescapeString("&" + string(entity[:end]))
			if decoded := html.UnescapeString("&" + string(entity[:end+1])); decoded != bare+";" {
				result = append(result, decoded...)
				text = entity[end+1:]
				continue
			}
		}
		result = append(result, '&')
		text = entity
	}
}
