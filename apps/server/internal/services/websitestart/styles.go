package websitestart

import (
	"cmp"
	"context"
	"regexp"
	"slices"
	"strings"
	"unicode"

	"github.com/openpost/backend/internal/webhtml"
	"golang.org/x/net/html"
)

const (
	maxStyleRules      = 40_000
	maxMatchedRules    = 4_000
	maxActionElements  = 300
	maxCountedMatches  = 6
	maxAccentColors    = 4
	sameColorDistance  = 0.075
	maxStyleNesting    = 6
	maxVariableResolve = 6
)

type declaration struct{ property, value string }

type styleRule struct {
	selectors    []string
	declarations []declaration
}

var (
	styleComment = regexp.MustCompile(`(?s)/\*.*?\*/`)
	darkSelector = regexp.MustCompile(`(?i)\.dark\b|\[data-(theme|mode|color-scheme)[^\]]*dark|:root\.dark|html\.dark`)
	statePseudo  = regexp.MustCompile(`(?i):(hover|active|focus|focus-visible|focus-within|visited|disabled|checked|before|after|placeholder|selection|target|invalid|where|is|has)`)
)

// parseStyles reads flat rules out of a stylesheet. It keeps @media, @layer and
// @supports contents, except dark mode, which would mix two palettes.
func parseStyles(source string) []styleRule {
	var rules []styleRule
	appendRules(styleComment.ReplaceAllString(source, " "), 0, &rules)
	return rules
}

func appendRules(source string, depth int, rules *[]styleRule) {
	for len(source) > 0 && len(*rules) < maxStyleRules {
		open := strings.IndexByte(source, '{')
		if open < 0 {
			return
		}
		prelude := source[:open]
		if end := strings.LastIndexByte(prelude, ';'); end >= 0 {
			prelude = prelude[end+1:]
		}
		prelude = strings.TrimSpace(prelude)
		end := matchingBrace(source, open)
		body := source[open+1 : end]
		source = source[min(len(source), end+1):]
		if strings.HasPrefix(prelude, "@") {
			lower := strings.ToLower(prelude)
			grouping := strings.HasPrefix(lower, "@media") || strings.HasPrefix(lower, "@layer") || strings.HasPrefix(lower, "@supports")
			dark := strings.Contains(strings.ReplaceAll(lower, " ", ""), "prefers-color-scheme:dark")
			if grouping && !dark && !strings.Contains(lower, "print") && depth < maxStyleNesting {
				appendRules(body, depth+1, rules)
			}
			continue
		}
		if prelude == "" || darkSelector.MatchString(prelude) {
			continue
		}
		if declarations := parseDeclarations(body); len(declarations) > 0 {
			*rules = append(*rules, styleRule{selectors: splitTop(prelude, ','), declarations: declarations})
		}
	}
}

func matchingBrace(source string, open int) int {
	depth := 0
	for index := open; index < len(source); index++ {
		switch source[index] {
		case '{':
			depth++
		case '}':
			if depth--; depth == 0 {
				return index
			}
		}
	}
	return len(source)
}

func parseDeclarations(body string) []declaration {
	// Nested rules restate their own selectors. Only the outer declarations are read.
	if nested := strings.IndexByte(body, '{'); nested >= 0 {
		body = body[:max(0, strings.LastIndexByte(body[:nested], ';'))]
	}
	var declarations []declaration
	for _, part := range splitTop(body, ';') {
		property, value, found := strings.Cut(part, ":")
		if !found {
			continue
		}
		property = strings.TrimSpace(property)
		if !strings.HasPrefix(property, "--") {
			property = strings.ToLower(property)
		}
		switch {
		case strings.HasPrefix(property, "--"), property == "color", property == "background", property == "background-color",
			property == "border-color", property == "font-family", property == "font":
			value = strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(value), "!important"))
			if value != "" && len(value) <= 400 {
				declarations = append(declarations, declaration{property, value})
			}
		}
	}
	return declarations
}

