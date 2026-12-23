package screenshottemplates

import (
	"context"
	"errors"
	"image"
	"image/color"
	"math"
	"strings"
)

// WeekPalette colors one card. Bars holds the chart colors, the main chart's
// first.
type WeekPalette struct {
	Paper, Ink, Muted color.RGBA
	Bars              []color.RGBA
}

// WeekFact is one number, already formatted, with the bars behind it.
type WeekFact struct {
	Value string
	Label string
	Bars  []int64
}

// WeekCard is a week on one image. The first fact is the large one.
type WeekCard struct {
	Shape   string // square, portrait or landscape
	Palette WeekPalette
	Logo    image.Image
	Name    string
	Period  string
	Facts   []WeekFact
	// Change compares the first fact with the week before, in words.
	Change string
	// DayLabels name the main chart's bars, and Peak the value over its tallest.
	DayLabels []string
	Peak      string
	Mark      bool
}

type weekFrame struct {
	width, height, scale float64
	pad                  float64
	hero                 float64 // largest size of the main number
	text                 float64
	small                float64
	name                 float64
	fact                 float64
}

// Frames export at 1080x1080, 1080x1350 and 1600x900. Text stays above 11 px
// when a phone shows the card at its full width.
var weekFrames = map[string]weekFrame{
	"square":    {width: 540, height: 540, scale: 2, pad: 36, hero: 104, text: 21, small: 17, name: 21, fact: 34},
	"portrait":  {width: 540, height: 675, scale: 2, pad: 40, hero: 124, text: 23, small: 18, name: 22, fact: 40},
	"landscape": {width: 640, height: 360, scale: 2.5, pad: 32, hero: 88, text: 20, small: 19, name: 20, fact: 32},
}

const (
	ditherCell  = 2.0
	weekFactMax = 4
)

var bayer4 = [16]float64{0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5}

// RenderWeek rasterizes a week card at its publishing size.
func RenderWeek(ctx context.Context, card WeekCard) (*image.RGBA, error) {
	frame, ok := weekFrames[card.Shape]
	if !ok {
		return nil, errors.New("choose square, portrait or landscape")
	}
	if len(card.Facts) == 0 || len(card.Facts) > weekFactMax || len(card.Palette.Bars) == 0 {
		return nil, errors.New("a week card needs one to four facts and a chart color")
	}
	faces, err := newFaceSet()
	if err != nil {
		return nil, err
	}
	rc := &renderContext{ctx: ctx, scale: frame.scale, faces: faces}
	painter := weekPainter{rc: rc, card: card, frame: frame}
	if card.Shape == "landscape" {
		painter.landscape()
	} else {
		painter.stacked()
	}
	canvas := image.NewRGBA(image.Rect(0, 0, int(frame.width*frame.scale), int(frame.height*frame.scale)))
	fill(canvas, card.Palette.Paper)
	for _, op := range rc.ops {
		op(canvas)
	}
	return canvas, ctx.Err()
}

type weekPainter struct {
	rc    *renderContext
	card  WeekCard
	frame weekFrame
}

func (p weekPainter) color(index int) color.RGBA {
	return p.card.Palette.Bars[index%len(p.card.Palette.Bars)]
}

// stacked reads from top to bottom: whose week, the number, the rest, the days.
func (p weekPainter) stacked() {
	f := p.frame
	inner := f.width - 2*f.pad
	p.header(inner)
	y := f.pad + f.name*1.3 + f.height*0.035
	y = p.headline(f.pad, y, inner)
	if len(p.card.Facts) > 1 {
		y = p.facts(f.pad, y+f.height*0.03, inner) + f.height*0.02
	}
	bottom := f.height - f.pad
	if p.card.Mark {
		p.mark(f.width-f.pad, bottom-f.small)
		bottom -= f.small * 2
	}
	p.chart(f.pad, y+f.small, inner, bottom)
}

// landscape keeps the numbers beside the days.
func (p weekPainter) landscape() {
	f := p.frame
	inner := f.width - 2*f.pad
	p.header(inner)
	gap := 36.0
	left := (inner - gap) * 0.5
	top := f.pad + f.name*1.3 + 14
	y := p.headline(f.pad, top, left)
	if len(p.card.Facts) > 1 {
		p.factRows(f.pad, y+12, left)
	}
	bottom := f.height - f.pad
	if p.card.Mark {
		p.mark(f.width-f.pad, bottom-f.small)
		bottom -= f.small * 1.7
	}
	p.chart(f.pad+left+gap, top+f.small, inner-left-gap, bottom)
}

func (p weekPainter) header(inner float64) {
	f, x := p.frame, p.frame.pad
	lineHeight := f.name * 1.3
	period := p.line(p.card.Period, 400, f.small, p.card.Palette.Muted, inner*0.6)
	p.rc.text(period, f.width-f.pad-period.width, f.pad+(lineHeight-period.lh)/2, period.width, alignEnd)
	room := inner - period.width - 16
	if p.card.Logo != nil {
		bounds := p.card.Logo.Bounds()
		height := lineHeight
		width := math.Min(height*float64(bounds.Dx())/float64(bounds.Dy()), room*0.45)
		p.rc.picture(p.card.Logo, x, f.pad, width, height, [4]float64{}, fitContain)
		x, room = x+width+10, room-width-10
	}
	name := p.line(p.card.Name, 600, f.name, p.card.Palette.Ink, room)
	p.rc.text(name, x, f.pad+(lineHeight-name.lh)/2, name.width, alignCenter)
}

