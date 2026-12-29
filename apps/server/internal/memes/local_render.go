package memes

import (
	"bytes"
	"context"
	"fmt"
	"image"
	"image/color"
	"image/color/palette"
	stddraw "image/draw"
	"image/gif"
	"image/jpeg"
	"image/png"
	"io/fs"
	"math"
	"math/rand"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/HugoSmits86/nativewebp"
	"github.com/disintegration/imaging"
	"golang.org/x/image/colornames"
	xfont "golang.org/x/image/font"
	"golang.org/x/image/font/opentype"
	"golang.org/x/image/font/sfnt"
	"golang.org/x/image/math/fixed"
	"golang.org/x/text/cases"
	"golang.org/x/text/language"
)

const (
	builtinRenderHeight       = 600
	builtinRenderMaxHeight    = 2160
	builtinMaxGIFFrames       = 20
	builtinPILLineHeightScale = 1.15
	builtinPILDefaultSpacing  = 4
)

var standaloneIRegexp = regexp.MustCompile(`\bi\b`)

func clampBuiltinRenderHeight(height int) int {
	if height <= 0 {
		return builtinRenderHeight
	}
	if height > builtinRenderMaxHeight {
		return builtinRenderMaxHeight
	}
	return height
}

func (p *BuiltinProvider) Render(ctx context.Context, request RenderRequest) (RenderedImage, error) {
	if !p.Available() {
		return RenderedImage{}, ErrDisabled
	}
	template, ok := p.byID[strings.TrimSpace(request.TemplateID)]
	if !ok {
		return RenderedImage{}, ErrNotFound
	}
	if len(request.Text) != len(template.Text) || len(request.OverlayImages) > len(template.Overlay) {
		return RenderedImage{}, ErrInvalidRequest
	}
	for _, line := range request.Text {
		if ValidateCaption(line) != nil {
			return RenderedImage{}, ErrInvalidRequest
		}
	}
	if err := ctx.Err(); err != nil {
		return RenderedImage{}, err
	}

	overlays, err := decodeBuiltinOverlays(request.OverlayImages)
	if err != nil {
		return RenderedImage{}, err
	}
	height := clampBuiltinRenderHeight(request.Height)
	extension := normalizeBuiltinExtension(request.Extension)
	asset := selectBuiltinAsset(template, request.Styles, extension == "gif")
	assetPath := "catalog/templates/" + template.ID + "/" + asset

	var rendered []byte
	var mimeType string
	var renderedExtension string
	if extension == "gif" && strings.HasSuffix(strings.ToLower(asset), ".gif") {
		data, readErr := fs.ReadFile(p.files, assetPath)
		if readErr != nil {
			return RenderedImage{}, &ProviderError{Kind: ErrorKindInvalidResponse, Operation: "render", Cause: readErr}
		}
		rendered, err = p.renderBuiltinGIF(ctx, template, data, request.Text, overlays, height)
		mimeType, renderedExtension = "image/gif", "gif"
	} else {
		canvas, baseErr := p.staticBaseCanvas(assetPath, height)
		if baseErr != nil {
			return RenderedImage{}, &ProviderError{Kind: ErrorKindInvalidResponse, Operation: "render", Cause: baseErr}
		}
		frame, renderErr := p.renderBuiltinCanvas(ctx, template, canvas, request.Text, overlays, 1)
		if renderErr != nil {
			return RenderedImage{}, renderErr
		}
		rendered, mimeType, renderedExtension, err = encodeBuiltinStatic(frame, extension)
	}
	if err != nil {
		return RenderedImage{}, &ProviderError{Kind: ErrorKindInvalidResponse, Operation: "render", Cause: err}
	}
	return RenderedImage{
		Data: rendered, MIMEType: mimeType, Extension: renderedExtension, TemplateID: template.ID,
	}, nil
}

type cachedStaticCanvas struct {
	rgba  *image.RGBA
	nrgba *image.NRGBA
}

