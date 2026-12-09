package themes

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"fmt"
	"io"
	"strconv"
	"strings"
	"sync"
)

// builtins.v1.json is the code-owned contract shared with the web runtime. It
// holds each built-in style and each built-in colour; a built-in theme is a
// style with one colour's accent tokens laid over it, identified as
// "<style>-<color>". A tinted style also lists its other background tones;
// each one is laid under the colour and identified as "<style>-<color>-<tone>",
// so the style's own tone keeps the plain id. Composing at load keeps the fixture small while every
// combination is validated before it can be served.
//
//go:embed builtins.v1.json
var builtInFixture []byte

// DefaultBuiltInID is the default and fallback theme.
const DefaultBuiltInID = "dither-orange"

type builtInStyle struct {
	ID          string        `json:"id"`
	Name        string        `json:"name"`
	Description string        `json:"description"`
	Tone        string        `json:"tone,omitempty"`
	Schemes     ThemeSchemes  `json:"schemes"`
	Tones       []builtInTone `json:"tones"`
}

// builtInColorOverlay holds colour tokens laid over a style's own, per scheme.
type builtInColorOverlay struct {
	Light json.RawMessage `json:"light"`
	Dark  json.RawMessage `json:"dark"`
}

type builtInColor struct {
	ID      string              `json:"id"`
	Name    string              `json:"name"`
	Schemes builtInColorOverlay `json:"schemes"`
}

type builtInTone struct {
	ID      string              `json:"id"`
	Name    string              `json:"name"`
	Schemes builtInColorOverlay `json:"schemes"`
}

type builtInCatalogFixture struct {
	Revision string         `json:"revision"`
	Styles   []builtInStyle `json:"styles"`
	Colors   []builtInColor `json:"colors"`
}

type builtInCatalogData struct {
	order    []string
	families map[string]json.RawMessage
}

func builtInVersion(family BuiltInFamily) int {
	value, ok := strings.CutPrefix(family.Revision, "builtin-v")
	version, err := strconv.Atoi(value)
	if !ok || err != nil || version < 1 {
		panic(fmt.Sprintf("built-in theme %q has invalid revision %q", family.ID, family.Revision))
	}
	return version
}

func builtInReference(family BuiltInFamily) ThemeReference {
	return ThemeReference{Kind: ReferenceBuiltIn, ID: family.ID, Version: builtInVersion(family)}
}

// Retain validated JSON rather than shared manifests. Decoding only the requested
// family gives each caller independent nested slices and scheme pointers.
var builtInCatalog = sync.OnceValue(loadBuiltInCatalog)

func loadBuiltInCatalog() builtInCatalogData {
	fixture := decodeBuiltInFixture()
	catalog := builtInCatalogData{families: make(map[string]json.RawMessage, len(fixture.Styles)*len(fixture.Colors))}
	for _, style := range fixture.Styles {
		tones := builtInStyleTones(style)
		for _, color := range fixture.Colors {
			for _, tone := range tones {
				id, encoded := encodeBuiltIn(fixture.Revision, style, color, tone)
				if _, exists := catalog.families[id]; exists {
					panic(fmt.Sprintf("decode built-in theme fixture: duplicate id %q", id))
				}
				catalog.order = append(catalog.order, id)
				catalog.families[id] = encoded
			}
		}
	}
	if _, ok := catalog.families[DefaultBuiltInID]; !ok {
		panic(fmt.Sprintf("decode built-in theme fixture: missing default %q", DefaultBuiltInID))
	}
	return catalog
}

func decodeBuiltInFixture() builtInCatalogFixture {
	decoder := json.NewDecoder(bytes.NewReader(builtInFixture))
	decoder.DisallowUnknownFields()
	var fixture builtInCatalogFixture
	if err := decoder.Decode(&fixture); err != nil {
		panic(fmt.Sprintf("decode built-in theme fixture: %v", err))
	}
	if err := decoder.Decode(&struct{}{}); err != io.EOF {
		panic("decode built-in theme fixture: expected exactly one JSON object")
	}
	if len(fixture.Styles) == 0 || len(fixture.Colors) == 0 {
		panic("decode built-in theme fixture: expected styles and colors")
	}
	return fixture
}

// builtInStyleTones lists a style's tones. nil is the style's own tone, which
// keeps the plain "<style>-<color>" id.
func builtInStyleTones(style builtInStyle) []*builtInTone {
	tones := make([]*builtInTone, 1, 1+len(style.Tones))
	for index, tone := range style.Tones {
		if style.Tone == "" || tone.ID == "" || tone.ID == style.Tone {
			panic(fmt.Sprintf("decode built-in theme fixture: style %q has invalid tone %q", style.ID, tone.ID))
		}
		tones = append(tones, &style.Tones[index])
	}
	return tones
}

func encodeBuiltIn(revision string, style builtInStyle, color builtInColor, tone *builtInTone) (string, json.RawMessage) {
	candidate, err := composeBuiltIn(revision, style, color, tone)
	if err != nil {
		panic(fmt.Sprintf("compose built-in theme %s-%s: %v", style.ID, color.ID, err))
	}
	normalized, err := NormalizeManifest(candidate)
	if err != nil {
		panic(fmt.Sprintf("validate built-in theme %q: %v", candidate.ID, err))
	}
	builtInVersion(normalized)
	encoded, err := json.Marshal(normalized)
	if err != nil {
		panic(fmt.Sprintf("encode built-in theme %q: %v", normalized.ID, err))
	}
	return normalized.ID, encoded
}

