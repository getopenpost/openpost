package websitestart

import (
	"bytes"
	"cmp"
	"context"
	"encoding/base64"
	"encoding/xml"
	"errors"
	"fmt"
	"image"
	"io"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/disintegration/imaging"
	"github.com/openpost/backend/internal/imageprepare"
	"github.com/openpost/backend/internal/services/sourcecontext"
	"github.com/openpost/backend/internal/webhtml"
	"golang.org/x/net/html"
)

const (
	maxLogoBytes      = 2 << 20
	maxSVGBytes       = 200 << 10
	maxSVGElements    = 2_000
	maxLogoPixels     = 4096 * 4096
	minLogoSide       = 32
	logoSide          = 512
	maxLogoCandidates = 5
)

type logoCandidate struct {
	source string
	markup string
	// squareOnly keeps share pictures out: they are only a logo when shaped like one.
	squareOnly bool
}

var iconSize = regexp.MustCompile(`^(\d{1,4})x\d{1,4}`)

// logoCandidates lists what may be the logo, most reliable first.
func logoCandidates(ctx context.Context, document *webhtml.Document, pageURL *url.URL) []logoCandidate {
	type icon struct {
		href string
		size int
	}
	var touch, icons []icon
	for _, link := range document.Find("link[rel][href]") {
		href, mediaType := webhtml.Attr(link, "href"), webhtml.Attr(link, "type")
		size := 0
		if match := iconSize.FindStringSubmatch(webhtml.Attr(link, "sizes")); match != nil {
			size, _ = strconv.Atoi(match[1])
		}
		words := strings.Fields(strings.ToLower(webhtml.Attr(link, "rel")))
		switch {
		case slices.Contains(words, "apple-touch-icon"), slices.Contains(words, "apple-touch-icon-precomposed"):
			touch = append(touch, icon{href, max(size, 1)})
		case slices.Contains(words, "icon"):
			if strings.Contains(mediaType, "svg") || strings.HasSuffix(strings.ToLower(href), ".svg") {
				size = logoSide
			}
			icons = append(icons, icon{href, size})
		}
	}
	bySize := func(a, b icon) int { return cmp.Compare(b.size, a.size) }
	slices.SortStableFunc(touch, bySize)
	slices.SortStableFunc(icons, bySize)

	var candidates []logoCandidate
	add := func(href string, squareOnly bool) {
		if source := resolveReference(pageURL, href); source != "" {
			candidates = append(candidates, logoCandidate{source: source, squareOnly: squareOnly})
		}
	}
	if len(touch) > 0 {
		add(touch[0].href, false)
	}
	if len(icons) > 0 && icons[0].size >= 96 {
		add(icons[0].href, false)
		icons = icons[1:]
	}
	matcher := webhtml.NewMatcher(ctx)
	if picture := headerLogo(matcher, document.Find("img"), `img[src*="logo" i]`, `img[alt*="logo" i]`, `img[class*="logo" i]`, `[class*="logo" i] img`); picture != nil {
		add(webhtml.Attr(picture, "src"), false)
	}
	home := `a[href="` + pageURL.Scheme + `://` + pageURL.Host + `"] svg`
	if drawing := headerLogo(matcher, document.Find("svg"), `a[href="/"] svg`, home, `[class*="logo" i] svg`, `svg[class*="logo" i]`); drawing != nil {
		if markup, err := document.Drawing(ctx, drawing); err == nil {
			candidates = append(candidates, logoCandidate{markup: markup})
		}
	}
	if len(icons) > 0 {
		add(icons[0].href, false)
	}
	add(meta(document, "og:image"), true)
	add("/favicon.ico", false)
	return candidates[:min(len(candidates), maxLogoCandidates)]
}

