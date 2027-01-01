package platform

import (
	"context"
	"errors"
	"html"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/openpost/backend/internal/bounded"
	"github.com/openpost/backend/internal/netguard"
	"github.com/openpost/backend/internal/textutil"
)

var (
	errInvalidLinkURL    = errors.New("link URL is invalid")
	errLinkPreviewStatus = errors.New("link preview returned a non-success status")
)

var linkURLPattern = regexp.MustCompile(`https?://[^\s<>"'\]]+`)

// DetectFirstURL returns the first http(s) URL embedded in post text. Empty
// means the text carries no link card candidate.
func DetectFirstURL(text string) string {
	for _, candidate := range linkURLPattern.FindAllString(text, -1) {
		cleaned := trimURLTail(strings.TrimSpace(candidate))
		parsed, err := url.Parse(cleaned)
		if err != nil || (parsed.Scheme != "https" && parsed.Scheme != "http") || parsed.Host == "" {
			continue
		}
		return cleaned
	}
	return ""
}

// trimURLTail drops trailing sentence punctuation from a URL found in text.
// A closing parenthesis is dropped only while it has no opening one in the
// URL, so ".../Go_(programming_language)" keeps its parentheses while the
// ")" that closes "(see https://example.com/x)" is not part of the link.
func trimURLTail(candidate string) string {
	for candidate != "" {
		last := candidate[len(candidate)-1]
		switch {
		case strings.IndexByte(".,;:!?]}", last) >= 0:
			candidate = candidate[:len(candidate)-1]
		case last == ')' && strings.Count(candidate, ")") > strings.Count(candidate, "("):
			candidate = candidate[:len(candidate)-1]
		default:
			return candidate
		}
	}
	return candidate
}

// EffectiveLinkURL prefers an explicit native link setting and falls back to
// the first URL detected in post text so providers can build a native card.
func EffectiveLinkURL(settings map[string]interface{}, content string) string {
	if explicit := textutil.FirstNonEmpty(settingString(settings, "url"), settingString(settings, "link_url")); explicit != "" {
		if parsed, err := url.Parse(strings.TrimSpace(explicit)); err == nil && parsed.Host != "" && (parsed.Scheme == "https" || parsed.Scheme == "http") {
			return strings.TrimSpace(explicit)
		}
	}
	return DetectFirstURL(content)
}

// LinkPreview is the SSRF-safe Open Graph metadata used for native cards.
type LinkPreview struct {
	URL         string
	Title       string
	Description string
	ImageURL    string
	SiteName    string
}

// fetchLinkPreviewFunc is overridden in tests to avoid network access.
var fetchLinkPreviewFunc = FetchLinkPreview

// ValidateLinkURL reports whether rawURL is an http(s) URL the link preview
// fetcher is allowed to request. Any error means the URL is invalid or blocked.
func ValidateLinkURL(ctx context.Context, rawURL string) error {
	_, err := parseLinkURL(ctx, rawURL)
	return err
}

func parseLinkURL(ctx context.Context, rawURL string) (*url.URL, error) {
	parsed, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || parsed.Host == "" {
		return nil, errInvalidLinkURL
	}
	if err := netguard.ValidateURL(ctx, parsed, linkFetchPolicy()); err != nil {
		return nil, err
	}
	return parsed, nil
}

func linkFetchPolicy() netguard.URLPolicy {
	return netguard.URLPolicy{Label: "link URL", AllowedSchemes: []string{"https", "http"}}
}