func (c cachedStaticCanvas) clone() stddraw.Image {
	if c.rgba != nil {
		pix := make([]uint8, len(c.rgba.Pix))
		copy(pix, c.rgba.Pix)
		return &image.RGBA{Pix: pix, Stride: c.rgba.Stride, Rect: c.rgba.Rect}
	}
	pix := make([]uint8, len(c.nrgba.Pix))
	copy(pix, c.nrgba.Pix)
	return &image.NRGBA{Pix: pix, Stride: c.nrgba.Stride, Rect: c.nrgba.Rect}
}

func nrgbaToRenderCanvas(frame *image.NRGBA) stddraw.Image {
	// An opaque NRGBA has identical byte layout to opaque RGBA (all A == 255),
	// keeping image/draw compositing and image encoders on their RGBA fast paths.
	if frame.Opaque() {
		return &image.RGBA{Pix: frame.Pix, Stride: frame.Stride, Rect: frame.Rect}
	}
	return frame
}

func (p *BuiltinProvider) loadDecodedAsset(assetPath string) (image.Image, error) {
	if cached, ok := p.decodedAssets.Load(assetPath); ok {
		return cached.(image.Image), nil
	}
	data, err := fs.ReadFile(p.files, assetPath)
	if err != nil {
		return nil, err
	}
	decoded, err := imaging.Decode(bytes.NewReader(data), imaging.AutoOrientation(true))
	if err != nil {
		return nil, err
	}
	actual, _ := p.decodedAssets.LoadOrStore(assetPath, decoded)
	return actual.(image.Image), nil
}

func (p *BuiltinProvider) staticBaseCanvas(assetPath string, height int) (stddraw.Image, error) {
	if height <= 0 {
		height = builtinRenderHeight
	}
	if height == builtinRenderHeight {
		if cached, ok := p.resizedAssets.Load(assetPath); ok {
			return cached.(cachedStaticCanvas).clone(), nil
		}
	}
	background, err := p.loadDecodedAsset(assetPath)
	if err != nil {
		return nil, err
	}
	frame := imaging.Resize(background, 0, height, imaging.Lanczos)
	if height == builtinRenderHeight {
		var entry cachedStaticCanvas
		if frame.Opaque() {
			entry.rgba = &image.RGBA{Pix: frame.Pix, Stride: frame.Stride, Rect: frame.Rect}
		} else {
			entry.nrgba = frame
		}
		actual, _ := p.resizedAssets.LoadOrStore(assetPath, entry)
		return actual.(cachedStaticCanvas).clone(), nil
	}
	return nrgbaToRenderCanvas(frame), nil
}

func decodeBuiltinOverlays(values []OverlayImage) ([]image.Image, error) {
	result := make([]image.Image, 0, len(values))
	for _, value := range values {
		if len(value.Data) == 0 {
			return nil, ErrInvalidRequest
		}
		decoded, err := imaging.Decode(bytes.NewReader(value.Data), imaging.AutoOrientation(true))
		if err != nil {
			return nil, ErrInvalidRequest
		}
		result = append(result, decoded)
	}
	return result, nil
}

func normalizeBuiltinExtension(value string) string {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "jpg", "jpeg":
		return "jpg"
	case "gif":
		return "gif"
	case "webp":
		return "webp"
	default:
		return "png"
	}
}

func selectBuiltinAsset(template builtinTemplateManifest, requestedStyles []string, animated bool) string {
	if animated && template.AnimatedAsset != "" {
		return template.AnimatedAsset
	}
	for _, requested := range requestedStyles {
		requested = strings.TrimSpace(requested)
		if requested == "" || requested == "default" {
			continue
		}
		for _, asset := range template.Assets {
			extensionIndex := strings.LastIndexByte(asset, '.')
			if extensionIndex > 0 && asset[:extensionIndex] == requested {
				return asset
			}
		}
	}
	return template.DefaultAsset
}