func splitTop(source string, separator byte) []string {
	var parts []string
	depth, start := 0, 0
	for index := 0; index < len(source); index++ {
		switch source[index] {
		case '(', '[':
			depth++
		case ')', ']':
			depth = max(0, depth-1)
		case separator:
			if depth == 0 {
				parts = append(parts, strings.TrimSpace(source[start:index]))
				start = index + 1
			}
		}
	}
	return append(parts, strings.TrimSpace(source[start:]))
}

type weighedColor struct {
	color  rgb
	weight float64
	name   string
}

type styleReader struct {
	document  *webhtml.Document
	root      webhtml.Selection
	title     webhtml.Selection
	buttons   webhtml.Selection
	links     webhtml.Selection
	matcher   *webhtml.Matcher
	variables map[string]string
	alerts    []rgb
	colors    []weighedColor
	paper     *rgb
	ink       *rgb
	heading   string
	body      string
}

// readStyles finds the colors people press and read on this page. Stylesheets
// carry whole palettes, so use on real buttons and links decides, not presence.
// The logo settles it: a color that is in the logo too is the brand's own.
func readStyles(ctx context.Context, document *webhtml.Document, stylesheets []string, logo []rgb) ([]WebsiteColor, []string) {
	reader := styleReader{
		document: document, root: document.Find("body").First(), title: document.Find("h1").First(),
		matcher: webhtml.NewMatcher(ctx), variables: map[string]string{},
	}
	reader.findActions()
	rules := make([]styleRule, 0, 256)
	for _, stylesheet := range stylesheets {
		rules = append(rules, parseStyles(stylesheet)...)
	}
	for _, rule := range rules {
		reader.collectVariables(rule)
	}
	reader.collectAlerts()
	if color, ok := parseColor(meta(document, "theme-color")); ok {
		reader.add(color, 10, "")
	}
	matched := 0
	for _, rule := range rules {
		if matched >= maxMatchedRules {
			break
		}
		if reader.readRule(rule) {
			matched++
		}
	}
	reader.readInlineStyles()
	reader.weighNamedVariables()
	reader.weighLogo(logo)
	return reader.palette(), reader.fonts()
}

func (reader *styleReader) findActions() {
	buttons := reader.document.Find(`button, input[type="submit"], [role="button"], a[class*="btn"], a[class*="button"], a[class*="Button"], a[class*="cta"]`)
	// Links to other sites, such as the badges of social networks, wear the colors of those sites.
	elsewhere := func(element *html.Node) bool {
		return element.Data == "a" && profileAddress(webhtml.Attr(element, "href"))
	}
	buttons = slices.DeleteFunc(buttons, elsewhere)
	reader.buttons = buttons[:min(len(buttons), maxActionElements)]
	used := make(map[*html.Node]bool, len(reader.buttons))
	for _, button := range reader.buttons {
		used[button] = true
	}
	links := slices.DeleteFunc(reader.document.Find("a"), func(link *html.Node) bool { return used[link] || elsewhere(link) })
	reader.links = links[:min(len(links), maxActionElements)]
}

func (reader *styleReader) collectVariables(rule styleRule) {
	for _, item := range rule.declarations {
		if !strings.HasPrefix(item.property, "--") {
			continue
		}
		if _, exists := reader.variables[item.property]; !exists {
			reader.variables[item.property] = item.value
		}
	}
}

// collectAlerts notes the colors a site keeps for errors and the like. They are
// not its brand, however often a hidden button uses them.
func (reader *styleReader) collectAlerts() {
	for name, value := range reader.variables {
		if !alertVariable.MatchString(name) {
			continue
		}
		value = reader.resolve(value)
		if hslTriplet.MatchString(value) {
			value = "hsl(" + value + ")"
		}
		if color, ok := parseColor(value); ok && !color.neutral() {
			reader.alerts = append(reader.alerts, color)
		}
	}
}