// headerLogo returns the first of the elements that stands inside a page header
// and that one of the selectors matches.
func headerLogo(matcher *webhtml.Matcher, elements webhtml.Selection, selectors ...string) *html.Node {
	compile := func(selectors ...string) []*webhtml.Selector {
		compiled := make([]*webhtml.Selector, len(selectors))
		for index, selector := range selectors {
			compiled[index] = matcher.Compile(selector)
		}
		return compiled
	}
	headers, logos := compile("header *", "nav *", `[class*="header"] *`, `[class*="navbar"] *`), compile(selectors...)
	for _, node := range elements {
		matches := func(selector *webhtml.Selector) bool { return selector.Matches(node) }
		if slices.ContainsFunc(logos, matches) && slices.ContainsFunc(headers, matches) {
			return node
		}
	}
	return nil
}

func resolveReference(pageURL *url.URL, href string) string {
	href = strings.TrimSpace(href)
	if href == "" {
		return ""
	}
	if strings.HasPrefix(href, "data:image/") {
		return href
	}
	parsed, err := url.Parse(href)
	if err != nil {
		return ""
	}
	resolved := pageURL.ResolveReference(parsed)
	if resolved.Scheme != "http" && resolved.Scheme != "https" {
		return ""
	}
	return resolved.String()
}

// readLogo returns the logo and the colors it is drawn in.
func (service *Service) readLogo(ctx context.Context, caller imageprepare.Caller, document *webhtml.Document, pageURL *url.URL) (*WebsiteLogo, []rgb) {
	for _, candidate := range logoCandidates(ctx, document, pageURL) {
		if ctx.Err() != nil {
			return nil, nil
		}
		contentType, content := "image/svg+xml", []byte(candidate.markup)
		if candidate.markup == "" {
			var err error
			if contentType, content, err = service.loadLogo(ctx, candidate.source); err != nil {
				continue
			}
		}
		logo, colors, err := admitLogo(ctx, caller, contentType, content, candidate.squareOnly)
		if err == nil {
			return logo, colors
		}
		if imageprepare.IsTemporary(err) {
			return nil, nil
		}
	}
	return nil, nil
}

func (service *Service) loadLogo(ctx context.Context, source string) (string, []byte, error) {
	if strings.HasPrefix(source, "data:") {
		header, encoded, found := strings.Cut(strings.TrimPrefix(source, "data:"), ",")
		if !found || len(encoded) > maxLogoBytes {
			return "", nil, errors.New("unusable inline image")
		}
		contentType, _, _ := strings.Cut(header, ";")
		if strings.HasSuffix(header, ";base64") {
			content, err := base64.StdEncoding.DecodeString(encoded)
			return contentType, content, err
		}
		content, err := url.PathUnescape(encoded)
		return contentType, []byte(content), err
	}
	resource, err := service.fetcher.Fetch(ctx, source, sourcecontext.FetchOptions{
		Accept: "image/svg+xml, image/png, image/webp, image/*;q=0.8", MediaTypes: []string{"image/"}, MaxBytes: maxLogoBytes,
	})
	return resource.ContentType, resource.Body, err
}

var errLogoRefused = errors.New("image is not a usable logo")

// admitLogo decodes in the bounded worker before trusting pixels. Nothing the
// site sent is passed on as is.
func admitLogo(ctx context.Context, caller imageprepare.Caller, contentType string, content []byte, squareOnly bool) (*WebsiteLogo, []rgb, error) {
	if strings.HasPrefix(contentType, "image/svg") {
		clean, err := cleanSVG(content)
		if err != nil {
			return nil, nil, err
		}
		return &WebsiteLogo{DataURL: "data:image/svg+xml;base64," + base64.StdEncoding.EncodeToString(clean), Filename: "logo.svg"}, svgColors(clean), nil
	}
	opts := imageprepare.PNGOptions{
		AllowICO:  true,
		MinWidth:  minLogoSide,
		MinHeight: minLogoSide,
		MaxPixels: maxLogoPixels,
		FitWidth:  logoSide,
		FitHeight: logoSide,
	}
	if squareOnly {
		opts.MaxAspectNum = 3
		opts.MaxAspectDen = 2
	}
	decoded, pngBytes, err := imageprepare.DecodeBounded(ctx, caller, content, opts)
	if err != nil {
		if imageprepare.IsTemporary(err) {
			return nil, nil, err
		}
		return nil, nil, errLogoRefused
	}
	return &WebsiteLogo{DataURL: "data:image/png;base64," + base64.StdEncoding.EncodeToString(pngBytes), Filename: "logo.png"}, pictureColors(decoded), nil
}