func (p *BuiltinProvider) renderBuiltinFrame(
	ctx context.Context,
	template builtinTemplateManifest,
	background image.Image,
	lines []string,
	overlays []image.Image,
	percent float64,
	height int,
) (stddraw.Image, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if height <= 0 {
		height = builtinRenderHeight
	}
	frame := imaging.Resize(background, 0, height, imaging.Lanczos)
	return p.renderBuiltinCanvas(ctx, template, nrgbaToRenderCanvas(frame), lines, overlays, percent)
}

func (p *BuiltinProvider) renderBuiltinCanvas(
	ctx context.Context,
	template builtinTemplateManifest,
	canvas stddraw.Image,
	lines []string,
	overlays []image.Image,
	percent float64,
) (stddraw.Image, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	for index, foreground := range overlays {
		if index >= len(template.Overlay) {
			break
		}
		field := template.Overlay[index]
		if !builtinFieldVisible(field.Start, field.Stop, percent) {
			continue
		}
		compositeBuiltinOverlay(canvas, foreground, field)
	}
	for index, field := range template.Text {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		line := ""
		if index < len(lines) && builtinFieldVisible(field.Start, field.Stop, percent) {
			line = styleBuiltinText(lines[index], field.Style)
		}
		if line == "" {
			continue
		}
		if err := p.drawBuiltinCaption(canvas, field, line); err != nil {
			return nil, err
		}
	}
	return canvas, nil
}

func builtinFieldVisible(start, stop, percent float64) bool {
	if percent >= 1 {
		return true
	}
	return start <= percent && (stop == 0 || percent < stop)
}

func compositeBuiltinOverlay(canvas stddraw.Image, foreground image.Image, field builtinOverlayField) {
	bounds := canvas.Bounds()
	dimension := int(math.Min(float64(bounds.Dx())*field.Scale, float64(bounds.Dy())*field.Scale))
	if dimension < 1 {
		return
	}
	foregroundW := foreground.Bounds().Dx()
	foregroundH := foreground.Bounds().Dy()
	if foregroundW < 1 || foregroundH < 1 {
		return
	}
	scale := math.Min(float64(dimension)/float64(foregroundW), float64(dimension)/float64(foregroundH))
	if scale > 1 {
		scale = 1
	}
	var chip *image.NRGBA
	if scale < 1 {
		newW := int(math.Round(float64(foregroundW) * scale))
		newH := int(math.Round(float64(foregroundH) * scale))
		if newW < 1 {
			newW = 1
		}
		if newH < 1 {
			newH = 1
		}
		chip = imaging.Resize(foreground, newW, newH, imaging.Lanczos)
	} else {
		chip = imaging.Clone(foreground)
	}
	if field.Angle != 0 {
		chip = imaging.Rotate(chip, field.Angle, color.NRGBA{})
	}
	x := int(float64(bounds.Dx())*field.CenterX) - chip.Bounds().Dx()/2
	y := int(float64(bounds.Dy())*field.CenterY) - chip.Bounds().Dy()/2
	stddraw.Draw(canvas, image.Rect(x, y, x+chip.Bounds().Dx(), y+chip.Bounds().Dy()), chip, chip.Bounds().Min, stddraw.Over)
}

