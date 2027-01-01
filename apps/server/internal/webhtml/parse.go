package webhtml

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"github.com/andybalholm/cascadia"
	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"
)

const (
	// maxParsedNodes caps the nodes and copied attributes one document can produce.
	maxParsedNodes = 500_000
	// maxTagAttributes caps the attributes of one tag.
	maxTagAttributes = 1_000
	// contextCheckInterval is how many tokens are read between looks at the context.
	contextCheckInterval = 256
)

// Document is a parsed page. Its <svg> elements are empty: [Document.Drawing]
// reads what was in them. Its <math> elements hold only their text.
type Document struct {
	root     *html.Node
	drawings map[*html.Node][]byte
}

// constant is a selector written in our code. Other packages cannot name the
// type, so they can pass a literal but not a string that came from elsewhere.
// Those selectors go through a [Matcher].
type constant string

// Selection is a list of elements in the order of the page.
type Selection []*html.Node

// Parse builds the tree of a page, or returns ErrTooComplex without building it.
func Parse(ctx context.Context, body []byte) (*Document, error) {
	return parse(ctx, body, maxParsedNodes)
}

func parse(ctx context.Context, body []byte, maxNodes int) (*Document, error) {
	page, drawings, err := takeDrawings(ctx, body)
	if err != nil {
		return nil, err
	}
	root, err := buildTree(ctx, page, maxNodes)
	if err != nil {
		return nil, err
	}
	document := &Document{root: root, drawings: map[*html.Node][]byte{}}
	for _, node := range document.Find(placeholderTag) {
		index, err := strconv.Atoi(Attr(node, placeholderTag))
		if err != nil || index < 0 || index >= len(drawings) {
			continue // the page itself has an element with this name
		}
		drawing := drawings[index]
		node.Data, node.Namespace, node.Attr = drawing.name, drawing.name, node.Attr[1:]
		node.DataAtom = atom.Lookup([]byte(node.Data))
		document.drawings[node] = drawing.source
	}
	return document, nil
}

func buildTree(ctx context.Context, markup []byte, maxNodes int) (*html.Node, error) {
	if _, err := price(ctx, markup, maxNodes); err != nil {
		return nil, err
	}
	root, err := html.Parse(bytes.NewReader(markup))
	if err != nil {
		// The parser's own refusal: more than 512 open elements.
		return nil, fmt.Errorf("%w: %w", ErrTooComplex, err)
	}
	return root, ctx.Err()
}

// Find returns the elements that match.
func (d *Document) Find(selector constant) Selection {
	group, err := cascadia.ParseGroup(string(selector))
	if err != nil {
		panic(err) // a mistake in our code
	}
	return cascadia.QueryAll(d.root, group)
}

// Text returns all text inside the elements.
func (s Selection) Text() string {
	var text strings.Builder
	for _, root := range s {
		if root.Type == html.TextNode {
			text.WriteString(root.Data)
		}
		for node := range root.Descendants() {
			if node.Type == html.TextNode {
				text.WriteString(node.Data)
			}
		}
	}
	return text.String()
}

// First returns the first element, or nothing when there is none.
func (s Selection) First() Selection { return s[:min(len(s), 1)] }

// Attr returns an attribute of the first element, or "".
func (s Selection) Attr(name string) string {
	if len(s) == 0 {
		return ""
	}
	return Attr(s[0], name)
}

// Attr returns an attribute of an element, or "".
func Attr(node *html.Node, name string) string {
	for _, attribute := range node.Attr {
		if attribute.Key == name {
			return attribute.Val
		}
	}
	return ""
}

func (s Selection) remove() {
	for _, node := range s {
		if node.Parent != nil {
			node.Parent.RemoveChild(node)
		}
	}
}

// Drawing returns an <svg> of the page with everything in it, as markup.
func (d *Document) Drawing(ctx context.Context, node *html.Node) (string, error) {
	root, err := buildTree(ctx, d.drawings[node], maxParsedNodes)
	if err != nil {
		return "", err
	}
	var markup strings.Builder
	for _, drawing := range (&Document{root: root}).Find("svg").First() {
		err = html.Render(&markup, drawing)
	}
	return markup.String(), err
}

// BodyText returns the text of an HTML fragment without scripts and styles.
func BodyText(ctx context.Context, fragment string) (string, error) {
	document, err := Parse(ctx, []byte(fragment))
	if errors.Is(err, ErrTooComplex) {
		text, err := PlainText(ctx, fragment)
		if errors.Is(err, ErrTooComplex) {
			err = nil // the first part is enough
		}
		return text, err
	}
	if err != nil {
		return "", err
	}
	document.Find("script, style").remove()
	return Selection{document.root}.Text(), nil
}
