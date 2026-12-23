package themes

import (
	"image/color"
	"testing"
)

func TestSRGBMatchesWhatABrowserPaints(t *testing.T) {
	t.Parallel()
	for value, want := range map[string]color.RGBA{
		"#b24c0f":      {R: 0xb2, G: 0x4c, B: 0x0f, A: 255},
		"oklch(1 0 0)": {R: 255, G: 255, B: 255, A: 255},
		"oklch(0 0 0)": {A: 255},
		"#00000080":    {R: 127, G: 127, B: 127, A: 255},
	} {
		got, ok := SRGB(value, "#ffffff")
		if !ok {
			t.Errorf("%s was not read", value)
			continue
		}
		near := func(a, b uint8) bool { return a-b <= 1 || b-a <= 1 }
		if !near(got.R, want.R) || !near(got.G, want.G) || !near(got.B, want.B) || got.A != 255 {
			t.Errorf("%s is %v, want %v", value, got, want)
		}
	}
	if _, ok := SRGB("var(--ink)", "#ffffff"); ok {
		t.Error("a reference is not a color")
	}
}