func (reader *styleReader) alert(color rgb) bool {
	return slices.ContainsFunc(reader.alerts, func(known rgb) bool { return known.distance(color) < alertColorDistance })
}

func (reader *styleReader) resolve(value string) string {
	for range maxVariableResolve {
		start := strings.Index(value, "var(")
		if start < 0 {
			return value
		}
		depth, end := 0, -1
		for index := start + 3; index < len(value); index++ {
			if value[index] == '(' {
				depth++
			} else if value[index] == ')' {
				if depth--; depth == 0 {
					end = index
					break
				}
			}
		}
		if end < 0 {
			return value
		}
		name, fallback, _ := strings.Cut(value[start+4:end], ",")
		resolved, exists := reader.variables[strings.TrimSpace(name)]
		if !exists {
			resolved = strings.TrimSpace(fallback)
		}
		value = value[:start] + resolved + value[end+1:]
		if len(value) > 1_000 {
			return ""
		}
	}
	return value
}

var variableReference = regexp.MustCompile(`^(?:hsl\(|rgb\(|oklch\()?\s*var\(\s*(--[\w-]+)`)

// declaredStyle is the part of a rule that says something about the brand.
type declaredStyle struct {
	background, foreground, border *weighedColor
	family                         string
}

func (reader *styleReader) declared(rule styleRule) declaredStyle {
	var style declaredStyle
	for _, item := range rule.declarations {
		if strings.HasPrefix(item.property, "--") {
			continue
		}
		resolved := reader.resolve(item.value)
		if item.property == "font-family" || item.property == "font" {
			style.family = resolved
			continue
		}
		color, ok := parseColor(resolved)
		if !ok {
			continue
		}
		found := &weighedColor{color: color}
		if reference := variableReference.FindStringSubmatch(item.value); reference != nil {
			found.name = reference[1]
		}
		switch item.property {
		case "color":
			style.foreground = found
		case "border-color":
			style.border = found
		default:
			style.background = found
		}
	}
	return style
}

// readRule reports whether the rule needed matching against the document.
func (reader *styleReader) readRule(rule styleRule) bool {
	style := reader.declared(rule)
	if style == (declaredStyle{}) {
		return false
	}
	checked := false
	for _, selector := range rule.selectors {
		if selector == "" || len(selector) > webhtml.MaxSelectorLength || statePseudo.MatchString(selector) {
			continue
		}
		checked = true
		reader.readSelector(selector, style)
	}
	return checked
}

func (reader *styleReader) readSelector(selector string, style declaredStyle) {
	switch selector {
	case "body", "html", ":root", ":host", "html, body":
		reader.setPage(style)
		reader.setFamily(&reader.body, style.family)
		return
	case "h1", "h2":
		reader.setFamily(&reader.heading, style.family)
	}
	matching := reader.matcher.Compile(selector)
	if style.family != "" && reader.heading == "" && matching.Matches(reader.title...) {
		reader.setFamily(&reader.heading, style.family)
	}
	if matching.Matches(reader.root...) {
		if reader.body == "" {
			reader.setFamily(&reader.body, style.family)
		}
		reader.setPage(style)
	}
	reader.weighActions(matching, style)
}

func (reader *styleReader) setPage(style declaredStyle) {
	if style.background != nil {
		reader.paper = &style.background.color
	}
	if style.foreground != nil {
		reader.ink = &style.foreground.color
	}
}

func (reader *styleReader) weighActions(matching *webhtml.Selector, style declaredStyle) {
	background, foreground, border := style.background, style.foreground, style.border
	if background == nil && foreground == nil && border == nil {
		return
	}
	onButtons, buttonsKnown := matching.Count(reader.buttons, maxCountedMatches)
	onLinks, linksKnown := matching.Count(reader.links, maxCountedMatches)
	if !buttonsKnown || !linksKnown {
		return // a rule nobody tested says nothing about the page
	}
	buttons, links := float64(onButtons), float64(onLinks)
	if background != nil {
		// A link with its own background is a button in everything but name.
		reader.add(background.color, 5*buttons+4*links+0.2, background.name)
	}
	if foreground != nil {
		reader.add(foreground.color, buttons+2*links+0.1, foreground.name)
	}
	if border != nil {
		reader.add(border.color, buttons+0.1, border.name)
	}
}