// headline sets the main number as large as its column allows and returns the
// y below its words.
func (p weekPainter) headline(x, y, width float64) float64 {
	f, fact := p.frame, p.card.Facts[0]
	size := f.hero
	number := func() *textBlock {
		st := p.rc.style(false, 600, size, p.card.Palette.Ink, 1)
		st.spacing = -0.045 * size
		return p.rc.layoutText([]span{{fact.Value, st}}, 1<<16, false)
	}
	block := number()
	if block.width > width {
		size *= width / block.width
		block = number()
	}
	p.rc.text(block, x, y, width, alignStart)
	y += block.lh + f.text*0.35
	words := p.wrapped(fact.Label, 600, f.text, p.card.Palette.Ink, width, 2)
	p.rc.text(words, x, y, width, alignStart)
	y += words.height()
	if p.card.Change != "" {
		change := p.line(p.card.Change, 400, f.small, p.card.Palette.Muted, width)
		p.rc.text(change, x, y+3, width, alignStart)
		y += change.lh + 3
	}
	return y
}

// facts puts the smaller numbers side by side.
func (p weekPainter) facts(x, y, width float64) float64 {
	f, rest := p.frame, p.card.Facts[1:]
	gap := 20.0
	column := (width - gap*float64(len(rest)-1)) / float64(len(rest))
	bottom := y
	for index, fact := range rest {
		left := x + float64(index)*(column+gap)
		value := p.line(fact.Value, 600, f.fact, p.card.Palette.Ink, column)
		p.rc.text(value, left, y, column, alignStart)
		label := p.wrapped(fact.Label, 400, f.small, p.card.Palette.Muted, column, 2)
		p.rc.text(label, left, y+value.lh, column, alignStart)
		if room := column - value.width - 12; room >= 40 && len(fact.Bars) > 0 {
			p.bars(fact.Bars, left+value.width+12, y+value.lh*0.2, math.Min(room, 84), value.lh*0.62, 2, p.color(index+1))
		}
		bottom = math.Max(bottom, y+value.lh+label.height())
	}
	return bottom
}

// factRows puts the smaller numbers under each other, for a narrow column.
func (p weekPainter) factRows(x, y, width float64) {
	f, rest := p.frame, p.card.Facts[1:]
	row := math.Min((f.height-f.pad-y)/float64(len(rest)), f.fact*1.3)
	size := math.Min(f.fact, row*0.82)
	y = f.height - f.pad - row*float64(len(rest))
	column := 0.0
	values := make([]*textBlock, len(rest))
	for index, fact := range rest {
		values[index] = p.line(fact.Value, 600, size, p.card.Palette.Ink, width*0.5)
		column = math.Max(column, values[index].width)
	}
	for index, fact := range rest {
		top := y + float64(index)*row
		p.rc.text(values[index], x, top, column, alignStart)
		label := p.line(fact.Label, 400, f.small, p.card.Palette.Muted, width-column-12)
		p.rc.text(label, x+column+12, top+(values[index].lh-label.lh)/2+1, width-column-12, alignStart)
	}
}

// chart draws the week's days, with their names under them and the best day's
// value over it.
func (p weekPainter) chart(x, y, width, bottom float64) {
	f, days := p.frame, p.card.Facts[0].Bars
	if len(days) == 0 {
		return
	}
	labels := f.small * 1.35
	height := bottom - labels - 6 - y
	if height < 24 {
		return
	}
	columns := p.bars(days, x, y, width, height, 10, p.color(0))
	peak := 0
	for index, value := range days {
		if value > days[peak] {
			peak = index
		}
		if index < len(p.card.DayLabels) {
			label := p.line(p.card.DayLabels[index], 400, f.small, p.card.Palette.Muted, columns[index].width+8)
			p.rc.text(label, columns[index].x-4, bottom-label.lh, columns[index].width+8, alignCenter)
		}
	}
	if p.card.Peak != "" && days[peak] > 0 {
		label := p.line(p.card.Peak, 600, f.small, p.card.Palette.Ink, width)
		at := columns[peak].x + (columns[peak].width-label.width)/2
		at = math.Max(x, math.Min(at, x+width-label.width))
		p.rc.text(label, at, columns[peak].top-label.lh-2, label.width, alignCenter)
	}
}

type weekColumn struct{ x, top, width float64 }

