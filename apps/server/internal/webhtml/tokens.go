package webhtml

import (
	"bytes"
	"context"
	"io"
	"net/url"
	"strings"
	"unicode/utf8"

	"golang.org/x/net/html"
)

const (
	maxTokens         = 250_000
	maxTextBytes      = 2 << 20
	maxCollectedLinks = 2_048
)

// LinkTag holds the attributes of one HTML <link> element.
type LinkTag struct {
	Rel   string
	Href  string
	Sizes string
	Type  string
	Media string
}

// LinkTags extracts <link> tags using only the HTML tokenizer, without building a DOM tree.
func LinkTags(ctx context.Context, body []byte) ([]LinkTag, error) {
	tokenizer := html.NewTokenizer(bytes.NewReader(body))
	var links []LinkTag
	for count := 0; count < maxTokens; count++ {
		if count%contextCheckInterval == 0 {
			if err := ctx.Err(); err != nil {
				return nil, err
			}
		}
		tokenType := tokenizer.Next()
		if tokenType == html.ErrorToken {
			if err := tokenizer.Err(); err != nil && err != io.EOF {
				return nil, err
			}
			return links, nil
		}
		if tokenType != html.StartTagToken && tokenType != html.SelfClosingTagToken {
			continue
		}
		token, _ := readTag(tokenizer, tokenType)
		if token.Data != "link" {
			continue
		}
		links = append(links, LinkTag{
			Rel:   tokenAttr(token, "rel"),
			Href:  tokenAttr(token, "href"),
			Sizes: tokenAttr(token, "sizes"),
			Type:  tokenAttr(token, "type"),
			Media: tokenAttr(token, "media"),
		})
		if len(links) >= maxCollectedLinks {
			return links, nil
		}
	}
	return links, ErrTooComplex
}

// PlainText strips HTML tags (and script/style contents) using only the tokenizer.
func PlainText(ctx context.Context, input string) (string, error) {
	return extractText(ctx, input, textModePlain, maxTokens)
}

// ParagraphText converts HTML into plain text with line breaks for <br> and blank lines between paragraphs.
func ParagraphText(ctx context.Context, input string) (string, error) {
	text, err := extractText(ctx, input, textModeParagraph, maxTokens)
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(text), nil
}

// InlineText converts HTML into single-line plain text with collapsed whitespace.
func InlineText(ctx context.Context, input string) (string, error) {
	text, err := extractText(ctx, input, textModeInline, maxTokens)
	if err != nil {
		return "", err
	}
	return strings.Join(strings.Fields(text), " "), nil
}

// PageMetadata holds the title and canonical link discovered from HTML tokens.
type PageMetadata struct {
	Title     string
	Canonical *url.URL
}

// InspectPageMetadata extracts <title> and <link rel="canonical"> without building a DOM tree.
func InspectPageMetadata(
	ctx context.Context,
	body []byte,
	pageURL *url.URL,
	maxURLChars int,
	maxTitleChars int,
) (PageMetadata, error) {
	tokenizer := html.NewTokenizer(bytes.NewReader(body))
	var title strings.Builder
	var canonical *url.URL
	inTitle := false
	titleLimit := maxTitleChars * 4
	for count := 0; count < maxTokens; count++ {
		if count%contextCheckInterval == 0 {
			if err := ctx.Err(); err != nil {
				return PageMetadata{}, err
			}
		}
		tokenType := tokenizer.Next()
		if tokenType == html.ErrorToken {
			break
		}
		inTitle, canonical = consumeMetaToken(tokenType, readToken(tokenizer, tokenType), inTitle, canonical, &title, pageURL, maxURLChars, titleLimit)
	}
	return PageMetadata{
		Title:     strings.Join(strings.Fields(strings.TrimSpace(title.String())), " "),
		Canonical: canonical,
	}, nil
}

func consumeMetaToken(
	tokenType html.TokenType,
	token html.Token,
	inTitle bool,
	canonical *url.URL,
	title *strings.Builder,
	pageURL *url.URL,
	maxURLChars int,
	titleLimit int,
) (bool, *url.URL) {
	switch tokenType {
	case html.StartTagToken, html.SelfClosingTagToken:
		tag := strings.ToLower(token.Data)
		if tag == "title" && tokenType == html.StartTagToken {
			return true, canonical
		}
		if tag == "link" && canonical == nil && tokenHasRel(token, "canonical") {
			return inTitle, resolveCanonicalHref(pageURL, tokenAttr(token, "href"), maxURLChars)
		}
	case html.EndTagToken:
		if strings.EqualFold(token.Data, "title") {
			return false, canonical
		}
	case html.TextToken:
		if inTitle && (titleLimit <= 0 || title.Len() < titleLimit) {
			title.WriteString(token.Data)
			title.WriteByte(' ')
		}
	}
	return inTitle, canonical
}

// FallbackText extracts readable body text using only the HTML tokenizer when readability finds no article.
// A page with too many tokens gives its first part together with ErrTooComplex.
func FallbackText(ctx context.Context, body []byte) (string, error) {
	return extractText(ctx, string(body), textModeFallback, maxTokens)
}

// readToken is tokenizer.Token without the attributes past maxTagAttributes.
func readToken(tokenizer *html.Tokenizer, kind html.TokenType) html.Token {
	switch kind {
	case html.StartTagToken, html.SelfClosingTagToken, html.EndTagToken:
		token, _ := readTag(tokenizer, kind)
		return token
	default:
		return tokenizer.Token()
	}
}

type textMode int

const (
	textModePlain textMode = iota
	textModeParagraph
	textModeInline
	textModeFallback
)