func (reader *styleReader) readInlineStyles() {
	for _, element := range slices.Concat(reader.buttons, reader.links) {
		for _, item := range parseDeclarations(webhtml.Attr(element, "style")) {
			color, ok := parseColor(reader.resolve(item.value))
			if !ok {
				continue
			}
			switch item.property {
			case "background", "background-color":
				reader.add(color, 5, "")
			case "color":
				reader.add(color, 1, "")
			}
		}
	}
}

var (
	brandVariable    = regexp.MustCompile(`(?i)(primary|brand|accent|theme|main)`)
	supportVariable  = regexp.MustCompile(`(?i)(secondary|highlight|tertiary)`)
	derivedVariable  = regexp.MustCompile(`(?i)(foreground|text|contrast|on-|hover|light|dark|muted|border|ring|rgb|-\d{2,3})`)
	hslTriplet       = regexp.MustCompile(`^\d+(\.\d+)?(deg)?[\s,]+\d+(\.\d+)?%[\s,]+\d+(\.\d+)?%$`)
	variablePrefixes = regexp.MustCompile(`(?i)^--(wp--preset--color--|color-|clr-|colour-|c-|bs-|tw-)?`)
	genericColorName = regexp.MustCompile(`(?i)(primary|secondary|tertiary|accent|brand|main|theme|link|button|btn|bg|background|foreground|text|color|colour|base|default|highlight|surface|action|focal|function|keyword|string|token|syntax|code|shadow|outline|chart|status|info|success|warning|error|danger|\d)`)
)

func (reader *styleReader) weighNamedVariables() {
	names := make([]string, 0, len(reader.variables))
	for name := range reader.variables {
		names = append(names, name)
	}
	slices.Sort(names)
	for _, name := range names {
		weight := 0.0
		switch {
		case derivedVariable.MatchString(name):
			continue
		case brandVariable.MatchString(name):
			weight = 6
		case supportVariable.MatchString(name):
			weight = 3
		default:
			continue
		}
		value := reader.resolve(reader.variables[name])
		if hslTriplet.MatchString(value) {
			value = "hsl(" + value + ")"
		}
		if color, ok := parseColor(value); ok {
			reader.add(color, weight, name)
		}
	}
}

const (
	// logoColorDistance also matches the lighter or darker shade a site uses on its buttons.
	logoColorDistance = 0.14
	logoColorBoost    = 3
	logoColorWeight   = 8
	// Only the exact alert color is left out, so a red brand keeps its own red.
	alertColorDistance = 0.02
)

// weighLogo raises the colors the logo is drawn in, and brings them when the page never uses them.
func (reader *styleReader) weighLogo(logo []rgb) {
	for index, ink := range logo {
		used := false
		for known := range reader.colors {
			if reader.colors[known].weight >= 1 && reader.colors[known].color.distance(ink) < logoColorDistance {
				reader.colors[known].weight = logoColorBoost * (reader.colors[known].weight + logoColorWeight)
				used = true
			}
		}
		if !used && index == 0 {
			reader.weigh(ink, logoColorWeight, "")
		}
	}
}

// alertVariable names colors that say something went wrong or right, not who the brand is.
var alertVariable = regexp.MustCompile(`(?i)(destructive|danger|error|invalid|warning|alert|success|info\b|negative|positive|critical)`)

func (reader *styleReader) add(color rgb, weight float64, variable string) {
	if color.neutral() || reader.alert(color) {
		return
	}
	reader.weigh(color, weight, variable)
}

