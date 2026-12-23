package themes

import (
	"fmt"
	"image/color"
	"math"
)

// SRGB converts a theme color to the pixels a server renderer draws, over an
// opaque underlay when the color is translucent. It blends encoded values, as
// browsers do.
func SRGB(value, underlay string) (color.RGBA, bool) {
	top, ok := parseSimpleColor(value)
	if !ok {
		return color.RGBA{}, false
	}
	base := top
	if top.a < 1 {
		if base, ok = parseSimpleColor(underlay); !ok || base.a < .999 {
			return color.RGBA{}, false
		}
	}
	channel := func(top, base, alpha float64) uint8 {
		return uint8(math.Round(clamp01(linearToGamma(top)*alpha+linearToGamma(base)*(1-alpha)) * 255))
	}
	return color.RGBA{R: channel(top.r, base.r, top.a), G: channel(top.g, base.g, top.a), B: channel(top.b, base.b, top.a), A: 255}, true
}

// ContrastRatio is the WCAG contrast between two opaque colors.
func ContrastRatio(first, second color.RGBA) float64 {
	luminance := func(value color.RGBA) float64 {
		parsed, _ := parseSimpleColor(fmt.Sprintf("#%02x%02x%02x", value.R, value.G, value.B))
		return .2126*parsed.r + .7152*parsed.g + .0722*parsed.b
	}
	a, b := luminance(first), luminance(second)
	return (math.Max(a, b) + .05) / (math.Min(a, b) + .05)
}