func (overlay builtInColorOverlay) For(scheme ColorScheme) json.RawMessage {
	if scheme == SchemeDark {
		return overlay.Dark
	}
	return overlay.Light
}

// composeBuiltIn mirrors composeBuiltInTheme in packages/ui: a tone's tokens
// replace the style's, the colour's tokens replace those, and every other
// token stays the style's own. A nil tone is the style's own tone.
func composeBuiltIn(revision string, style builtInStyle, color builtInColor, tone *builtInTone) (ThemeManifest, error) {
	id, name := style.ID+"-"+color.ID, style.Name+" · "+color.Name
	overlays := []builtInColorOverlay{color.Schemes}
	if tone != nil {
		id, name = id+"-"+tone.ID, name+" · "+tone.Name
		overlays = []builtInColorOverlay{tone.Schemes, color.Schemes}
	}
	schemes := ThemeSchemes{}
	for _, scheme := range []ColorScheme{SchemeLight, SchemeDark} {
		base := style.Schemes.For(scheme)
		if base == nil {
			return ThemeManifest{}, fmt.Errorf("missing %s scheme", scheme)
		}
		composed := *base
		for _, overlay := range overlays {
			tokens := overlay.For(scheme)
			if len(tokens) == 0 {
				return ThemeManifest{}, fmt.Errorf("missing %s scheme", scheme)
			}
			decoder := json.NewDecoder(bytes.NewReader(tokens))
			decoder.DisallowUnknownFields()
			if err := decoder.Decode(&composed.Colors); err != nil {
				return ThemeManifest{}, fmt.Errorf("decode %s colour overlay: %w", scheme, err)
			}
		}
		if scheme == SchemeDark {
			schemes.Dark = &composed
		} else {
			schemes.Light = &composed
		}
	}
	return ThemeManifest{
		SchemaVersion:    ManifestSchemaVersion,
		ID:               id,
		Revision:         revision,
		Name:             name,
		Description:      style.Description,
		IconPack:         "lucide",
		SupportedSchemes: []ColorScheme{SchemeLight, SchemeDark},
		Schemes:          schemes,
		Fonts:            []ThemeFontFace{},
		Assets:           []ThemeAsset{},
	}, nil
}

func builtIn(id string) (BuiltInFamily, bool) {
	encoded, ok := builtInCatalog().families[id]
	if !ok {
		return BuiltInFamily{}, false
	}
	var family BuiltInFamily
	if err := json.Unmarshal(encoded, &family); err != nil {
		panic(fmt.Sprintf("decode validated built-in theme %q: %v", id, err))
	}
	return family, true
}

// BuiltIns returns fresh copies so callers cannot mutate the code-owned
// manifests used by later resolutions.
func BuiltIns() map[string]BuiltInFamily {
	order := builtInCatalog().order
	result := make(map[string]BuiltInFamily, len(order))
	for _, id := range order {
		family, _ := builtIn(id)
		result[id] = family
	}
	return result
}

// DefaultScheme returns the default theme's manifest for scheme.
func DefaultScheme(scheme ColorScheme) ThemeSchemeManifest {
	family, _ := builtIn(DefaultBuiltInID)
	manifest := family.Schemes.For(scheme)
	if manifest == nil {
		panic(fmt.Sprintf("default theme fixture does not support %q", scheme))
	}
	return *manifest
}

func protectedEditorTokens(scheme ColorScheme) ThemeProtectedEditorTokens {
	if scheme == SchemeDark {
		return ThemeProtectedEditorTokens{"oklch(0.12 0.006 55)", "oklch(0.18 0.008 55)", "oklch(0.22 0.01 55)", "oklch(0.27 0.012 55)", "oklch(0.29 0.01 55)", "oklch(0.7 0.01 75)", "oklch(0.94 0.004 85)", "oklch(0.72 0.16 45)", "oklch(0.52 0.09 45)", "oklch(0.16 0.008 55)", "oklch(0.3 0.04 250)", "oklch(0.76 0.04 245)", "oklch(0.72 0.16 45)", "oklch(0.38 0.08 45)", "oklch(0.1 0.005 55)", "oklch(0.25 0.01 55)", "oklch(0.98 0 0)", "oklch(0.72 0.16 45)", "oklch(0.8 0.03 245 / 0.72)", "oklch(0.94 0.004 85)"}
	}
	return ThemeProtectedEditorTokens{"oklch(0.965 0.004 80)", "oklch(0.985 0.003 85)", "oklch(0.925 0.006 75)", "oklch(0.89 0.008 70)", "oklch(0.82 0.008 70)", "oklch(0.43 0.015 55)", "oklch(0.2 0.01 50)", "oklch(0.55 0.155 45)", "oklch(0.47 0.11 45)", "oklch(0.93 0.005 75)", "oklch(0.62 0.08 250)", "oklch(0.3 0.05 245)", "oklch(0.55 0.155 45)", "oklch(0.86 0.045 45)", "oklch(0.9 0.006 75)", "oklch(0.72 0.01 65)", "oklch(0.2 0.01 50)", "oklch(0.55 0.155 45)", "oklch(0.43 0.08 245 / 0.72)", "oklch(0.2 0.01 50)"}
}
