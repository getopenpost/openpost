package webhtml

import (
	"bytes"
	"context"

	"golang.org/x/net/html"
)

// price returns an upper bound on the nodes and copied attributes html.Parse
// makes of markup, or ErrTooComplex as soon as that passes limit. It only
// reads. The bound also holds for markup with SVG and MathML in it.
func price(ctx context.Context, markup []byte, limit int) (int, error) {
	cost := nodeCost{total: 10, limit: limit, names: map[string]int{}}
	err := cost.read(ctx, markup, "")
	return cost.total, err
}

// nodeCost adds up the price. In every new block the parser opens all
// formatting elements again that it holds as unclosed, so any tag or text can
// cost all of them. An element is surely closed only when everything inside it
// was closed in order; any other one counts for good.
type nodeCost struct {
	total  int
	limit  int
	held   int // nodes and attributes of formatting elements that may be unclosed
	open   []openTag
	names  map[string]int // open tags by name
	untidy int            // open[:untidy] hold something that was not closed in order
	page   int            // attributes of all html and body tags
	lost   bool           // it is not certain where a drawing ended
}

type openTag struct {
	name string
	size int // zero unless the tag is formatting
}

// read adds the tokens of markup. With until, that end tag must be the last one.
//
//nolint:gocyclo // One pass over the tokens of a page.
func (c *nodeCost) read(ctx context.Context, markup []byte, until string) error {
	tokenizer := html.NewTokenizer(bytes.NewReader(markup))
	rawTag := ""
	for count := 0; ; count++ {
		if count%contextCheckInterval == 0 && ctx.Err() != nil {
			return ctx.Err()
		}
		kind := tokenizer.Next()
		switch kind {
		case html.ErrorToken:
			if until != "" {
				return ErrTooComplex
			}
			return endOfInput(tokenizer)
		case html.CommentToken:
			c.total++
			// A drawing may read this as text up to "]]>", and HTML up to ">".
			if raw := tokenizer.Raw(); c.drawing() && bytes.HasPrefix(raw, []byte("<![CDATA[")) && !bytes.HasSuffix(raw, []byte("]]>")) {
				return ErrTooComplex
			}
		case html.DoctypeToken:
			c.total++
		case html.TextToken:
			c.text()
			if raw := tokenizer.Raw(); rawTag != "" && c.drawing() && bytes.IndexByte(raw, '<') >= 0 {
				// A drawing reads the tags in here, and HTML does not. Count them,
				// but do not believe that they close anything.
				c.untidy = len(c.open)
				if err := c.read(ctx, append(bytes.Clone(raw), "</"+rawTag+">"...), rawTag); err != nil {
					return err
				}
				c.untidy = len(c.open)
			}
		case html.EndTagToken:
			name, _ := tokenizer.TagName()
			if until != "" && string(name) == until {
				if tokenizer.Next() != html.ErrorToken {
					return ErrTooComplex
				}
				return nil
			}
			c.end(string(name))
			rawTag = ""
		default:
			tag, complete := readTag(tokenizer, kind)
			if !complete {
				return ErrTooComplex
			}
			c.start(tag)
			rawTag = ""
			if holdsRawText(tag.Data) {
				rawTag = tag.Data
			}
		}
		if c.total > c.limit {
			return ErrTooComplex
		}
	}
}

// drawing reports whether the parser may be inside SVG or MathML.
func (c *nodeCost) drawing() bool { return c.lost || c.names["svg"]+c.names["math"] > 0 }

func (c *nodeCost) text() { c.total += 1 + c.held }

func (c *nodeCost) start(tag html.Token) {
	name, attributes := tag.Data, len(tag.Attr)
	size := 1 + attributes
	c.total += size + c.held
	switch name {
	case "html", "body":
		c.page += attributes
		c.total += c.page // a repeated one is compared with all attributes before it
	case "table", "caption", "col", "colgroup", "tbody", "tfoot", "thead", "tr", "td", "th":
		c.total += 3 // the table parts the page left out
	case "a", "nobr":
		if c.names[name] > 0 {
			c.reorder(size)
		}
	}
	if c.drawing() && (isBreakout(name) || name == "font") {
		c.untidy = len(c.open) // it may have closed the drawing
	}
	if isVoid(name) || tag.Type == html.SelfClosingTagToken && isShape(name) {
		return
	}
	if isFormatting(name) {
		c.held += size
	} else {
		size = 0
	}
	c.open = append(c.open, openTag{name, size})
	c.names[name]++
}

func (c *nodeCost) end(name string) {
	c.total += 1 + c.held
	if isVoid(name) && name != "br" {
		return // the parser ignores it
	}
	if c.names[name] == 0 {
		c.total += min(len(c.open), 512) / 32 // the parser looks for it at every level
		c.untidy = len(c.open)
		if isFormatting(name) {
			c.reorder(0)
		}
		return
	}
	for {
		last := len(c.open) - 1
		closed := c.open[last]
		c.open = c.open[:last]
		c.names[closed.name]--
		tidy := c.untidy <= last
		c.untidy = min(c.untidy, last)
		if (closed.name == "svg" || closed.name == "math") && (!tidy || closed.name != name) {
			c.lost = true
		}
		if closed.name == name {
			if tidy {
				c.held -= closed.size
			} else if closed.size > 0 {
				c.reorder(closed.size)
			}
			return
		}
		c.untidy = last
	}
}

// reorder pays for closing a formatting element around an open block: the
// parser copies it and up to three elements inside it, at most eight times.
func (c *nodeCost) reorder(size int) { c.total += 8 * (size + 3 + c.held) }

func isFormatting(name string) bool {
	switch name {
	case "a", "b", "big", "code", "em", "font", "i", "nobr", "s", "small", "strike", "strong", "tt", "u":
		return true
	default:
		return false
	}
}

func isVoid(name string) bool {
	switch name {
	case "area", "base", "basefont", "bgsound", "br", "col", "embed", "frame", "hr", "image", "img", "input",
		"keygen", "link", "meta", "param", "source", "track", "wbr":
		return true
	default:
		return false
	}
}

// isShape lists elements that drawings close with "/>". HTML leaves them open,
// but there they have no meaning, so other elements close as if they were not.
func isShape(name string) bool {
	switch name {
	case "path", "circle", "rect", "line", "polyline", "polygon", "ellipse", "use", "stop", "animate", "mspace":
		return true
	default:
		return false
	}
}

func holdsRawText(name string) bool {
	switch name {
	case "iframe", "noembed", "noframes", "noscript", "plaintext", "script", "style", "textarea", "title", "xmp":
		return true
	default:
		return false
	}
}
