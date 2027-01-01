package webhtml

import (
	"bytes"
	"context"
	"io"
	"strconv"
	"strings"

	"golang.org/x/net/html"
)

// placeholderTag stands in a page where a drawing was. An attribute of the same
// name, always the first, holds the number of the drawing.
const placeholderTag = "openpost-drawing"

// drawing is an <svg> or <math> as the page had it.
type drawing struct {
	name   string
	source []byte
}

// takeDrawings returns the page with a placeholder for every <svg> and <math>,
// and those drawings. A placeholder has the attributes of its drawing, and the
// text of a <math>. Everything else stays as written.
//
// Inside SVG and MathML html.Parse reads text, comments and tags by other rules
// than anywhere else (NextIsNotRawText and AllowCDATA in parseForeignContent).
// Its other calls of NextIsNotRawText need a parser without scripting, which
// this package never asks for. So in a page without drawings it reads exactly
// the tokens that a Tokenizer gives, and price can count them.
func takeDrawings(ctx context.Context, body []byte) ([]byte, []drawing, error) {
	reader := &pageReader{Tokenizer: html.NewTokenizer(bytes.NewReader(body))}
	var page bytes.Buffer
	var drawings []drawing
	copied := 0
	for count := 0; ; count++ {
		if count%contextCheckInterval == 0 && ctx.Err() != nil {
			return nil, nil, ctx.Err()
		}
		kind := reader.next()
		if kind == html.ErrorToken {
			page.Write(body[copied:])
			return page.Bytes(), drawings, endOfInput(reader.Tokenizer)
		}
		if kind != html.StartTagToken && kind != html.SelfClosingTagToken {
			continue
		}
		token, complete := readTag(reader.Tokenizer, kind)
		if token.Data != "svg" && token.Data != "math" {
			continue
		}
		if !complete {
			return nil, nil, ErrTooComplex
		}
		page.Write(body[copied:reader.start])
		start, text := reader.start, strings.Builder{}
		if copied = reader.end; kind == html.StartTagToken {
			copied = reader.endOfDrawing(token.Data, &text)
		}
		if token.Data == "svg" {
			text.Reset()
		}
		placeholder := html.Token{Type: html.StartTagToken, Data: placeholderTag}
		placeholder.Attr = append([]html.Attribute{{Key: placeholderTag, Val: strconv.Itoa(len(drawings))}}, token.Attr...)
		drawings = append(drawings, drawing{token.Data, body[start:copied]})
		page.WriteString(placeholder.String() + html.EscapeString(text.String()) + "</" + placeholderTag + ">")
	}
}

// pageReader knows where in the page its token is.
type pageReader struct {
	*html.Tokenizer
	start, end int
}

func (r *pageReader) next() html.TokenType {
	kind := r.Next()
	r.start, r.end = r.end, r.end+len(r.Raw())
	return kind
}

// endOfDrawing reads on to where a drawing ends: after its end tag, before the
// first tag that cannot be inside one, or at the end of the page.
//
//nolint:gocyclo // One pass over the tokens of a drawing.
func (r *pageReader) endOfDrawing(name string, text *strings.Builder) int {
	depth := 1
	point, points := "", 0 // open elements of the drawing that hold HTML
	defer r.AllowCDATA(false)
	for {
		r.AllowCDATA(point == "")
		kind := r.next()
		switch kind {
		case html.ErrorToken:
			return r.end
		case html.TextToken:
			text.WriteString(r.Token().Data)
		case html.StartTagToken, html.SelfClosingTagToken:
			tag, _ := readTag(r.Tokenizer, kind)
			if point == "" {
				if leavesDrawing(tag) {
					return r.start
				}
				r.NextIsNotRawText()
			}
			switch {
			case kind == html.SelfClosingTagToken:
			case tag.Data == name:
				depth++
			case tag.Data == point, point == "" && holdsHTML(name, tag.Data):
				point = tag.Data
				points++
			}
		case html.EndTagToken:
			tag, _ := r.TagName()
			switch string(tag) {
			case name:
				if depth--; depth == 0 {
					return r.end
				}
			case point:
				if points--; points == 0 {
					point = ""
				}
			default:
				if point == "" && isBreakout(string(tag)) {
					return r.start
				}
			}
		}
	}
}

func holdsHTML(drawing, tag string) bool {
	switch tag {
	case "foreignobject", "desc", "title":
		return drawing == "svg"
	case "mi", "mo", "mn", "ms", "mtext", "annotation-xml":
		return drawing == "math"
	default:
		return false
	}
}

func leavesDrawing(tag html.Token) bool {
	if tag.Data != "font" {
		return isBreakout(tag.Data)
	}
	for _, attribute := range tag.Attr {
		if attribute.Key == "color" || attribute.Key == "face" || attribute.Key == "size" {
			return true
		}
	}
	return false
}

// isBreakout lists the HTML elements that end a drawing they stand in.
func isBreakout(name string) bool {
	switch name {
	case "b", "big", "blockquote", "body", "br", "center", "code", "dd", "div", "dl", "dt", "em", "embed",
		"h1", "h2", "h3", "h4", "h5", "h6", "head", "hr", "i", "img", "li", "listing", "menu", "meta", "nobr",
		"ol", "p", "pre", "ruby", "s", "small", "span", "strong", "strike", "sub", "sup", "table", "tt", "u",
		"ul", "var":
		return true
	default:
		return false
	}
}

// readTag reads a tag with at most maxTagAttributes attributes and reports
// whether that was all of them.
func readTag(tokenizer *html.Tokenizer, kind html.TokenType) (html.Token, bool) {
	name, more := tokenizer.TagName()
	token := html.Token{Type: kind, Data: string(name)}
	for more {
		if len(token.Attr) == maxTagAttributes {
			return token, false
		}
		var key, value []byte
		key, value, more = tokenizer.TagAttr()
		token.Attr = append(token.Attr, html.Attribute{Key: string(key), Val: string(value)})
	}
	return token, true
}

func endOfInput(tokenizer *html.Tokenizer) error {
	if err := tokenizer.Err(); err != io.EOF {
		return err
	}
	return nil
}