const (
	logoSampleSide = 48
	// A flat mark is mostly one or two inks. A photo spreads over many.
	minLogoColorShare = 0.2
)

// pictureColors returns the inks that cover much of a drawn logo, widest first.
func pictureColors(picture image.Image) []rgb {
	small := imaging.Fit(picture, logoSampleSide, logoSampleSide, imaging.NearestNeighbor)
	type ink struct {
		color rgb
		count int
	}
	var inks []ink
	total := 0
	for offset := 0; offset+3 < len(small.Pix); offset += 4 {
		if small.Pix[offset+3] < 128 {
			continue
		}
		total++
		color := rgb{float64(small.Pix[offset]) / 255, float64(small.Pix[offset+1]) / 255, float64(small.Pix[offset+2]) / 255}
		if color.neutral() {
			continue
		}
		known := slices.IndexFunc(inks, func(known ink) bool { return known.color.distance(color) < sameColorDistance })
		if known < 0 {
			inks = append(inks, ink{color: color})
			known = len(inks) - 1
		}
		inks[known].count++
	}
	slices.SortStableFunc(inks, func(a, b ink) int { return cmp.Compare(b.count, a.count) })
	var colors []rgb
	for _, item := range inks {
		if float64(item.count) >= minLogoColorShare*float64(total) {
			colors = append(colors, item.color)
		}
	}
	return colors
}

// svgColors returns the inks named in a drawing, in the order they appear.
func svgColors(drawing []byte) []rgb {
	var colors []rgb
	for _, found := range hexColor.FindAllString(string(drawing), maxAccentColors*4) {
		color, ok := parseColor(found)
		if !ok || color.neutral() || slices.ContainsFunc(colors, func(known rgb) bool { return known.distance(color) < sameColorDistance }) {
			continue
		}
		colors = append(colors, color)
	}
	return colors
}

var (
	svgElements = map[string]bool{
		"svg": true, "g": true, "path": true, "circle": true, "ellipse": true, "rect": true, "line": true, "polyline": true,
		"polygon": true, "defs": true, "linearGradient": true, "radialGradient": true, "stop": true, "clipPath": true,
		"mask": true, "symbol": true, "use": true, "style": true, "title": true, "desc": true,
	}
	svgAttributes = map[string]bool{
		"viewBox": true, "width": true, "height": true, "x": true, "y": true, "x1": true, "x2": true, "y1": true, "y2": true,
		"cx": true, "cy": true, "r": true, "rx": true, "ry": true, "fx": true, "fy": true, "d": true, "points": true,
		"fill": true, "fill-rule": true, "fill-opacity": true, "clip-rule": true, "clip-path": true, "mask": true,
		"stroke": true, "stroke-width": true, "stroke-linecap": true, "stroke-linejoin": true, "stroke-miterlimit": true,
		"stroke-dasharray": true, "stroke-dashoffset": true, "stroke-opacity": true, "opacity": true, "transform": true,
		"offset": true, "stop-color": true, "stop-opacity": true, "gradientUnits": true, "gradientTransform": true,
		"clipPathUnits": true, "maskUnits": true, "maskContentUnits": true, "preserveAspectRatio": true, "spreadMethod": true,
		"id": true, "class": true, "style": true, "color": true, "href": true,
	}
	svgReference = regexp.MustCompile(`(?i)url\(\s*["']?\s*([^)"'\s]*)`)
	svgUnsafe    = regexp.MustCompile(`(?i)@import|@font-face|expression\s*\(|javascript:|data:|\\`)
)