// FetchLinkPreview fetches bounded Open Graph metadata through netguard so
// DNS rebinding, private ranges, and redirects cannot receive the request.
func FetchLinkPreview(ctx context.Context, rawURL string) (LinkPreview, error) {
	parsed, err := parseLinkURL(ctx, rawURL)
	if err != nil {
		return LinkPreview{}, err
	}
	policy := linkFetchPolicy()
	fetchCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	client := netguard.NewHTTPClient(8*time.Second, policy)
	req, err := http.NewRequestWithContext(fetchCtx, http.MethodGet, parsed.String(), nil)
	if err != nil {
		return LinkPreview{}, netguard.SanitizeError(err)
	}
	req.Header.Set("Accept", "text/html")
	req.Header.Set("User-Agent", "OpenPostLinkPreview/1.0")
	resp, err := client.Do(req)
	if err != nil {
		return LinkPreview{}, netguard.SanitizeError(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return LinkPreview{}, errLinkPreviewStatus
	}
	body, err := bounded.Prefix(resp.Body, 2<<20)
	if err != nil {
		return LinkPreview{}, err
	}
	pageURL := parsed
	if resp.Request != nil && resp.Request.URL != nil {
		pageURL = resp.Request.URL
	}
	meta := parseOpenGraphMetadata(string(body), pageURL)
	return LinkPreview{
		URL:         parsed.String(),
		Title:       meta.Title,
		Description: meta.Description,
		ImageURL:    meta.ImageURL,
		SiteName:    meta.SiteName,
	}, nil
}

type openGraphMetadata struct {
	Title       string
	Description string
	ImageURL    string
	SiteName    string
}

// parseOpenGraphMetadata reads link card fields from an HTML document. A
// relative image URL resolves against pageURL; only http(s) images are kept.
func parseOpenGraphMetadata(document string, pageURL *url.URL) openGraphMetadata {
	title := textutil.FirstNonEmpty(
		metaContentByProperty(document, "og:title"),
		htmlTagContent(document, "title"),
	)
	description := textutil.FirstNonEmpty(
		metaContentByProperty(document, "og:description"),
		metaContentByName(document, "description"),
	)
	image := textutil.FirstNonEmpty(
		metaContentByProperty(document, "og:image"),
		metaContentByProperty(document, "og:image:url"),
		metaContentByProperty(document, "og:image:secure_url"),
		metaContentByProperty(document, "twitter:image"),
	)
	// Attribute values and the title are HTML text: "Tom &amp; Jerry" and
	// "Don&#39;t" are what the page says as "Tom & Jerry" and "Don't".
	clean := func(value string) string { return strings.TrimSpace(html.UnescapeString(value)) }
	return openGraphMetadata{
		Title:       clean(title),
		Description: clean(description),
		ImageURL:    resolveImageURL(clean(image), pageURL),
		SiteName:    clean(metaContentByProperty(document, "og:site_name")),
	}
}

func resolveImageURL(raw string, pageURL *url.URL) string {
	if raw == "" {
		return ""
	}
	parsed, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	if pageURL != nil {
		parsed = pageURL.ResolveReference(parsed)
	}
	if (parsed.Scheme != "https" && parsed.Scheme != "http") || parsed.Host == "" {
		return ""
	}
	return parsed.String()
}

// metaContentValue matches a content attribute up to its own closing quote,
// so an apostrophe inside double quotes (or a double quote inside single
// quotes) is part of the value rather than its end. The leading whitespace is
// the attribute boundary, so data-content is not read as content, and an
// unquoted value (content=Final), which HTML allows, is read too.
const metaContentValue = `\scontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>` + "`" + `]+))`

var (
	ogTitlePattern       = regexp.MustCompile(`(?i)<meta[^>]+property=["']og:title["'][^>]*` + metaContentValue)
	ogTitleReverse       = regexp.MustCompile(`(?i)<meta[^>]*` + metaContentValue + `[^>]*property=["']og:title["']`)
	ogDescriptionPattern = regexp.MustCompile(`(?i)<meta[^>]+property=["']og:description["'][^>]*` + metaContentValue)
	ogDescriptionReverse = regexp.MustCompile(`(?i)<meta[^>]*` + metaContentValue + `[^>]*property=["']og:description["']`)
	ogMetaPatterns       = buildOGMetaPatterns("og:image", "og:image:url", "og:image:secure_url", "twitter:image", "og:site_name")
	metaDescription      = regexp.MustCompile(`(?i)<meta[^>]+name=["']description["'][^>]*` + metaContentValue)
	metaDescriptionRev   = regexp.MustCompile(`(?i)<meta[^>]*` + metaContentValue + `[^>]*name=["']description["']`)
	htmlTitlePattern     = regexp.MustCompile(`(?i)<title[^>]*>([^<]+)</title>`)
)

// metaContent returns the content value of the first pattern that matches;
// the value is in whichever of the three value groups matched.
func metaContent(document string, patterns ...*regexp.Regexp) string {
	for _, pattern := range patterns {
		if match := pattern.FindStringSubmatch(document); match != nil {
			return match[1] + match[2] + match[3]
		}
	}
	return ""
}

// buildOGMetaPatterns compiles both attribute orders for each key. The key
// may be carried by property= or name=, since twitter:image uses either.
func buildOGMetaPatterns(keys ...string) map[string][2]*regexp.Regexp {
	patterns := make(map[string][2]*regexp.Regexp, len(keys))
	for _, key := range keys {
		attr := `(?:property|name)=["']` + regexp.QuoteMeta(key) + `["']`
		patterns[key] = [2]*regexp.Regexp{
			regexp.MustCompile(`(?i)<meta[^>]+` + attr + `[^>]*` + metaContentValue),
			regexp.MustCompile(`(?i)<meta[^>]*` + metaContentValue + `[^>]*` + attr),
		}
	}
	return patterns
}

func metaContentByProperty(document, property string) string {
	if pair, ok := ogMetaPatterns[property]; ok {
		return metaContent(document, pair[0], pair[1])
	}
	switch property {
	case "og:title":
		return metaContent(document, ogTitlePattern, ogTitleReverse)
	case "og:description":
		return metaContent(document, ogDescriptionPattern, ogDescriptionReverse)
	}
	return ""
}

func metaContentByName(document, name string) string {
	if name == "description" {
		return metaContent(document, metaDescription, metaDescriptionRev)
	}
	return ""
}

func htmlTagContent(document, tag string) string {
	if tag == "title" {
		if match := htmlTitlePattern.FindStringSubmatch(document); len(match) == 2 {
			return match[1]
		}
	}
	return ""
}

// linkedInArticleFields resolves a native article card: explicit settings win,
// then the first URL detected in post text, with SSRF-guarded OG metadata
// filling a missing title or description. OG failures leave fields empty.
func linkedInArticleFields(ctx context.Context, req *PublishRequest, articleURL string) (string, string) {
	title := settingString(req.Settings, "article_title")
	description := settingString(req.Settings, "article_description")
	if articleURL == "" || (title != "" && description != "") {
		return title, description
	}
	preview, err := fetchLinkPreviewFunc(ctx, articleURL)
	if err != nil {
		return title, description
	}
	return textutil.FirstNonEmpty(title, preview.Title), textutil.FirstNonEmpty(description, preview.Description)
}

// facebookFeedLink resolves the native feed link: explicit settings win, then
// the first URL detected in post text so Meta can scrape the card.
func facebookFeedLink(req *PublishRequest) string {
	if req == nil {
		return ""
	}
	return EffectiveLinkURL(req.Settings, req.Content)
}

// isFacebookLinkScrapeFailure reports Meta error 1609005 on a response that
// explicitly rejects the link: the link cannot be scraped, so the post may be
// sent again text-only without the card. Only a 4xx answer other than 408 or
// 429 qualifies. After a 5xx or 408 the linked post may already be live, a 429
// asks the client to wait, and a transport or decoding failure proves nothing.
// An error embedded in an HTTP 200 body is reported as a 400 and still falls
// back. Provider codes travel only in HTTPError fields, never in error text, so
// the text of other errors is deliberately not searched.
func isFacebookLinkScrapeFailure(err error) bool {
	var httpErr *HTTPError
	if !errors.As(err, &httpErr) {
		return false
	}
	status := httpErr.StatusCode
	if status < http.StatusBadRequest || status >= http.StatusInternalServerError ||
		status == http.StatusRequestTimeout || status == http.StatusTooManyRequests {
		return false
	}
	return strings.Contains(httpErr.Code, "1609005") || strings.Contains(httpErr.Subcode, "1609005")
}