func (p *BuiltinProvider) drawBuiltinCaption(canvas stddraw.Image, field builtinTextField, value string) error {
	width := int(float64(canvas.Bounds().Dx()) * field.ScaleX)
	height := int(float64(canvas.Bounds().Dy()) * field.ScaleY)
	if width < 1 || height < 1 {
		return nil
	}
	if p.captionNeedsShaping(field.Font, value) {
		return p.drawShapedCaption(canvas, field, value)
	}
	fontSource := p.builtinFont(field.Font, value)
	maxFontSize := canvas.Bounds().Dy() / 9
	if field.Angle != 0 {
		maxFontSize = canvas.Bounds().Dy() / 4
	}
	layout, err := fitBuiltinCaption(fontSource, value, width, height, maxFontSize)
	if err != nil {
		return err
	}
	// RGBA keeps glyph and stroke compositing on image/draw's fast paths.
	layer := image.NewRGBA(image.Rect(0, 0, width, height))
	fill := parseBuiltinColor(field.Color)
	strokeWidth, strokeFill := builtinStrokeForField(field.Color, layout.size)
	isImpact := builtinIsImpactFont(field.Font)
	rows := len(layout.lines)
	yAdjust := builtinYAdjust(rows, isImpact)
	metrics := layout.face.Metrics()
	textBounds := layout.bounds
	descender := builtinDescenderOffset(layout.lines[rows-1], textBounds.height)
	offsetY := textBounds.top - strokeWidth - int(math.Round(
		(float64(height)-float64(textBounds.bottom+strokeWidth)/yAdjust)/2,
	)) + descender
	spacing := builtinRowSpacing(offsetY, rows)
	var scratch captionScratch
	opaqueFill := opaque(fill)
	for row, line := range layout.lines {
		lineWidth := xfont.MeasureString(layout.face, line).Ceil()
		x := builtinAlignX(width, lineWidth, field.Align)
		if strings.EqualFold(strings.TrimSpace(field.Align), "left") {
			x += strokeWidth
		}
		y := -offsetY + metrics.Ascent.Ceil() + row*(builtinPILLineHeight(layout.size)+builtinPILDefaultSpacing+spacing)
		glyphBounds, _ := xfont.BoundString(layout.face, line)
		bounds := image.Rect(x+glyphBounds.Min.X.Floor()-1, y+glyphBounds.Min.Y.Floor()-1, x+glyphBounds.Max.X.Ceil()+1, y+glyphBounds.Max.Y.Ceil()+1)
		if bounds.Empty() {
			continue
		}
		rasterized := scratch.line(bounds)
		drawBuiltinString(rasterized.glyphs, layout.face, line, x-bounds.Min.X, y-bounds.Min.Y, opaqueFill)
		rasterized.composite(layer, strokeWidth, strokeFill, fill)
	}
	var rendered image.Image = layer
	if field.Angle != 0 {
		rendered = imaging.Rotate(layer, field.Angle, color.NRGBA{})
	}
	x := int(float64(canvas.Bounds().Dx()) * field.AnchorX)
	y := int(float64(canvas.Bounds().Dy()) * field.AnchorY)
	stddraw.Draw(canvas, image.Rect(x, y, x+rendered.Bounds().Dx(), y+rendered.Bounds().Dy()), rendered, rendered.Bounds().Min, stddraw.Over)
	return nil
}

func builtinIsImpactFont(name string) bool {
	return strings.EqualFold(strings.TrimSpace(name), "impact")
}

func builtinYAdjust(rows int, isImpact bool) float64 {
	if rows >= 3 {
		return 1.1
	}
	if rows == 2 && isImpact {
		return 1.1
	}
	return 1 + float64(3-rows)*0.25
}

func builtinDescenderOffset(lastLine string, textHeight int) int {
	for _, r := range lastLine {
		if r == 'g' || r == 'j' || r == 'p' || r == 'q' || r == 'y' {
			return textHeight / 20
		}
	}
	return 0
}

func builtinRowSpacing(offsetY int, rows int) int {
	if rows <= 0 {
		return 0
	}
	return -offsetY / (rows * 2)
}

func builtinAlignX(width, lineWidth int, align string) int {
	if strings.EqualFold(strings.TrimSpace(align), "left") {
		return 0
	}
	return max(0, (width-lineWidth)/2)
}

