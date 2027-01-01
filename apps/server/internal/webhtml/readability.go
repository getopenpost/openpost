package webhtml

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"net/url"
	"strings"

	readability "codeberg.org/readeck/go-readability/v2"
	"golang.org/x/net/html"
	"golang.org/x/text/unicode/norm"
)

const (
	maxArticleElements = 100_000
	// maxArticleDepth keeps scoring cheap: it looks at ancestors again and again.
	maxArticleDepth = 128
)

// ErrNoArticle reports a page without a main text that stands out.
var ErrNoArticle = errors.New("no readable article found")

// Article is the main text and title of a page.
type Article struct {
	Title string
	Text  string
}

// ExtractArticle finds the main text of a page. It stops when ctx ends.
func ExtractArticle(ctx context.Context, body []byte, pageURL *url.URL) (article Article, err error) {
	// The library does this to a page it parses itself.
	body = norm.NFC.Bytes(bytes.ReplaceAll(body, []byte("\u00ad"), nil))
	document, err := Parse(ctx, body)
	if err != nil {
		return Article{}, err
	}
	// Readability parses what is inside <noscript> again, without limits.
	document.Find("noscript").remove()
	root := document.root
	if deeperThan(root, maxArticleDepth) {
		return Article{}, ErrTooComplex
	}
	defer func() {
		if stopped := recover(); stopped != nil {
			if stopped != errStopped {
				panic(stopped)
			}
			article, err = Article{}, ctx.Err()
		}
	}()
	parser := readability.NewParser()
	parser.MaxElemsToParse = maxArticleElements
	parser.Logger = slog.New(stopper{ctx})
	found, err := parser.ParseAndMutate(root, pageURL)
	if ctx.Err() != nil {
		return Article{}, ctx.Err()
	}
	if err != nil || found.Node == nil {
		return Article{}, ErrNoArticle
	}
	var text strings.Builder
	if err := found.RenderText(&text); err != nil {
		return Article{}, ErrNoArticle
	}
	return Article{Title: found.Title(), Text: text.String()}, nil
}

func deeperThan(node *html.Node, limit int) bool {
	if limit == 0 {
		return true
	}
	for child := node.FirstChild; child != nil; child = child.NextSibling {
		if deeperThan(child, limit-1) {
			return true
		}
	}
	return false
}

var errStopped = errors.New("reading stopped")

// stopper ends readability when nobody waits for it. The library takes no
// context, but it asks its logger about every element it weighs.
type stopper struct{ ctx context.Context }

func (s stopper) check() {
	if s.ctx.Err() != nil {
		panic(errStopped)
	}
}

func (s stopper) Enabled(context.Context, slog.Level) bool {
	s.check()
	return false
}

func (s stopper) WithAttrs([]slog.Attr) slog.Handler {
	s.check()
	return s
}

func (stopper) Handle(context.Context, slog.Record) error { return nil }
func (s stopper) WithGroup(string) slog.Handler           { return s }