//nolint:gocyclo // One shared bounded token loop avoids duplicating HTML-to-text scanners.
func extractText(ctx context.Context, input string, mode textMode, limit int) (string, error) {
	tokenizer := html.NewTokenizer(strings.NewReader(input))
	var out strings.Builder
	skipped, depth := "", 0
	inParagraph := false
	for count := 0; count < limit; count++ {
		if count%contextCheckInterval == 0 {
			if err := ctx.Err(); err != nil {
				return "", err
			}
		}
		tokenType := tokenizer.Next()
		if tokenType == html.ErrorToken {
			return out.String(), nil
		}
		token := readToken(tokenizer, tokenType)
		tag := token.Data
		if skipped != "" {
			if tokenType == html.StartTagToken && tag == skipped {
				depth++
			} else if tokenType == html.EndTagToken && tag == skipped {
				if depth--; depth == 0 {
					skipped = ""
				}
			}
			continue
		}
		switch tokenType {
		case html.StartTagToken:
			if shouldSkipTextTag(mode, tag) {
				skipped, depth = tag, 1
				continue
			}
			applyStartTagBreak(&out, mode, tag, &inParagraph, maxTextBytes)
		case html.SelfClosingTagToken:
			// The slash does not close these two: their text still follows.
			if tag == "script" || tag == "style" {
				skipped, depth = tag, 1
			} else if !shouldSkipTextTag(mode, tag) {
				applySelfClosingBreak(&out, mode, tag, maxTextBytes)
			}
		case html.EndTagToken:
			applyEndTagBreak(&out, mode, tag, &inParagraph, maxTextBytes)
		case html.TextToken:
			writeBounded(&out, token.Data, maxTextBytes)
			if mode == textModeFallback {
				writeBounded(&out, " ", maxTextBytes)
			}
		}
	}
	return out.String(), ErrTooComplex
}

func shouldSkipTextTag(mode textMode, tag string) bool {
	if tag == "script" || tag == "style" {
		return true
	}
	if mode != textModeFallback {
		return false
	}
	switch tag {
	case "title", "noscript", "template", "svg", "canvas", "nav", "aside", "header", "footer", "form", "button":
		return true
	default:
		return false
	}
}

func applyStartTagBreak(out *strings.Builder, mode textMode, tag string, inParagraph *bool, limit int) {
	switch mode {
	case textModeParagraph:
		switch tag {
		case "br":
			writeBounded(out, "\n", limit)
		case "p":
			if *inParagraph {
				writeBounded(out, "\n\n", limit)
			}
			*inParagraph = true
		}
	case textModeInline:
		if tag == "br" || isInlineBreakTag(tag) {
			writeBounded(out, "\n", limit)
		}
	case textModeFallback:
		if isFallbackBlockTag(tag) {
			writeBounded(out, "\n", limit)
		}
	}
}

func applySelfClosingBreak(out *strings.Builder, mode textMode, tag string, limit int) {
	switch mode {
	case textModeParagraph, textModeInline:
		if tag == "br" {
			writeBounded(out, "\n", limit)
		}
	case textModeFallback:
		if isFallbackBlockTag(tag) {
			writeBounded(out, "\n", limit)
		}
	}
}

func applyEndTagBreak(out *strings.Builder, mode textMode, tag string, inParagraph *bool, limit int) {
	switch mode {
	case textModeParagraph:
		if tag == "p" {
			writeBounded(out, "\n\n", limit)
			*inParagraph = false
		}
	case textModeInline:
		if isInlineBreakTag(tag) {
			writeBounded(out, "\n", limit)
		}
	case textModeFallback:
		if isFallbackBlockTag(tag) {
			writeBounded(out, "\n", limit)
		}
	}
}

func isInlineBreakTag(tag string) bool {
	switch tag {
	case "p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "li", "tr":
		return true
	default:
		return false
	}
}

func isFallbackBlockTag(tag string) bool {
	switch tag {
	case "address", "article", "blockquote", "br", "div", "dl", "fieldset", "figure",
		"h1", "h2", "h3", "h4", "h5", "h6", "hr", "li", "main", "ol", "p", "pre",
		"section", "table", "tr", "ul":
		return true
	default:
		return false
	}
}

func writeBounded(out *strings.Builder, s string, limit int) {
	if limit <= 0 {
		out.WriteString(s)
		return
	}
	remaining := limit - out.Len()
	if remaining <= 0 {
		return
	}
	if len(s) > remaining {
		s = trimUTF8Prefix(s, remaining)
	}
	out.WriteString(s)
}

func trimUTF8Prefix(s string, maxBytes int) string {
	if len(s) <= maxBytes {
		return s
	}
	for maxBytes > 0 && !utf8.RuneStart(s[maxBytes]) {
		maxBytes--
	}
	return s[:maxBytes]
}

func resolveCanonicalHref(pageURL *url.URL, href string, maxURLChars int) *url.URL {
	if pageURL == nil || href == "" || (maxURLChars > 0 && utf8.RuneCountInString(href) > maxURLChars) {
		return nil
	}
	parsed, err := url.Parse(href)
	if err != nil {
		return nil
	}
	return pageURL.ResolveReference(parsed)
}

func tokenHasRel(token html.Token, expected string) bool {
	for _, rel := range strings.Fields(strings.ToLower(tokenAttr(token, "rel"))) {
		if rel == expected {
			return true
		}
	}
	return false
}

func tokenAttr(token html.Token, name string) string {
	for _, attr := range token.Attr {
		if strings.EqualFold(attr.Key, name) {
			return strings.TrimSpace(attr.Val)
		}
	}
	return ""
}