func builtinStrokeForField(colorStr string, fontSize int) (int, color.NRGBA) {
	normalized := strings.TrimSpace(strings.ToLower(colorStr))
	baseWidth := min(3, max(1, fontSize/12))
	if normalized == "black" {
		return 1, color.NRGBA{R: 255, G: 255, B: 255, A: 128}
	}
	if strings.HasPrefix(normalized, "#") {
		stroke := color.NRGBA{R: 0, G: 0, B: 0, A: 255}
		if len(normalized) == 9 {
			if a, ok := parseHexByte(normalized[7:9]); ok {
				stroke.A = a
			}
		}
		return 1, stroke
	}
	return baseWidth, color.NRGBA{R: 0, G: 0, B: 0, A: 255}
}

func drawBuiltinString(target stddraw.Image, face xfont.Face, value string, x, baseline int, source color.Color) {
	drawer := xfont.Drawer{
		Dst: target, Src: image.NewUniform(source), Face: face,
		Dot: fixed.P(x, baseline),
	}
	drawer.DrawString(value)
}

type builtinCaptionLayout struct {
	face   xfont.Face
	lines  []string
	size   int
	bounds builtinLineBounds
}

type builtinLineBounds struct {
	top    int
	bottom int
	width  int
	height int
}

func measureBuiltinLines(face xfont.Face, lines []string, fontSize int) builtinLineBounds {
	metrics := face.Metrics()
	lineAdvance := builtinPILLineHeight(fontSize) + builtinPILDefaultSpacing
	result := builtinLineBounds{}
	for row, line := range lines {
		bounds, _ := xfont.BoundString(face, line)
		top := metrics.Ascent.Ceil() + bounds.Min.Y.Floor() + row*lineAdvance
		bottom := metrics.Ascent.Ceil() + bounds.Max.Y.Ceil() + row*lineAdvance
		if row == 0 || top < result.top {
			result.top = top
		}
		result.bottom = max(result.bottom, bottom)
		result.width = max(result.width, bounds.Max.X.Ceil()-bounds.Min.X.Floor())
	}
	result.height = max(0, result.bottom-result.top)
	return result
}

func builtinPILLineHeight(fontSize int) int {
	return int(math.Round(float64(fontSize) * builtinPILLineHeightScale))
}

func fitBuiltinCaption(fontSource *sfnt.Font, value string, width, height, maxSize int) (builtinCaptionLayout, error) {
	if maxSize < 7 {
		maxSize = 7
	}
	if strings.Contains(value, "\n") {
		return fitBuiltinLines(fontSource, strings.Split(value, "\n"), width, height, maxSize)
	}

	oneLine, err := fitBuiltinLines(fontSource, []string{value}, width, height, maxSize)
	if err != nil {
		return builtinCaptionLayout{}, err
	}
	twoSplit := splitBuiltinCaptionTwo(value)
	var twoLines builtinCaptionLayout
	if len(twoSplit) == 1 && twoSplit[0] == value {
		twoLines = oneLine
	} else {
		twoLines, err = fitBuiltinLines(fontSource, twoSplit, width, height, maxSize)
		if err != nil {
			return builtinCaptionLayout{}, err
		}
	}

	if oneLine.size == twoLines.size && twoLines.size <= 7 {
		return twoLines, nil
	}
	if oneLine.size >= twoLines.size {
		return oneLine, nil
	}
	threeLines, err := fitBuiltinLines(fontSource, splitBuiltinCaptionThree(value), width, height, maxSize)
	if err != nil {
		return builtinCaptionLayout{}, err
	}
	minWidth := int(float64(width) * 0.60)
	if threeLines.bounds.width >= minWidth {
		return threeLines, nil
	}
	if twoLines.bounds.width >= minWidth {
		return twoLines, nil
	}
	return oneLine, nil
}

