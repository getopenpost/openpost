import { convert } from "@asamuzakjp/css-color";
import { BUNDLED_THEME_FONTS, BUNDLED_THEME_FONT_IDS } from "./bundled-fonts.js";
import { THEME_COLOR_OVERLAY_KEYS } from "./builtins/colors.js";
import {
  BUILT_IN_STYLES,
  builtInStyleNeutrals,
  neutralColors,
  type ThemeNeutrals,
} from "./builtins/styles.js";
import type {
  ThemeColorTokens,
  ThemeCornerTokens,
  ThemeDensity,
  ThemeManifest,
  ThemeScheme,
  ThemeSchemeManifest,
  ThemeSpacingTokens,
  ThemeStyleId,
  ThemeTypographyRole,
  ThemeTypographyRoleTokens,
} from "./contracts.js";
import { oklch, toOklch, type Oklch } from "./oklch.js";
import { isSafeThemeSchemeManifestValues, themeColorContrastRatio } from "./validation.js";

/**
 * Brand-level theme building. Each operation rewrites one slice of every
 * scheme in a theme (accent, background, type, corners, density, or the whole
 * style) from a few choices, then checks the result against the same
 * validation the server applies. Fine-grained token editing stays available on
 * top of whatever these produce.
 */

export const THEME_BACKGROUND_IDS = [
  "white",
  "soft-white",
  "grey",
  "warm",
  "cream",
  "cool",
] as const;
export type ThemeBackgroundId = (typeof THEME_BACKGROUND_IDS)[number];

// Pure white pages get softly tinted cards so flat and outlined cards still read as objects.
export const THEME_BACKGROUNDS: Record<ThemeBackgroundId, ThemeNeutrals> = {
  white: { hue: 0, chroma: 0, canvas: 1, surface: 0.972 },
  "soft-white": { hue: 70, chroma: 0.003, canvas: 0.985 },
  grey: { hue: 255, chroma: 0.004, canvas: 0.965 },
  warm: { hue: 60, chroma: 0.006, canvas: 0.975 },
  cream: { hue: 85, chroma: 0.012, canvas: 0.972, surface: 0.992 },
  cool: { hue: 250, chroma: 0.012, canvas: 0.972 },
};

export const THEME_CORNER_IDS = ["square", "subtle", "rounded", "round"] as const;
export type ThemeCornerId = (typeof THEME_CORNER_IDS)[number];

const CORNERS: Record<
  ThemeCornerId,
  Pick<ThemeCornerTokens, "radius" | "radiusSm" | "radiusMd" | "radiusLg" | "radiusMedia">
> = {
  square: {
    radius: "0.125rem",
    radiusSm: "0.125rem",
    radiusMd: "0.125rem",
    radiusLg: "0.1875rem",
    radiusMedia: "0.1875rem",
  },
  subtle: {
    radius: "0.25rem",
    radiusSm: "0.1875rem",
    radiusMd: "0.25rem",
    radiusLg: "0.375rem",
    radiusMedia: "0.375rem",
  },
  rounded: {
    radius: "0.5rem",
    radiusSm: "0.375rem",
    radiusMd: "0.5rem",
    radiusLg: "0.75rem",
    radiusMedia: "0.75rem",
  },
  round: {
    radius: "0.875rem",
    radiusSm: "0.625rem",
    radiusMd: "0.875rem",
    radiusLg: "1.25rem",
    radiusMedia: "1.25rem",
  },
};

const DENSITIES: Record<
  ThemeDensity,
  Omit<ThemeSpacingTokens, "base" | "touchTarget" | "pageGutter">
> = {
  compact: {
    density: "compact",
    controlHeight: "2.25rem",
    compactControlHeight: "2rem",
    sectionGap: "1.25rem",
    componentGap: "0.625rem",
  },
  comfortable: {
    density: "comfortable",
    controlHeight: "2.25rem",
    compactControlHeight: "2rem",
    sectionGap: "1.5rem",
    componentGap: "0.75rem",
  },
  spacious: {
    density: "spacious",
    controlHeight: "2.5rem",
    compactControlHeight: "2.25rem",
    sectionGap: "2rem",
    componentGap: "1rem",
  },
};