func (reader *styleReader) weigh(color rgb, weight float64, variable string) {
	name := colorName(variable)
	for index := range reader.colors {
		if reader.colors[index].color.distance(color) < sameColorDistance {
			reader.colors[index].weight += weight
			if reader.colors[index].name == "" {
				reader.colors[index].name = name
			}
			return
		}
	}
	reader.colors = append(reader.colors, weighedColor{color: color, weight: weight, name: name})
}

// colorName keeps names people chose, such as "kiln red", and drops roles.
func colorName(variable string) string {
	name := variablePrefixes.ReplaceAllString(variable, "")
	name = strings.TrimSpace(strings.NewReplacer("-", " ", "_", " ").Replace(name))
	if len(name) < 3 || len(name) > 30 || genericColorName.MatchString(name) {
		return ""
	}
	runes := []rune(name)
	runes[0] = unicode.ToUpper(runes[0])
	return string(runes)
}

func (reader *styleReader) palette() []WebsiteColor {
	slices.SortStableFunc(reader.colors, func(a, b weighedColor) int { return cmp.Compare(b.weight, a.weight) })
	var palette []WebsiteColor
	for _, candidate := range reader.colors {
		if len(palette) == maxAccentColors || candidate.weight < 2 || candidate.weight < reader.colors[0].weight*0.15 {
			break
		}
		role := ColorAccent
		if len(palette) == 0 {
			role = ColorMain
		}
		palette = append(palette, WebsiteColor{Role: role, Name: candidate.name, Value: candidate.color.hex()})
	}
	// Plain white and black say nothing about a brand. Chosen paper and ink do.
	for _, plain := range []struct {
		color *rgb
		role  ColorRole
	}{{reader.paper, ColorBackground}, {reader.ink, ColorText}} {
		if plain.color == nil {
			continue
		}
		value := plain.color.hex()
		known := slices.ContainsFunc(palette, func(color WebsiteColor) bool { return color.Value == value })
		if !known && value != "#ffffff" && value != "#000000" {
			palette = append(palette, WebsiteColor{Role: plain.role, Value: value})
		}
	}
	return palette
}

var (
	generatedFont = regexp.MustCompile(`^__(.+)_[0-9a-f]{6}$`)
	systemFonts   = map[string]bool{
		"inherit": true, "initial": true, "unset": true, "serif": true, "sans-serif": true, "monospace": true, "cursive": true,
		"system-ui": true, "ui-sans-serif": true, "ui-serif": true, "ui-monospace": true, "ui-rounded": true, "-apple-system": true,
		"blinkmacsystemfont": true, "segoe ui": true, "helvetica neue": true, "helvetica": true, "arial": true,
		"times new roman": true, "times": true, "georgia": true, "courier new": true, "menlo": true, "consolas": true,
		"sans": true, "apple color emoji": true, "segoe ui emoji": true, "verdana": true, "tahoma": true,
	}
	fontShorthand = regexp.MustCompile(`(?i)^.*?\d(px|rem|em|%|vw|pt)\S*(\s*/\s*\S+)?\s+`)
)

func (reader *styleReader) setFamily(target *string, value string) {
	value = fontShorthand.ReplaceAllString(value, "")
	for _, family := range splitTop(value, ',') {
		family = strings.Trim(strings.TrimSpace(family), `"'`)
		if match := generatedFont.FindStringSubmatch(family); match != nil {
			family = strings.ReplaceAll(match[1], "_", " ")
		}
		lower := strings.ToLower(family)
		if systemFonts[lower] {
			return
		}
		if family == "" || len(family) > 60 || strings.ContainsAny(family, "(){}<>") ||
			strings.HasSuffix(lower, "fallback") || strings.Contains(lower, "icon") || strings.Contains(lower, "awesome") {
			continue
		}
		*target = family
		return
	}
}

func (reader *styleReader) fonts() []string {
	var fonts []string
	for _, family := range []string{reader.heading, reader.body} {
		if family != "" && !slices.ContainsFunc(fonts, func(known string) bool { return strings.EqualFold(known, family) }) {
			fonts = append(fonts, family)
		}
	}
	return fonts
}