func fitBuiltinLines(fontSource *sfnt.Font, lines []string, width, height, maxSize int) (builtinCaptionLayout, error) {
	for size := maxSize; size >= 7; size-- {
		face, err := opentype.NewFace(fontSource, &opentype.FaceOptions{
			Size: float64(size), DPI: 72, Hinting: xfont.HintingFull,
		})
		if err != nil {
			return builtinCaptionLayout{}, err
		}
		bounds := measureBuiltinLines(face, lines, size)
		if bounds.width <= width-width/35 && bounds.height <= height-height/10 {
			return builtinCaptionLayout{face: face, lines: lines, size: size, bounds: bounds}, nil
		}
	}
	face, err := opentype.NewFace(fontSource, &opentype.FaceOptions{Size: 7, DPI: 72, Hinting: xfont.HintingFull})
	if err != nil {
		return builtinCaptionLayout{}, err
	}
	return builtinCaptionLayout{face: face, lines: lines, size: 7, bounds: measureBuiltinLines(face, lines, 7)}, nil
}

func splitBuiltinCaptionTwo(value string) []string {
	runes := []rune(value)
	if len(runes) < 2 {
		return []string{value}
	}
	midpoint := len(runes)/2 - 1
	for offset := 0; offset < len(runes)/4; offset++ {
		for _, index := range []int{midpoint - offset, midpoint + offset} {
			if index >= 0 && index < len(runes) && runes[index] == ' ' {
				return []string{
					strings.TrimSpace(string(runes[:index])),
					strings.TrimSpace(string(runes[index:])),
				}
			}
		}
	}
	return []string{value}
}

func splitBuiltinCaptionThree(value string) []string {
	words := strings.Split(value, " ")
	lines := []string{"", "", ""}
	lineIndex := 0
	maxLength := float64(utf8.RuneCountInString(value)) / 3
	for _, word := range words {
		currentLength := utf8.RuneCountInString(lines[lineIndex])
		nextLength := float64(currentLength) + float64(utf8.RuneCountInString(word))*0.7
		if nextLength > maxLength && lineIndex < 2 {
			lineIndex++
		}
		lines[lineIndex] += word + " "
	}
	for index := range lines {
		lines[index] = strings.TrimSpace(lines[index])
	}
	return lines
}

func (p *BuiltinProvider) builtinFont(name, value string) *sfnt.Font {
	name = strings.ToLower(strings.TrimSpace(name))
	if containsHebrew(value) {
		if font := p.fonts["he"]; font != nil {
			return font
		}
	}
	switch name {
	case "comic", "kalam":
		return p.fonts["comic"]
	case "impact":
		return p.builtinFontOrFallback("impact", "thick")
	case "thin", "titilliumweb-thin":
		return p.fonts["thin"]
	case "tiny", "segoe", "segoe ui", "segoe ui bold":
		return p.builtinFontOrFallback("segoe", "thin")
	case "tahoma", "tahoma-bold":
		return p.builtinFontOrFallback("tahoma", "thick")
	case "microflf", "microflf-bold":
		return p.builtinFontOrFallback("microflf", "thick")
	case "jp", "hgminchob", "hg-mincho", "notosansjp":
		return p.builtinFontOrFallback("jp", "notosans")
	case "notosans", "notosans-bold", "he":
		return p.fonts["notosans"]
	default:
		return p.fonts["thick"]
	}
}

func (p *BuiltinProvider) builtinFontOrFallback(name, fallback string) *sfnt.Font {
	if font := p.fonts[name]; font != nil {
		return font
	}
	return p.fonts[fallback]
}

func containsHebrew(value string) bool {
	for _, current := range value {
		if unicode.Is(unicode.Hebrew, current) {
			return true
		}
	}
	return false
}

func styleBuiltinText(value, style string) string {
	normalized := strings.ToLower(strings.TrimSpace(style))
	switch normalized {
	case "upper":
		return strings.ToUpper(value)
	case "lower":
		return strings.ToLower(value)
	case "capitalize":
		if value == "" {
			return value
		}
		runes := []rune(strings.ToLower(value))
		runes[0] = unicode.ToUpper(runes[0])
		return string(runes)
	case "title":
		return cases.Title(language.Und).String(value)
	case "mock":
		return mockBuiltinText(value)
	case "none":
		return value
	case "default", "":
		return styleBuiltinDefaultText(value)
	default:
		return value
	}
}

