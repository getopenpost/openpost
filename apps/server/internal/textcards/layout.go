package textcards

import (
	"bytes"
	"fmt"
	"math"
	"sort"
	"strings"
	"sync"

	textfont "github.com/go-text/typesetting/font"
	"github.com/go-text/typesetting/shaping"
	fontassets "github.com/openpost/backend/internal/memes/catalog/fonts"
	"github.com/openpost/backend/internal/textshaping"
	"golang.org/x/image/math/fixed"
)

const textWidth = 808

var loadFonts = sync.OnceValues(func() ([]*textfont.Font, error) {
	var fonts []*textfont.Font
	for _, name := range []string{"TitilliumWeb-SemiBold.ttf", "NotoSans-Bold.ttf", "NotoSansArabic.ttf", "NotoSansHebrew-Bold.ttf", "HG-Mincho-B.ttc", "NotoColorEmoji.ttf"} {
		data, err := fontassets.Files.ReadFile(name)
		if err != nil {
			return nil, err
		}
		faces, err := textfont.ParseTTC(bytes.NewReader(data))
		if err != nil || len(faces) == 0 {
			return nil, fmt.Errorf("load text card font %s: %w", name, err)
		}
		fonts = append(fonts, faces[0].Font)
	}
	return fonts, nil
})

type fontMap []*textfont.Face

func (fonts fontMap) ResolveFace(r rune) *textfont.Face {
	for _, face := range fonts {
		if _, ok := face.NominalGlyph(r); ok {
			return face
		}
	}
	return fonts[0]
}

// rebind copies shaped lines onto these faces. Shaping caches live on faces,
// so concurrently drawn pages must not share the faces Layout shaped with.
func (fonts fontMap) rebind(lines []line) []line {
	byFont := make(map[*textfont.Font]*textfont.Face, len(fonts))
	for _, face := range fonts {
		byFont[face.Font] = face
	}
	result := make([]line, len(lines))
	for index, item := range lines {
		result[index] = item
		result[index].runs = append(shaping.Line(nil), item.runs...)
		for run := range result[index].runs {
			if face, ok := byFont[result[index].runs[run].Face.Font]; ok {
				result[index].runs[run].Face = face
			}
		}
	}
	return result
}

func newFaces() (fontMap, error) {
	fonts, err := loadFonts()
	if err != nil {
		return nil, err
	}
	faces := make(fontMap, len(fonts))
	for i, font := range fonts {
		faces[i] = textfont.NewFace(font)
	}
	return faces, nil
}

type line struct {
	runs  shaping.Line
	width int
	rtl   bool
}

type Page struct {
	lines  []line
	size   int
	Height int
}

// Layout is shared by capability planning and rendering, including pagination.
// The minimum font size is 36 pixels on a 1080 pixel image.
func Layout(body, outputProfile string) ([]Page, error) {
	if err := ValidateText(body); err != nil {
		return nil, err
	}
	faces, err := newFaces()
	if err != nil {
		return nil, err
	}
	return layoutWithFaces(body, outputProfile, faces)
}

func layoutWithFaces(body, outputProfile string, faces fontMap) ([]Page, error) {
	height := Height(outputProfile)
	available := height - 460
	paragraphs := splitParagraphs(strings.TrimSpace(body))
	for size := 64; size >= 36; size -= 4 {
		perPage := available / lineHeight(size)
		limit := perPage
		if size == 36 {
			limit *= 10
		}
		lines := wrapParagraphs(paragraphs, faces, size, textWidth, limit)
		if lines == nil {
			continue
		}
		pages := make([]Page, 0, (len(lines)+perPage-1)/perPage)
		for len(lines) > 0 {
			count := min(perPage, len(lines))
			pages = append(pages, Page{lines: lines[:count], size: size, Height: height})
			lines = lines[count:]
		}
		return pages, nil
	}
	return nil, fmt.Errorf("text needs more than 10 images; remove blank lines or shorten this variant")
}

func lineHeight(size int) int { return size * 14 / 10 }

// The bidi shaper stops at the first Unicode class B separator. Give it and
// the line wrapper the same paragraph, counting CRLF as a single break.
var paragraphBreaks = strings.NewReplacer(
	"\r\n", "\n", "\r", "\n", "\x1c", "\n", "\x1d", "\n", "\x1e", "\n",
	"\u0085", "\n", "\u2029", "\n",
)

func splitParagraphs(value string) []string {
	if strings.ContainsAny(value, "\r\x1c\x1d\x1e\u0085\u2029") {
		value = paragraphBreaks.Replace(value)
	}
	return strings.Split(value, "\n")
}

func wrapText(value string, faces fontMap, size, width int) []line {
	return wrapParagraphs(splitParagraphs(value), faces, size, width, math.MaxInt)
}

// Each paragraph, even a blank one, needs at least one line. Stop shaping a
// candidate size as soon as the remaining paragraphs cannot fit.
func wrapParagraphs(paragraphs []string, faces fontMap, size, width, limit int) []line {
	var lines []line
	var segmenter shaping.Segmenter
	var shaper shaping.HarfbuzzShaper
	for i, paragraph := range paragraphs {
		if len(lines)+len(paragraphs)-i > limit {
			return nil
		}
		if paragraph == "" {
			lines = append(lines, line{})
			continue
		}
		text := []rune(paragraph)
		input := shaping.Input{Text: text, RunEnd: len(text), Size: fixed.I(size)}
		inputs := segmenter.Split(input, faces)
		runs := make(shaping.Line, len(inputs))
		for i, input := range inputs {
			runs[i] = shaper.Shape(input)
			textshaping.NormalizeFallbackSpaces(&runs[i], text, faces[0], input.Size)
		}
		var wrapper shaping.LineWrapper
		wrapper.Prepare(shaping.WrapConfig{Direction: runs[0].Direction}, text, shaping.NewSliceIterator(runs))
		for {
			if len(lines) == limit {
				return nil
			}
			wrapped, done := wrapper.WrapNextLine(width)
			visual := append(shaping.Line(nil), wrapped.Line...)
			sort.SliceStable(visual, func(i, j int) bool { return visual[i].VisualIndex < visual[j].VisualIndex })
			item := line{runs: visual, rtl: bool(runs[0].Direction.Progression())}
			for _, run := range visual {
				item.width += run.Advance.Ceil()
			}
			lines = append(lines, item)
			if done {
				break
			}
		}
	}
	return lines
}