const WHITE_INK = "oklch(0.99 0 0)";
const DARK_INK = "oklch(0.15 0 0)";
// Neutral brands cannot carry links or focus on their own, so those stay a readable blue.
const NEUTRAL_LINK = { light: "oklch(0.5 0.17 255)", dark: "oklch(0.74 0.13 255)" };
const NEUTRAL_CHART_HUES = [255, 45, 155, 305, 85] as const;
const NEUTRAL_CHROMA = 0.03;

const ACCENT_KEYS = [
  ...THEME_COLOR_OVERLAY_KEYS,
  "focus",
] as const satisfies readonly (keyof ThemeColorTokens)[];

function round(value: number) {
  return Number(value.toFixed(3));
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

/** The hex value of any CSS colour the theme stores, or undefined when it cannot be read. */
export function themeColorHex(color: string): string | undefined {
  try {
    return convert.colorToHex(color) ?? undefined;
  } catch {
    return undefined;
  }
}

function contrast(foreground: string, background: string) {
  return themeColorContrastRatio(foreground, background, background) ?? 0;
}

function readableInk(fill: string) {
  return contrast(WHITE_INK, fill) >= contrast(DARK_INK, fill) ? WHITE_INK : DARK_INK;
}

function chartHues(accent: Oklch) {
  if (accent.c < NEUTRAL_CHROMA) return NEUTRAL_CHART_HUES;
  return [0, 180, 110, 250, 40].map((offset) => accent.h + offset);
}

/**
 * The accent tokens for one scheme. `focalLightness` is where the focal fill
 * sits; hover and press move away from its ink while there is room, so states
 * stay distinct and readable even for black or white brands.
 */
function accentTokens(
  accent: Oklch,
  focalLightness: number,
  appearance: ThemeScheme,
  focus: string,
) {
  const dark = appearance === "dark";
  const neutral = accent.c < NEUTRAL_CHROMA;
  const { h } = accent;
  const c = dark ? Math.min(accent.c, 0.16) : accent.c;
  const focal = oklch(focalLightness, c, h);
  const ink = readableInk(focal);
  const inkIsLight = ink === WHITE_INK;
  const roomAway = inkIsLight ? focalLightness : 1 - focalLightness;
  const direction = (inkIsLight ? -1 : 1) * (roomAway >= 0.14 ? 1 : -1);
  const tint = neutral ? 0.008 : Math.min(0.04, Math.max(0.025, accent.c * 0.25));
  const link = neutral
    ? dark
      ? NEUTRAL_LINK.dark
      : NEUTRAL_LINK.light
    : dark
      ? oklch(Math.max(focalLightness, 0.78), c * 0.85, h)
      : oklch(Math.min(focalLightness, 0.48), Math.min(c, 0.2), h);
  const linkHover = neutral
    ? link
    : dark
      ? oklch(Math.max(focalLightness, 0.78) + 0.06, c * 0.7, h)
      : oklch(Math.min(focalLightness, 0.48) - 0.08, Math.min(c, 0.2), h);
  const selection = dark ? oklch(0.3, tint * 1.4, h) : oklch(0.93, tint * 1.2, h);
  const active = dark ? oklch(0.28, tint * 1.3, h) : oklch(0.935, tint, h);
  const activeInk = dark ? oklch(0.95, tint * 0.4, h) : oklch(0.25, tint * 2, h);
  const chart = chartHues(accent).map((chartHue) => {
    const warm = ((chartHue % 360) + 360) % 360 >= 60 && ((chartHue % 360) + 360) % 360 <= 110;
    return dark
      ? oklch(warm ? 0.8 : 0.74, 0.15, chartHue)
      : oklch(warm ? 0.62 : 0.54, warm ? 0.14 : 0.16, chartHue);
  });
  const tokens: Pick<ThemeColorTokens, (typeof ACCENT_KEYS)[number]> = {
    caret: neutral ? link : focal,
    link,
    actionLink: link,
    actionLinkHover: linkHover,
    selection,
    workspace: selection,
    brand: focal,
    brandInk: ink,
    actionFocal: focal,
    actionFocalInk: ink,
    actionFocalHover: oklch(focalLightness + direction * 0.06, c * 0.96, h),
    actionFocalActive: oklch(focalLightness + direction * 0.12, c * 0.92, h),
    navigationActive: active,
    navigationActiveInk: activeInk,
    sidebarActive: active,
    sidebarActiveInk: activeInk,
    chart1: chart[0]!,
    chart2: chart[1]!,
    chart3: chart[2]!,
    chart4: chart[3]!,
    chart5: chart[4]!,
    focus,
  };
  return tokens;
}

function focusCandidates(accent: Oklch, appearance: ThemeScheme, ink: string) {
  const dark = appearance === "dark";
  const blue = dark ? NEUTRAL_LINK.dark : NEUTRAL_LINK.light;
  const opposite = dark ? oklch(0.78, 0.13, accent.h + 180) : oklch(0.5, 0.16, accent.h + 180);
  return accent.c < NEUTRAL_CHROMA ? [blue, ink, opposite] : [ink, blue, opposite];
}

function focalStart(accent: Oklch, appearance: ThemeScheme) {
  if (appearance === "light") return accent.l;
  // Dark schemes need a luminous fill: neutral brands invert, colours lift.
  if (accent.c < NEUTRAL_CHROMA) return accent.l < 0.5 ? 0.92 : Math.max(accent.l, 0.72);
  return Math.min(0.86, Math.max(accent.l, 0.72));
}

function withAccent(
  scheme: ThemeSchemeManifest,
  accent: Oklch,
  appearance: ThemeScheme,
): ThemeSchemeManifest {
  const start = focalStart(accent, appearance);
  // Walk away from the requested lightness only as far as validation needs.
  const offsets = [
    0,
    ...Array.from({ length: 24 }, (_, index) => [(index + 1) * 0.02, -(index + 1) * 0.02]).flat(),
  ];
  let fallback: ThemeSchemeManifest | undefined;
  for (const offset of offsets) {
    const lightness = start + offset;
    if (lightness < 0 || lightness > 1) continue;
    for (const focus of focusCandidates(accent, appearance, scheme.colors.ink)) {
      const next = {
        ...scheme,
        colors: { ...scheme.colors, ...accentTokens(accent, lightness, appearance, focus) },
      };
      fallback ??= next;
      if (isSafeThemeSchemeManifestValues(next)) return next;
    }
  }
  return fallback!;
}

function accentOf(scheme: ThemeSchemeManifest): Oklch | undefined {
  return toOklch(scheme.colors.actionFocal);
}

function mapSchemes(
  theme: ThemeManifest,
  update: (scheme: ThemeSchemeManifest, appearance: ThemeScheme) => ThemeSchemeManifest,
): ThemeManifest {
  const next = clone(theme);
  for (const appearance of next.supportedSchemes) {
    const scheme = next.schemes[appearance];
    if (scheme) next.schemes[appearance] = update(scheme, appearance);
  }
  return next;
}

/** The brand colour a theme was built around: its light focal fill, else its dark one. */
export function themeBrandColor(theme: ThemeManifest): string {
  const scheme = theme.schemes.light ?? theme.schemes.dark;
  return (scheme && themeColorHex(scheme.colors.actionFocal)) ?? "#000000";
}

/**
 * Lays a brand colour over every scheme. Light schemes keep the exact colour
 * when it passes contrast checks; dark schemes lift it so it stays luminous.
 */
export function applyThemeBrandColor(theme: ThemeManifest, color: string): ThemeManifest {
  const accent = toOklch(color);
  if (!accent) return clone(theme);
  return mapSchemes(theme, (scheme, appearance) => withAccent(scheme, accent, appearance));
}

function backgroundColors(
  scheme: ThemeSchemeManifest,
  neutrals: ThemeNeutrals,
  appearance: ThemeScheme,
) {
  const base = neutralColors(neutrals, appearance);
  const accent = Object.fromEntries(ACCENT_KEYS.map((key) => [key, scheme.colors[key]]));
  return { ...base, ...accent } as ThemeColorTokens;
}

/** Replaces canvas, surfaces, ink, borders and controls, keeping the brand colour. */
export function applyThemeBackground(
  theme: ThemeManifest,
  background: ThemeBackgroundId,
): ThemeManifest {
  const neutrals = THEME_BACKGROUNDS[background];
  return mapSchemes(theme, (scheme, appearance) => {
    const accent = accentOf(scheme);
    const next = { ...scheme, colors: backgroundColors(scheme, neutrals, appearance) };
    return accent ? withAccent(next, brandSource(theme, accent, appearance), appearance) : next;
  });
}

// Re-laying an accent starts from the light brand colour so dark schemes lift it the same way.
function brandSource(theme: ThemeManifest, fallback: Oklch, appearance: ThemeScheme): Oklch {
  if (appearance === "light") return fallback;
  const light = theme.schemes.light && accentOf(theme.schemes.light);
  return light ?? fallback;
}

/** Which background preset a theme's light canvas matches, if any. */
export function themeBackground(theme: ThemeManifest): ThemeBackgroundId | undefined {
  const scheme = theme.schemes.light;
  if (!scheme) return undefined;
  return THEME_BACKGROUND_IDS.find((id) => {
    const colors = neutralColors(THEME_BACKGROUNDS[id], "light");
    return colors.canvas === scheme.colors.canvas && colors.surface === scheme.colors.surface;
  });
}

/**
 * Starts the structure over from a built-in style: neutrals, type, spacing,
 * corners, elevation, motion, shell and components. The brand colour stays.
 */
export function applyThemeStyle(theme: ThemeManifest, styleId: ThemeStyleId): ThemeManifest {
  const style = BUILT_IN_STYLES.find((candidate) => candidate.id === styleId);
  if (!style) return clone(theme);
  const lightAccent = theme.schemes.light && accentOf(theme.schemes.light);
  return mapSchemes(theme, (scheme, appearance) => {
    const base = clone(style.schemes[appearance]);
    const accent = lightAccent ?? accentOf(scheme);
    return accent ? withAccent(base, accent, appearance) : base;
  });
}

/** The built-in style whose component recipes and type a theme still uses, if any. */
export function themeStyle(theme: ThemeManifest): ThemeStyleId | undefined {
  const scheme = theme.schemes.light ?? theme.schemes.dark;
  if (!scheme) return undefined;
  const appearance: ThemeScheme = theme.schemes.light ? "light" : "dark";
  return BUILT_IN_STYLES.find((style) => {
    const base = style.schemes[appearance];
    return (
      JSON.stringify(base.components) === JSON.stringify(scheme.components) &&
      JSON.stringify(base.elevation) === JSON.stringify(scheme.elevation)
    );
  })?.id;
}

export interface ThemeFontChoice {
  family: string;
  fallbacks: string[];
}

function fontChoice(theme: ThemeManifest, family: string): ThemeFontChoice {
  const bundled = BUNDLED_THEME_FONT_IDS.map((id) => BUNDLED_THEME_FONTS[id]).find(
    (font) => font.family === family,
  );
  if (bundled) return { family, fallbacks: [...bundled.fallbacks] };
  const uploaded = theme.fonts.find((font) => font.family === family);
  return {
    family,
    fallbacks: uploaded
      ? ["system-ui", "-apple-system", "sans-serif"]
      : ["system-ui", "sans-serif"],
  };
}

/** The weights a font can be drawn in. Any other weight makes a theme fall back to the default. */
export function themeFontWeights(theme: ThemeManifest, family: string): number[] {
  const bundled = BUNDLED_THEME_FONT_IDS.map((id) => BUNDLED_THEME_FONTS[id]).find(
    (font) => font.family === family,
  );
  if (bundled) return [...bundled.weights];
  return theme.fonts
    .filter((font) => font.family === family && font.style === "normal")
    .map((font) => font.weight)
    .sort((first, second) => first - second);
}

function nearestWeight(theme: ThemeManifest, family: string, weight: number) {
  return themeFontWeights(theme, family).reduce(
    (best, candidate) =>
      Math.abs(candidate - weight) < Math.abs(best - weight) ? candidate : best,
    Number.POSITIVE_INFINITY,
  );
}

function inFamily(
  theme: ThemeManifest,
  role: ThemeTypographyRoleTokens,
  family: string,
): ThemeTypographyRoleTokens {
  const weight = nearestWeight(theme, family, role.weight);
  return {
    ...role,
    ...fontChoice(theme, family),
    weight: Number.isFinite(weight) ? weight : role.weight,
  };
}

/** Sets the face of one kind of text, at the nearest weight the face has. */
export function applyThemeTextFont(
  theme: ThemeManifest,
  role: ThemeTypographyRole,
  family: string,
): ThemeManifest {
  return mapSchemes(theme, (scheme) => ({
    ...scheme,
    typography: { ...scheme.typography, [role]: inFamily(theme, scheme.typography[role], family) },
  }));
}

/** Sets the heading face (display and title) and the text face (body, labels, metadata). */
export function applyThemeFonts(
  theme: ThemeManifest,
  fonts: { heading?: string; body?: string },
): ThemeManifest {
  return mapSchemes(theme, (scheme) => {
    const typography = clone(scheme.typography);
    const roles = [
      ...(fonts.heading
        ? (["display", "title"] as const).map((role) => [role, fonts.heading!] as const)
        : []),
      ...(fonts.body
        ? (["body", "label", "metadata"] as const).map((role) => [role, fonts.body!] as const)
        : []),
    ];
    for (const [role, family] of roles) {
      typography[role] = inFamily(theme, typography[role], family);
    }
    return { ...scheme, typography };
  });
}

export function themeFonts(theme: ThemeManifest): { heading: string; body: string } {
  const scheme = theme.schemes.light ?? theme.schemes.dark;
  return {
    heading: scheme?.typography.title.family ?? "",
    body: scheme?.typography.body.family ?? "",
  };
}

export function applyThemeCorners(theme: ThemeManifest, corners: ThemeCornerId): ThemeManifest {
  return mapSchemes(theme, (scheme) => ({
    ...scheme,
    shape: { ...scheme.shape, ...CORNERS[corners] },
  }));
}

export function themeCorners(theme: ThemeManifest): ThemeCornerId | undefined {
  const shape = (theme.schemes.light ?? theme.schemes.dark)?.shape;
  return THEME_CORNER_IDS.find((id) => shape?.radiusMd === CORNERS[id].radiusMd);
}

export function applyThemeDensity(theme: ThemeManifest, density: ThemeDensity): ThemeManifest {
  return mapSchemes(theme, (scheme) => ({
    ...scheme,
    spacing: { ...scheme.spacing, ...DENSITIES[density] },
  }));
}

export function themeDensity(theme: ThemeManifest): ThemeDensity {
  return (theme.schemes.light ?? theme.schemes.dark)?.spacing.density ?? "comfortable";
}

function inferredNeutrals(scheme: ThemeSchemeManifest): ThemeNeutrals {
  const canvas = toOklch(scheme.colors.canvas);
  const surface = toOklch(scheme.colors.surface);
  if (!canvas) return THEME_BACKGROUNDS["soft-white"];
  return {
    hue: canvas.h,
    chroma: canvas.c,
    canvas: round(canvas.l),
    ...(surface && Math.abs(surface.l - 1) > 0.002 ? { surface: round(surface.l) } : {}),
  };
}

/**
 * Adds or removes light and dark support. A new scheme mirrors the other one's
 * structure and derives its colours from the same background and brand colour.
 */
export function applyThemeSchemes(
  theme: ThemeManifest,
  schemes: readonly ThemeScheme[],
): ThemeManifest {
  const wanted = (["light", "dark"] as const).filter((appearance) => schemes.includes(appearance));
  if (wanted.length === 0) return clone(theme);
  const next = clone(theme);
  for (const appearance of wanted) {
    if (next.schemes[appearance]) continue;
    const other: ThemeScheme = appearance === "light" ? "dark" : "light";
    const source = next.schemes[other];
    if (!source) continue;
    const background = themeBackground(next);
    const style = themeStyle(next);
    const neutrals = background
      ? THEME_BACKGROUNDS[background]
      : ((style && builtInStyleNeutrals(style)) ?? inferredNeutrals(source));
    const accent = accentOf(next.schemes.light ?? source);
    const structure = clone(source);
    const colors = { ...neutralColors(neutrals, appearance) };
    const created = {
      ...structure,
      colors,
      protectedEditor: clone(BUILT_IN_STYLES[0]!.schemes[appearance].protectedEditor),
    };
    next.schemes[appearance] = accent ? withAccent(created, accent, appearance) : created;
  }
  for (const appearance of ["light", "dark"] as const) {
    if (!wanted.includes(appearance)) delete next.schemes[appearance];
  }
  next.supportedSchemes = wanted.filter((appearance) => next.schemes[appearance]);
  return next;
}

/** Whether every scheme in a theme passes the checks the server applies before publishing. */
export function themeSchemeIsReadable(scheme: ThemeSchemeManifest): boolean {
  return isSafeThemeSchemeManifestValues(scheme);
}

/** How the brand colour reads on its focal fill, for the editor's contrast readout. */
export function themeFocalContrast(scheme: ThemeSchemeManifest): number {
  return contrast(scheme.colors.actionFocalInk, scheme.colors.actionFocal);
}