func styleBuiltinDefaultText(value string) string {
	trimmed := strings.TrimSpace(value)
	if trimmed != "" && trimmed == strings.ToLower(trimmed) && trimmed != strings.ToUpper(trimmed) {
		runes := []rune(value)
		for index, current := range runes {
			if unicode.IsLetter(current) {
				runes[index] = unicode.ToUpper(current)
				break
			}
		}
		value = string(runes)
	}
	return standaloneIRegexp.ReplaceAllString(value, "I")
}

func mockBuiltinText(value string) string {
	rng := rand.New(rand.NewSource(0))
	out := make([]rune, 0, len([]rune(value)))
	lastWasUpper := true
	swapChance := 0.5
	const diversityBias = 0.75
	for _, current := range value {
		if !unicode.IsLetter(current) {
			out = append(out, current)
			continue
		}
		if rng.Float64() < swapChance {
			lastWasUpper = !lastWasUpper
			swapChance = 0.5
		}
		if lastWasUpper {
			out = append(out, unicode.ToUpper(current))
		} else {
			out = append(out, unicode.ToLower(current))
		}
		swapChance += (1 - swapChance) * diversityBias
	}
	return string(out)
}

func parseHexNibble(b byte) (uint8, bool) {
	switch {
	case b >= '0' && b <= '9':
		return b - '0', true
	case b >= 'a' && b <= 'f':
		return b - 'a' + 10, true
	case b >= 'A' && b <= 'F':
		return b - 'A' + 10, true
	default:
		return 0, false
	}
}

func parseHexByte(s string) (uint8, bool) {
	if len(s) != 2 {
		return 0, false
	}
	hi, ok1 := parseHexNibble(s[0])
	lo, ok2 := parseHexNibble(s[1])
	if !ok1 || !ok2 {
		return 0, false
	}
	return (hi << 4) | lo, true
}

func parseBuiltinColor(value string) color.NRGBA {
	value = strings.TrimSpace(strings.ToLower(value))
	if named, ok := colornames.Map[value]; ok {
		return color.NRGBAModel.Convert(named).(color.NRGBA)
	}
	hex := strings.TrimPrefix(value, "#")
	if len(hex) == 6 || len(hex) == 8 {
		r, okR := parseHexByte(hex[0:2])
		g, okG := parseHexByte(hex[2:4])
		b, okB := parseHexByte(hex[4:6])
		if !okR || !okG || !okB {
			return color.NRGBA{R: 255, G: 255, B: 255, A: 255}
		}
		a := uint8(255)
		if len(hex) == 8 {
			var okA bool
			a, okA = parseHexByte(hex[6:8])
			if !okA {
				return color.NRGBA{R: 255, G: 255, B: 255, A: 255}
			}
		}
		return color.NRGBA{R: r, G: g, B: b, A: a}
	}
	return color.NRGBA{R: 255, G: 255, B: 255, A: 255}
}

func encodeBuiltinStatic(frame image.Image, extension string) ([]byte, string, string, error) {
	var output bytes.Buffer
	switch extension {
	case "jpg":
		err := jpeg.Encode(&output, frame, &jpeg.Options{Quality: 94})
		return output.Bytes(), "image/jpeg", "jpg", err
	case "gif":
		err := gif.Encode(&output, frame, &gif.Options{NumColors: 256, Drawer: stddraw.FloydSteinberg})
		return output.Bytes(), "image/gif", "gif", err
	case "webp":
		err := nativewebp.Encode(&output, frame, &nativewebp.Options{
			CompressionLevel: nativewebp.DefaultCompression,
		})
		return output.Bytes(), "image/webp", "webp", err
	default:
		err := png.Encode(&output, frame)
		return output.Bytes(), "image/png", "png", err
	}
}

