package screenshottemplates

import (
	"context"
	"image/color"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

var (
	testPaper = hex(0xfaf9f7)
	testBar   = hex(0xb24c0f)
	testSmall = hex(0x1c62c4)
)

func weekCard(shape string) WeekCard {
	return WeekCard{
		Shape: shape, Name: "Tejo Clay Studio", Period: "Dec 14 – 20", Mark: true,
		Palette: WeekPalette{Paper: testPaper, Ink: hex(0x1a1714), Muted: hex(0x6f6860), Bars: []color.RGBA{testBar, testSmall, hex(0x1f8a4d), hex(0x7b45b8)}},
		Facts: []WeekFact{
			{Value: "12,480", Label: "times our posts were seen", Bars: []int64{900, 1500, 0, 4120, 2210, 2050, 1700}},
			{Value: "5", Label: "posts sent", Bars: []int64{1, 0, 0, 2, 1, 1, 0}},
			{Value: "+38", Label: "followers"},
			{Value: "9", Label: "weeks in a row", Bars: []int64{2, 3, 1, 4, 2, 5, 3, 4, 5}},
		},
		Change: "+18% on the week before", DayLabels: []string{"M", "T", "W", "T", "F", "S", "S"}, Peak: "4,120",
	}
}

func renderWeek(t testing.TB, card WeekCard) map[color.RGBA]int {
	t.Helper()
	canvas, err := RenderWeek(context.Background(), card)
	if err != nil {
		t.Fatal(err)
	}
	pixels := map[color.RGBA]int{}
	bounds := canvas.Bounds()
	for y := range bounds.Dy() {
		for x := range bounds.Dx() {
			pixels[canvas.RGBAAt(x, y)]++
		}
	}
	return pixels
}

func TestWeekCardHasItsPublishingSizeAndPlainEdges(t *testing.T) {
	for shape, want := range map[string][2]int{"square": {1080, 1080}, "portrait": {1080, 1350}, "landscape": {1600, 900}} {
		card := weekCard(shape)
		// The longest words anyone can store, and a number wider than its column.
		card.Name = strings.Repeat("Cerâmica do Tejo ", 12)
		card.Facts[0].Value = "1,234,567,890"
		card.Facts[1].Label = strings.Repeat("published everywhere ", 9)
		canvas, err := RenderWeek(context.Background(), card)
		if err != nil {
			t.Fatal(err)
		}
		if size := canvas.Bounds().Size(); size.X != want[0] || size.Y != want[1] {
			t.Errorf("%s is %v, want %v", shape, size, want)
		}
		// Nothing runs into the margin, so no text or bar is cut off.
		margin := 40
		for y := range want[1] {
			for x := range want[0] {
				edge := x < margin || y < margin || x >= want[0]-margin || y >= want[1]-margin
				if edge && canvas.RGBAAt(x, y) != testPaper {
					t.Fatalf("%s has ink in its margin at %d,%d", shape, x, y)
				}
			}
		}
	}
	card := weekCard("wide")
	if _, err := RenderWeek(context.Background(), card); err == nil {
		t.Error("an unknown shape must be rejected")
	}
	card = weekCard("square")
	card.Facts = nil
	if _, err := RenderWeek(context.Background(), card); err == nil {
		t.Error("a card without facts must be rejected")
	}
}

func TestWeekCardDrawsEachDayInProportion(t *testing.T) {
	card := weekCard("square")
	card.Facts = card.Facts[:1]
	card.Facts[0].Bars = []int64{100, 0, 50, 0, 25, 0, 0}
	canvas, err := RenderWeek(context.Background(), card)
	if err != nil {
		t.Fatal(err)
	}
	// Find each bar by its solid cap: the highest row with its color.
	tops := map[int]int{}
	bottom := 0
	for y := range 1080 {
		for x := range 1080 {
			if canvas.RGBAAt(x, y) == testBar {
				day := (x - 72) * 7 / (1080 - 144)
				if _, seen := tops[day]; !seen {
					tops[day] = y
				}
				bottom = y
			}
		}
	}
	if len(tops) != 3 {
		t.Fatalf("bars on days %v, want only the three with views", tops)
	}
	full := float64(bottom + 1 - tops[0])
	for day, share := range map[int]float64{2: 0.5, 4: 0.25} {
		if got := float64(bottom+1-tops[day]) / full; got < share-0.03 || got > share+0.03 {
			t.Errorf("day %d is %.2f of the best day, want %.2f", day, got, share)
		}
	}
}

func TestWeekCardLeavesOutWhatIsTurnedOff(t *testing.T) {
	full := renderWeek(t, weekCard("portrait"))
	if full[testSmall] == 0 {
		t.Fatal("the second fact draws its own bars")
	}
	card := weekCard("portrait")
	card.Facts = card.Facts[:1]
	if renderWeek(t, card)[testSmall] != 0 {
		t.Error("a removed fact left its bars behind")
	}
	card = weekCard("portrait")
	card.Mark = false
	muted := card.Palette.Muted
	if unsigned := renderWeek(t, card)[muted]; unsigned >= full[muted] {
		t.Errorf("without the mark there are %d muted pixels, with it %d", unsigned, full[muted])
	}
}

func TestWriteWeekCards(t *testing.T) {
	// Visual review aid: OPENPOST_WRITE_RENDERS=/some/dir writes every shape.
	dir := os.Getenv("OPENPOST_WRITE_RENDERS")
	if dir == "" {
		t.Skip("set OPENPOST_WRITE_RENDERS to an output directory")
	}
	for _, shape := range []string{"square", "portrait", "landscape"} {
		canvas, err := RenderWeek(context.Background(), weekCard(shape))
		if err != nil {
			t.Fatal(err)
		}
		data, err := EncodePNG(canvas)
		if err != nil {
			t.Fatal(err)
		}
		t.Logf("%s: %d kB", shape, len(data)/1024)
		if err := os.WriteFile(filepath.Join(dir, "week-"+shape+".png"), data, 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func BenchmarkRenderWeek(b *testing.B) {
	card := weekCard("portrait")
	b.ReportAllocs()
	for b.Loop() {
		if _, err := RenderWeek(context.Background(), card); err != nil {
			b.Fatal(err)
		}
	}
}
