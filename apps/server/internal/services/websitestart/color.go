package websitestart

import (
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
)

type rgb struct{ r, g, b float64 }

func (color rgb) hex() string {
	channel := func(value float64) int { return int(math.Round(min(1, max(0, value)) * 255)) }
	return fmt.Sprintf("#%02x%02x%02x", channel(color.r), channel(color.g), channel(color.b))
}

func (color rgb) oklab() (lightness, a, b float64) {
	linear := func(value float64) float64 {
		if value <= 0.04045 {
			return value / 12.92
		}
		return math.Pow((value+0.055)/1.055, 2.4)
	}
	r, g, blue := linear(color.r), linear(color.g), linear(color.b)
	l := math.Cbrt(0.4122214708*r + 0.5363325363*g + 0.0514459929*blue)
	m := math.Cbrt(0.2119034982*r + 0.6806995451*g + 0.1073969566*blue)
	s := math.Cbrt(0.0883024619*r + 0.2817188376*g + 0.6299787005*blue)
	return 0.2104542553*l + 0.7936177850*m - 0.0040720468*s,
		1.9779984951*l - 2.4285922050*m + 0.4505937099*s,
		0.0259040371*l + 0.7827717662*m - 0.8086757660*s
}

func fromOKLab(lightness, a, b float64) rgb {
	cube := func(value float64) float64 { return value * value * value }
	l := cube(lightness + 0.3963377774*a + 0.2158037573*b)
	m := cube(lightness - 0.1055613458*a - 0.0638541728*b)
	s := cube(lightness - 0.0894841775*a - 1.2914855480*b)
	gamma := func(value float64) float64 {
		value = min(1, max(0, value))
		if value <= 0.0031308 {
			return value * 12.92
		}
		return 1.055*math.Pow(value, 1/2.4) - 0.055
	}
	return rgb{
		gamma(4.0767416621*l - 3.3077115913*m + 0.2309699292*s),
		gamma(-1.2684380046*l + 2.6097574011*m - 0.3413193965*s),
		gamma(-0.0041960863*l - 0.7034186147*m + 1.7076147010*s),
	}
}

// neutral colors are paper and ink. They do not identify a brand by themselves.
func (color rgb) neutral() bool {
	lightness, a, b := color.oklab()
	return math.Hypot(a, b) < 0.045 || lightness < 0.16 || lightness > 0.985
}

func (color rgb) distance(other rgb) float64 {
	l1, a1, b1 := color.oklab()
	l2, a2, b2 := other.oklab()
	return math.Sqrt((l1-l2)*(l1-l2) + (a1-a2)*(a1-a2) + (b1-b2)*(b1-b2))
}

var (
	hexColor      = regexp.MustCompile(`(?i)#([0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b`)
	colorFunction = regexp.MustCompile(`(?i)\b(rgba?|hsla?|oklch|oklab)\(([^()]{1,120})\)`)
	colorNumber   = regexp.MustCompile(`(?i)[-+]?(?:\d+\.?\d*|\.\d+)(?:%|deg|turn|rad)?`)
	namedColor    = regexp.MustCompile(`(?i)^(tomato|coral|crimson|gold|orange|orangered|teal|navy|indigo|purple|rebeccapurple|royalblue|seagreen|hotpink|salmon|firebrick|darkorange|dodgerblue|slateblue|red|green|blue)$`)
	namedColors   = map[string]string{
		"tomato": "#ff6347", "coral": "#ff7f50", "crimson": "#dc143c", "gold": "#ffd700", "orange": "#ffa500",
		"orangered": "#ff4500", "teal": "#008080", "navy": "#000080", "indigo": "#4b0082", "purple": "#800080",
		"rebeccapurple": "#663399", "royalblue": "#4169e1", "seagreen": "#2e8b57", "hotpink": "#ff69b4",
		"salmon": "#fa8072", "firebrick": "#b22222", "darkorange": "#ff8c00", "dodgerblue": "#1e90ff",
		"slateblue": "#6a5acd", "red": "#ff0000", "green": "#008000", "blue": "#0000ff",
	}
)

// parseColor reads the first opaque color in a resolved CSS value.
func parseColor(value string) (rgb, bool) {
	value = strings.TrimSpace(value)
	if strings.Contains(strings.ToLower(value), "gradient(") || strings.Contains(strings.ToLower(value), "url(") {
		return rgb{}, false
	}
	if named := namedColor.FindString(value); named != "" {
		value = namedColors[strings.ToLower(named)]
	}
	if match := hexColor.FindStringSubmatch(value); match != nil {
		return parseHex(match[1])
	}
	match := colorFunction.FindStringSubmatch(value)
	if match == nil {
		return rgb{}, false
	}
	return parseColorFunction(strings.ToLower(match[1]), colorNumber.FindAllString(match[2], 5))
}

func parseHex(digits string) (rgb, bool) {
	if len(digits) <= 4 {
		var wide strings.Builder
		for _, digit := range digits {
			wide.WriteRune(digit)
			wide.WriteRune(digit)
		}
		digits = wide.String()
	}
	parsed, err := strconv.ParseUint(digits, 16, 64)
	if err != nil {
		return rgb{}, false
	}
	if len(digits) == 8 {
		if parsed&0xff < 128 {
			return rgb{}, false
		}
		parsed >>= 8
	}
	return rgb{float64(parsed>>16&0xff) / 255, float64(parsed>>8&0xff) / 255, float64(parsed&0xff) / 255}, true
}

func parseColorFunction(name string, parts []string) (rgb, bool) {
	if len(parts) < 3 {
		return rgb{}, false
	}
	number := func(part string, percentOf float64) float64 {
		percent := strings.HasSuffix(part, "%")
		parsed, _ := strconv.ParseFloat(strings.TrimRight(part, "%degtrunaDEGTRUNA"), 64)
		if percent {
			return parsed / 100 * percentOf
		}
		return parsed
	}
	if len(parts) > 3 && number(parts[3], 1) < 0.5 {
		return rgb{}, false
	}
	switch name {
	case "rgb", "rgba":
		return rgb{number(parts[0], 255) / 255, number(parts[1], 255) / 255, number(parts[2], 255) / 255}, true
	case "hsl", "hsla":
		return fromHSL(number(parts[0], 360), number(parts[1], 100)/100, number(parts[2], 100)/100), true
	case "oklch":
		hue := number(parts[2], 360) * math.Pi / 180
		chroma := number(parts[1], 0.4)
		return fromOKLab(number(parts[0], 1), chroma*math.Cos(hue), chroma*math.Sin(hue)), true
	default:
		return fromOKLab(number(parts[0], 1), number(parts[1], 0.4), number(parts[2], 0.4)), true
	}
}

func fromHSL(hue, saturation, lightness float64) rgb {
	hue = math.Mod(math.Mod(hue, 360)+360, 360)
	channel := func(offset float64) float64 {
		k := math.Mod(offset+hue/30, 12)
		return lightness - saturation*min(lightness, 1-lightness)*max(-1, min(k-3, 9-k, 1))
	}
	return rgb{channel(0), channel(8), channel(4)}
}