func (p *BuiltinProvider) renderBuiltinGIF(
	ctx context.Context,
	template builtinTemplateManifest,
	data []byte,
	lines []string,
	overlays []image.Image,
	height int,
) ([]byte, error) {
	source, err := gif.DecodeAll(bytes.NewReader(data))
	if err != nil {
		return nil, fmt.Errorf("decode animated meme template: %w", err)
	}
	if len(source.Image) == 0 {
		return nil, fmt.Errorf("animated meme template contains no frames")
	}
	canvas := image.NewNRGBA(image.Rect(0, 0, source.Config.Width, source.Config.Height))
	previousBounds := image.Rectangle{}
	var restore *image.NRGBA
	selected := selectedBuiltinGIFFrames(len(source.Image))
	selectedSet := make(map[int]struct{}, len(selected))
	for _, index := range selected {
		selectedSet[index] = struct{}{}
	}
	result := &gif.GIF{LoopCount: source.LoopCount}
	for index, frame := range source.Image {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		canvas, restore = prepareBuiltinGIFCanvas(canvas, source, index, previousBounds, restore)
		stddraw.Draw(canvas, frame.Bounds(), frame, frame.Bounds().Min, stddraw.Over)
		previousBounds = frame.Bounds()
		if _, keep := selectedSet[index]; !keep {
			continue
		}
		percent := 1.0
		if len(source.Image) > 1 {
			percent = float64(index) / float64(len(source.Image))
		}
		rendered, renderErr := p.renderBuiltinFrame(ctx, template, canvas, lines, overlays, percent, height)
		if renderErr != nil {
			return nil, renderErr
		}
		paletted := image.NewPaletted(rendered.Bounds(), palette.Plan9)
		stddraw.FloydSteinberg.Draw(paletted, rendered.Bounds(), rendered, rendered.Bounds().Min)
		result.Image = append(result.Image, paletted)
		result.Delay = append(result.Delay, builtinGIFDelay(source.Delay, index, selected))
		result.Disposal = append(result.Disposal, gif.DisposalNone)
	}
	var output bytes.Buffer
	if err := gif.EncodeAll(&output, result); err != nil {
		return nil, err
	}
	return output.Bytes(), nil
}

func prepareBuiltinGIFCanvas(
	canvas *image.NRGBA,
	source *gif.GIF,
	index int,
	previousBounds image.Rectangle,
	restore *image.NRGBA,
) (*image.NRGBA, *image.NRGBA) {
	if index > 0 && index-1 < len(source.Disposal) {
		switch source.Disposal[index-1] {
		case gif.DisposalBackground:
			stddraw.Draw(canvas, previousBounds, image.Transparent, image.Point{}, stddraw.Src)
		case gif.DisposalPrevious:
			if restore != nil {
				canvas = imaging.Clone(restore)
			}
		}
	}
	if index < len(source.Disposal) && source.Disposal[index] == gif.DisposalPrevious {
		restore = imaging.Clone(canvas)
	}
	return canvas, restore
}

func selectedBuiltinGIFFrames(total int) []int {
	if total <= builtinMaxGIFFrames {
		result := make([]int, total)
		for index := range result {
			result[index] = index
		}
		return result
	}
	result := make([]int, builtinMaxGIFFrames)
	step := float64(total-1) / float64(builtinMaxGIFFrames-1)
	for index := 0; index < builtinMaxGIFFrames; index++ {
		pos := int(math.Round(float64(index) * step))
		if pos < 0 {
			pos = 0
		}
		if pos >= total {
			pos = total - 1
		}
		if index > 0 && pos <= result[index-1] {
			pos = result[index-1] + 1
			if pos >= total {
				pos = total - 1
			}
		}
		result[index] = pos
	}
	result[0] = 0
	result[builtinMaxGIFFrames-1] = total - 1
	return result
}

func builtinGIFDelay(delays []int, current int, selected []int) int {
	next := len(delays)
	for _, index := range selected {
		if index > current {
			next = index
			break
		}
	}
	total := 0
	for index := current; index < next && index < len(delays); index++ {
		total += delays[index]
	}
	return max(1, total)
}