// bars draws dithered columns: a solid cap over ink that thins toward the
// baseline, on one grid of whole device pixels so the pattern stays crisp.
func (p weekPainter) bars(values []int64, x, y, width, height, gap float64, ink color.RGBA) []weekColumn {
	highest := int64(1)
	for _, value := range values {
		highest = max(highest, value)
	}
	scale := p.rc.scale
	cell := int(math.Round(ditherCell * scale))
	snap := func(v float64) int { return int(math.Round(v*scale/float64(cell))) * cell }
	count := float64(len(values))
	step := (width + gap) / count
	base := snap(y + height)
	rail := p.card.Palette.Muted
	columns := make([]weekColumn, len(values))
	for index, value := range values {
		left, right := snap(x+float64(index)*step), snap(x+float64(index)*step+step-gap)
		right = max(right, left+cell)
		tall := 0
		if value > 0 {
			tall = max(2*cell, int(math.Round(height*scale*float64(value)/float64(highest)/float64(cell)))*cell)
		}
		top := base - tall
		columns[index] = weekColumn{x: float64(left) / scale, top: float64(top) / scale, width: float64(right-left) / scale}
		dense := 0.72
		if value == highest {
			dense = 1
		}
		fade := height * scale * 0.95
		p.rc.add(func(canvas *image.RGBA) {
			if value <= 0 {
				paintRR(canvas, rr{x0: float64(left), y0: float64(base - cell/2), x1: float64(right), y1: float64(base)}, rail, 0.35)
				return
			}
			for cy := top; cy < base; cy += cell {
				tone := math.Max(0.14, dense*(1-float64(cy-top)/fade))
				for cx := left; cx < right; cx += cell {
					threshold := (bayer4[(cy/cell&3)*4+(cx/cell&3)] + 0.5) / 16
					if cy == top || tone > threshold {
						fillCell(canvas, cx, cy, min(cell, right-cx), cell, ink)
					}
				}
			}
		})
	}
	return columns
}

func fillCell(canvas *image.RGBA, x, y, width, height int, ink color.RGBA) {
	area := image.Rect(x, y, x+width, y+height).Intersect(canvas.Rect)
	for row := area.Min.Y; row < area.Max.Y; row++ {
		at := canvas.PixOffset(area.Min.X, row)
		for range area.Dx() {
			canvas.Pix[at], canvas.Pix[at+1], canvas.Pix[at+2], canvas.Pix[at+3] = ink.R, ink.G, ink.B, 255
			at += 4
		}
	}
}

// mark signs the card with the OpenPost symbol and name, ending at right.
func (p weekPainter) mark(right, y float64) {
	size := p.frame.small
	word := p.line("OpenPost", 600, size, p.card.Palette.Muted, 200)
	p.rc.text(word, right-word.width, y+(size-word.lh)/2, word.width, alignEnd)
	left, scale, ink := right-word.width-size-7, p.rc.scale, p.card.Palette.Muted
	p.rc.add(func(canvas *image.RGBA) { paintConverge(canvas, left*scale, y*scale, size*scale, ink) })
}

// paintConverge draws the Converge symbol from its 128-unit geometry: four
// tiles with a round outer corner and a cut inner one.
func paintConverge(canvas *image.RGBA, x, y, size float64, ink color.RGBA) {
	unit := size / 128
	for tile := range 4 {
		right, below := tile%2 == 1, tile > 1
		x0, y0 := 4.0, 4.0
		corner := 0
		if right {
			x0, corner = 68, 1
		}
		if below {
			y0, corner = 68, 3
			if right {
				corner = 2
			}
		}
		shape := rr{x0: x + x0*unit, y0: y + y0*unit, x1: x + (x0+56)*unit, y1: y + (y0+56)*unit}
		shape.r[corner] = 20 * unit
		paintShape(canvas, shape.bounds(canvas.Bounds()), ink, 1, func(px, py int) float64 {
			// Distance to the cut runs along the tile's own diagonal.
			dx, dy := (float64(px)+0.5-x)/unit-64, (float64(py)+0.5-y)/unit-64
			cut := (math.Abs(dx) + math.Abs(dy) - 36) / math.Sqrt2 * unit
			return shape.cov(px, py) * clamp01(cut+0.5)
		})
	}
}

// line sets text on one line and shortens it when it does not fit.
func (p weekPainter) line(text string, weight float32, size float64, ink color.RGBA, width float64) *textBlock {
	return p.wrapped(text, weight, size, ink, width, 1)
}

func (p weekPainter) wrapped(text string, weight float32, size float64, ink color.RGBA, width float64, lines int) *textBlock {
	st := p.rc.style(false, weight, size, ink, 1.25)
	set := func(value string) *textBlock {
		limit := width
		if lines == 1 {
			limit = 1 << 16
		}
		return p.rc.layoutText([]span{{value, st}}, limit, true)
	}
	fits := func(block *textBlock) bool { return len(block.lines) <= lines && block.width <= width }
	text = strings.Join(strings.Fields(text), " ")
	block := set(text)
	if fits(block) {
		return block
	}
	runes := []rune(text)
	low, high := 0, len(runes)
	for low < high {
		middle := (low + high + 1) / 2
		if fits(set(strings.TrimRight(string(runes[:middle]), " ") + "…")) {
			low = middle
		} else {
			high = middle - 1
		}
	}
	return set(strings.TrimRight(string(runes[:low]), " ") + "…")
}