// cleanSVG rebuilds a drawing from an allow-list. A file with scripts, embedded
// pages, pictures or outside references is refused rather than repaired.
//
//nolint:gocyclo // The allow-list decisions stay in one loop so the boundary can be audited.
func cleanSVG(content []byte) ([]byte, error) {
	if len(content) == 0 || len(content) > maxSVGBytes {
		return nil, errLogoRefused
	}
	decoder := xml.NewDecoder(bytes.NewReader(content))
	var output strings.Builder
	depth, elements, inStyle := 0, 0, false
	for {
		token, err := decoder.Token()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, errLogoRefused
		}
		switch typed := token.(type) {
		case xml.Directive:
			if !strings.EqualFold(strings.TrimSpace(string(typed)), "doctype svg") && bytes.ContainsAny(typed, "[") {
				return nil, errLogoRefused
			}
		case xml.StartElement:
			name := typed.Name.Local
			if elements++; elements > maxSVGElements || !svgElements[name] || (depth == 0) != (name == "svg" && elements == 1) {
				return nil, errLogoRefused
			}
			attributes, err := cleanSVGAttributes(typed.Attr, depth == 0)
			if err != nil {
				return nil, err
			}
			depth++
			inStyle = name == "style"
			output.WriteString("<" + name + attributes + ">")
		case xml.EndElement:
			depth--
			inStyle = false
			output.WriteString("</" + typed.Name.Local + ">")
		case xml.CharData:
			if inStyle {
				if !safeSVGValue(string(typed)) {
					return nil, errLogoRefused
				}
				if err := xml.EscapeText(&output, typed); err != nil {
					return nil, err
				}
			}
		}
	}
	if elements < 2 || depth != 0 {
		return nil, errLogoRefused
	}
	return []byte(output.String()), nil
}

// svgRootReplaced are root attributes that svgRootAttributes writes itself or that only page styles use.
var svgRootReplaced = map[string]bool{"width": true, "height": true, "class": true, "style": true}

func cleanSVGAttributes(attributes []xml.Attr, root bool) (string, error) {
	var output strings.Builder
	values := map[string]string{}
	for _, attribute := range attributes {
		name := attribute.Name.Local
		if strings.HasPrefix(strings.ToLower(name), "on") {
			return "", errLogoRefused
		}
		if name == "xmlns" || attribute.Name.Space == "xmlns" || !svgAttributes[name] {
			continue
		}
		if name == "href" && !strings.HasPrefix(strings.TrimSpace(attribute.Value), "#") || !safeSVGValue(attribute.Value) {
			return "", errLogoRefused
		}
		values[name] = attribute.Value
		if root && svgRootReplaced[name] {
			continue
		}
		output.WriteString(" " + name + `="`)
		if err := xml.EscapeText(&output, []byte(attribute.Value)); err != nil {
			return "", err
		}
		output.WriteByte('"')
	}
	if !root {
		return output.String(), nil
	}
	size, err := svgRootAttributes(values)
	return output.String() + size, err
}

// svgRootAttributes gives the drawing explicit bounds, so rasterizing it stays small.
func svgRootAttributes(values map[string]string) (string, error) {
	width, height, ok := svgSize(values)
	if !ok {
		return "", errLogoRefused
	}
	viewBox := ""
	if values["viewBox"] == "" {
		viewBox = fmt.Sprintf(` viewBox="0 0 %g %g"`, width, height)
	}
	scale := logoSide / max(width, height)
	return fmt.Sprintf(`%s width="%d" height="%d" xmlns="http://www.w3.org/2000/svg"`, viewBox, max(1, int(width*scale)), max(1, int(height*scale))), nil
}

func svgSize(values map[string]string) (float64, float64, bool) {
	parse := func(value string) float64 {
		parsed, err := strconv.ParseFloat(strings.TrimSuffix(strings.TrimSpace(value), "px"), 64)
		if err != nil {
			return 0
		}
		return parsed
	}
	width, height := parse(values["width"]), parse(values["height"])
	if box := strings.FieldsFunc(values["viewBox"], func(character rune) bool { return character == ' ' || character == ',' }); len(box) == 4 {
		width, height = parse(box[2]), parse(box[3])
	}
	usable := width > 0 && height > 0 && width < 100_000 && height < 100_000 && width/height < 20 && height/width < 20
	return width, height, usable
}

func safeSVGValue(value string) bool {
	if svgUnsafe.MatchString(value) {
		return false
	}
	for _, reference := range svgReference.FindAllStringSubmatch(value, -1) {
		if !strings.HasPrefix(reference[1], "#") {
			return false
		}
	}
	return true
}
