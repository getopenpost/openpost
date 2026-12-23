import type {
  ThemeColorTokens,
  ThemeScheme,
  ThemeSchemeManifest,
  ThemeStyleId,
  ThemeToneId,
} from "../contracts.js";
import { BUILT_IN_COLORS, DEFAULT_THEME_COLOR } from "./colors.js";
import {
  colors,
  familyTypography,
  scheme,
  type SchemeOptions,
  type TypographyOverrides,
} from "./shared.js";
import { bundledThemeFont } from "../bundled-fonts.js";

/**
 * A built-in style owns structure: neutrals, type, spacing, shape, elevation,
 * and component recipes. Accent tokens come from a built-in colour, so every
 * style can wear every colour.
 */
export interface BuiltInStyle {
  id: ThemeStyleId;
  name: string;
  description: string;
  /** The style's own background tone, when its background is tinted. */
  tone?: ThemeToneId;
  schemes: Record<ThemeScheme, ThemeSchemeManifest>;
  /** The other tones it can wear, as the colour tokens that differ from its own. */
  tones: BuiltInStyleTone[];
}

export interface BuiltInStyleTone {
  id: ThemeToneId;
  name: string;
  schemes: Record<ThemeScheme, Partial<ThemeColorTokens>>;
}

/**
 * Background tones for tinted styles. A tone swaps the hue and chroma of the
 * style's neutrals and keeps its lightness, so paper, surfaces, and borders
 * keep their contrast.
 */
export const BUILT_IN_TONES: readonly {
  id: ThemeToneId;
  name: string;
  hue: number;
  chroma: number;
}[] = [
  { id: "warm", name: "Warm", hue: 70, chroma: 0.006 },
  { id: "gray", name: "Gray", hue: 0, chroma: 0 },
  { id: "slate", name: "Slate", hue: 255, chroma: 0.008 },
];

export interface ThemeNeutrals {
  hue: number;
  chroma: number;
  /** Light canvas lightness. Cards sit on white unless `surface` says otherwise. */
  canvas: number;
  /** Light card and field lightness. Below the canvas, hover fills step down from it. */
  surface?: number;
  /** Lightness of hairlines and field borders in light and dark schemes. */
  border?: { light: [number, number]; dark: [number, number] };
  darkCanvas?: number;
}

type Structure = Omit<SchemeOptions, "colors">;

function round(value: number) {
  return Number(value.toFixed(3));
}

function ok(lightness: number, chroma: number, hue: number) {
  return `oklch(${round(lightness)} ${round(chroma)} ${hue})`;
}

/**
 * Every colour token a style derives from its neutrals, with the default
 * colour's accent laid over them. Custom themes recompute these when their
 * background changes and then lay their own accent on top.
 */
export function neutralColors(neutrals: ThemeNeutrals, appearance: ThemeScheme): ThemeColorTokens {
  const dark = appearance === "dark";
  const { hue: nh } = neutrals;
  // Dark neutrals amplify chroma, so warm papers stay near-neutral after dark.
  const nc = dark ? Math.min(neutrals.chroma, 0.004) : neutrals.chroma;
  const darkCanvas = neutrals.darkCanvas ?? 0.16;
  const [borderLight, fieldLight] = neutrals.border?.light ?? [0.905, 0.82];
  const [borderDark, fieldDark] = neutrals.border?.dark ?? [0.28, 0.38];

  const canvas = dark ? ok(darkCanvas, nc * 2.5, nh) : ok(neutrals.canvas, nc, nh);
  const surface = dark
    ? ok(darkCanvas + 0.035, nc * 3, nh)
    : neutrals.surface
      ? ok(neutrals.surface, nc, nh)
      : "oklch(1 0 0)";
  const raised = dark ? ok(darkCanvas + 0.065, nc * 3, nh) : surface;
  // Quiet fills and hover tints step down from paper. After dark there is no room below the
  // canvas, so they step up instead, far enough to show on cards and dialogs too.
  const sunken = dark
    ? ok(darkCanvas + 0.09, nc * 3, nh)
    : ok(Math.min(neutrals.canvas, neutrals.surface ?? 1) - 0.03, nc * 1.5, nh);
  const ink = dark ? ok(0.94, nc, nh) : ok(0.2, nc * 4, nh);
  const mutedInk = dark ? ok(0.72, nc * 2.5, nh) : ok(0.5, nc * 5, nh);
  const border = dark ? ok(borderDark, nc * 3.5, nh) : ok(borderLight, nc * 2, nh);
  const fieldBorder = dark ? ok(fieldDark, nc * 3.5, nh) : ok(fieldLight, nc * 2.5, nh);
  const primary = dark ? ok(0.9, nc * 1.5, nh) : ok(0.24, nc * 5, nh);
  const danger = dark ? "oklch(0.66 0.19 25)" : "oklch(0.53 0.19 25)";
  const accent = BUILT_IN_COLORS.find((color) => color.id === DEFAULT_THEME_COLOR)!.schemes[
    appearance
  ];

  return colors({
    ...accent,
    canvas,
    ink,
    surface,
    surfaceRaised: raised,
    surfaceSunken: sunken,
    mutedInk,
    border,
    input: fieldBorder,
    fieldBorder,
    // The ring stays charcoal so it never blends into the focal fill it surrounds.
    focus: accent.focus ?? ink,
    selectionInk: ink,
    workspaceInk: ink,
    actionPrimary: primary,
    actionPrimaryInk: dark ? ok(0.16, nc * 3, nh) : ok(0.985, nc, nh),
    actionPrimaryHover: dark ? ok(0.94, nc, nh) : ok(0.2, nc * 4, nh),
    actionPrimaryActive: dark ? ok(0.97, nc, nh) : ok(0.16, nc * 4, nh),
    actionOrdinary: surface,
    actionOrdinaryInk: ink,
    actionOrdinaryBorder: fieldBorder,
    actionOrdinaryHover: dark ? raised : sunken,
    actionOrdinaryActive: dark
      ? ok(darkCanvas + 0.1, nc * 3, nh)
      : ok(Math.min(neutrals.canvas, neutrals.surface ?? 1) - 0.065, nc * 2, nh),
    danger,
    dangerInk: dark ? "oklch(0.12 0.01 50)" : "oklch(0.99 0 0)",
    actionDestructive: `color-mix(in oklch, ${danger} ${dark ? 16 : 12}%, transparent)`,
    actionDestructiveHover: `color-mix(in oklch, ${danger} ${dark ? 21 : 20}%, transparent)`,
    actionDestructiveActive: `color-mix(in oklch, ${danger} ${dark ? 26 : 28}%, transparent)`,
    actionDestructiveInk: dark ? "oklch(0.83 0.12 25)" : "oklch(0.43 0.18 25)",
    success: dark ? "oklch(0.27 0.05 155)" : "oklch(0.95 0.03 155)",
    successInk: dark ? "oklch(0.82 0.11 155)" : "oklch(0.37 0.09 155)",
    warning: dark ? "oklch(0.28 0.05 85)" : "oklch(0.96 0.04 85)",
    warningInk: dark ? "oklch(0.86 0.11 85)" : "oklch(0.42 0.09 75)",
    info: dark ? "oklch(0.27 0.05 255)" : "oklch(0.95 0.025 255)",
    infoInk: dark ? "oklch(0.83 0.1 255)" : "oklch(0.42 0.13 255)",
    sidebar: dark
      ? ok(darkCanvas - 0.025, nc * 2.5, nh)
      : ok(Math.min(neutrals.canvas, 0.975), nc * 1.5, nh),
    sidebarInk: ink,
    navigationHover: dark
      ? ok(darkCanvas + 0.06, nc * 3, nh)
      : ok(Math.min(neutrals.canvas, 0.975) - 0.035, nc * 2, nh),
  });
}

function styleScheme(
  neutrals: ThemeNeutrals,
  structure: Structure,
  appearance: ThemeScheme,
): ThemeSchemeManifest {
  return scheme({ ...structure, colors: neutralColors(neutrals, appearance) }, appearance);
}

const styleNeutrals = new Map<ThemeStyleId, ThemeNeutrals>();

/** The neutrals a built-in style derives its canvas, surfaces, and ink from. */
export function builtInStyleNeutrals(id: ThemeStyleId): ThemeNeutrals | undefined {
  const neutrals = styleNeutrals.get(id);
  return neutrals ? { ...neutrals } : undefined;
}

function styleTones(
  neutrals: ThemeNeutrals,
  own: ThemeToneId,
  schemes: Record<ThemeScheme, ThemeSchemeManifest>,
): BuiltInStyleTone[] {
  const differing = (tone: ThemeNeutrals, appearance: ThemeScheme) => {
    const base = schemes[appearance].colors;
    return Object.fromEntries(
      Object.entries(neutralColors(tone, appearance)).filter(
        ([key, value]) => base[key as keyof ThemeColorTokens] !== value,
      ),
    ) as Partial<ThemeColorTokens>;
  };
  return BUILT_IN_TONES.filter((tone) => tone.id !== own).map(({ id, name, hue, chroma }) => {
    const tone = { ...neutrals, hue, chroma };
    return {
      id,
      name,
      schemes: { light: differing(tone, "light"), dark: differing(tone, "dark") },
    };
  });
}

function style(
  id: ThemeStyleId,
  name: string,
  description: string,
  neutrals: ThemeNeutrals,
  structure: (appearance: ThemeScheme) => Structure,
  tone?: ThemeToneId,
): BuiltInStyle {
  styleNeutrals.set(id, neutrals);
  const schemes = {
    light: styleScheme(neutrals, structure("light"), "light"),
    dark: styleScheme(neutrals, structure("dark"), "dark"),
  };
  return {
    id,
    name,
    description,
    ...(tone ? { tone } : {}),
    schemes,
    tones: tone ? styleTones(neutrals, tone, schemes) : [],
  };
}

function serifHeadings(): TypographyOverrides {
  const serif = bundledThemeFont("source-serif-4");
  const sans = bundledThemeFont("inter");
  const body = { family: sans.family, fallbacks: sans.fallbacks };
  return {
    display: { family: serif.family, fallbacks: serif.fallbacks, weight: 600, tracking: "-0.02em" },
    title: { family: serif.family, fallbacks: serif.fallbacks, weight: 600, tracking: "-0.01em" },
    body,
    label: body,
    metadata: body,
  };
}

function monoMetadata(): TypographyOverrides {
  const mono = bundledThemeFont("geist-mono");
  return {
    ...familyTypography("inter-tight", { titleTracking: "-0.015em" }),
    metadata: {
      family: mono.family,
      fallbacks: mono.fallbacks,
      size: "0.6875rem",
      tracking: "0.01em",
    },
  };
}

const shadow = (dark: boolean, value: string) =>
  dark ? value.replaceAll("0.2 0.02 60", "0 0 0") : value;

export const BUILT_IN_STYLES: readonly BuiltInStyle[] = [
  style(
    "dither",
    "Dithered",
    "Warm paper, charcoal ink, and a dithered texture on actions and charts.",
    { hue: 70, chroma: 0.003, canvas: 0.985 },
    () => ({
      typography: familyTypography("geist", { titleTracking: "-0.02em" }),
      spacing: { sectionGap: "1.75rem", componentGap: "0.875rem" },
      shape: {
        radius: "0.5rem",
        radiusSm: "0.375rem",
        radiusMd: "0.5rem",
        radiusLg: "0.75rem",
        radiusMedia: "0.75rem",
      },
      elevation: { card: "none", focalAction: "none" },
      shell: { contentMaxWidth: "68rem", sidebarWidth: "15rem" },
      components: {
        button: "dither",
        card: "outlined",
        navigation: "quiet",
        tabs: "underline",
        badge: "tonal",
        decoration: "dither",
      },
    }),
    "warm",
  ),
  style(
    "flat",
    "Flat",
    "Solid fills on soft grey, with no borders, shadows, or texture.",
    { hue: 255, chroma: 0.004, canvas: 0.965, border: { light: [0.92, 0.85], dark: [0.26, 0.34] } },
    () => ({
      typography: familyTypography("inter", { titleTracking: "-0.02em" }),
      spacing: { sectionGap: "1.5rem", componentGap: "0.75rem" },
      shape: {
        radius: "0.5rem",
        radiusSm: "0.375rem",
        radiusMd: "0.5rem",
        radiusLg: "0.625rem",
        radiusMedia: "0.625rem",
      },
      elevation: { card: "none", focalAction: "none" },
      shell: { contentMaxWidth: "70rem", sidebarWidth: "15rem" },
      components: {
        button: "solid",
        card: "flat",
        navigation: "tonal",
        tabs: "segmented",
        input: "filled",
        select: "filled",
        badge: "tonal",
        chip: "tonal",
        dialog: "flat",
        popover: "outlined",
        toast: "flat",
        decoration: "none",
      },
    }),
    "slate",
  ),
  style(
    "soft",
    "Soft",
    "Rounded shapes, gentle shadows, and roomy spacing.",
    { hue: 60, chroma: 0.004, canvas: 0.975, border: { light: [0.92, 0.84], dark: [0.27, 0.36] } },
    (appearance) => {
      const dark = appearance === "dark";
      return {
        typography: familyTypography("manrope", { titleWeight: 700, titleTracking: "-0.02em" }),
        spacing: {
          density: "spacious",
          controlHeight: "2.5rem",
          compactControlHeight: "2.25rem",
          sectionGap: "2rem",
          componentGap: "1rem",
        },
        shape: {
          radius: "0.875rem",
          radiusSm: "0.625rem",
          radiusMd: "0.875rem",
          radiusLg: "1.25rem",
          radiusMedia: "1.25rem",
        },
        elevation: {
          card: shadow(dark, "0 6px 20px -10px oklch(0.2 0.02 60 / 0.2)"),
          popover: shadow(dark, "0 16px 40px -16px oklch(0.2 0.02 60 / 0.3)"),
          dialog: shadow(dark, "0 28px 64px -24px oklch(0.2 0.02 60 / 0.4)"),
          focalAction: "none",
        },
        shell: { contentMaxWidth: "68rem", sidebarWidth: "16rem" },
        components: {
          button: "pill",
          card: "lifted",
          navigation: "tonal",
          tabs: "pill",
          input: "filled",
          select: "filled",
          badge: "tonal",
          chip: "tonal",
          pagination: "pill",
          decoration: "none",
        },
      };
    },
    "warm",
  ),
  style(
    "sharp",
    "Sharp",
    "Square corners, crisp hairlines, and a dense layout.",
    { hue: 0, chroma: 0, canvas: 0.99, border: { light: [0.88, 0.78], dark: [0.3, 0.42] } },
    () => ({
      typography: monoMetadata(),
      spacing: {
        density: "compact",
        controlHeight: "2.25rem",
        compactControlHeight: "2rem",
        sectionGap: "1.25rem",
        componentGap: "0.625rem",
      },
      shape: {
        radius: "0.125rem",
        radiusSm: "0.125rem",
        radiusMd: "0.125rem",
        radiusLg: "0.1875rem",
        radiusMedia: "0.1875rem",
      },
      elevation: { card: "none", focalAction: "none" },
      shell: { contentMaxWidth: "76rem", sidebarWidth: "14rem" },
      components: {
        button: "precise",
        card: "outlined",
        navigation: "outlined",
        tabs: "underline",
        badge: "outlined",
        chip: "outlined",
        dialog: "outlined",
        popover: "outlined",
        toolbar: "outlined",
        pagination: "outlined",
        decoration: "none",
      },
    }),
  ),
  style(
    "editorial",
    "Editorial",
    "Serif headings on warm cream paper, with quiet rules.",
    { hue: 85, chroma: 0.008, canvas: 0.975, surface: 0.992 },
    () => ({
      typography: serifHeadings(),
      spacing: { sectionGap: "2rem", componentGap: "0.875rem" },
      shape: {
        radius: "0.25rem",
        radiusSm: "0.1875rem",
        radiusMd: "0.25rem",
        radiusLg: "0.375rem",
        radiusMedia: "0.25rem",
      },
      elevation: { card: "none", focalAction: "none" },
      shell: { contentMaxWidth: "66rem", sidebarWidth: "15rem", canvasTreatment: "paper" },
      components: {
        button: "solid",
        link: "subtle",
        card: "outlined",
        navigation: "quiet",
        tabs: "underline",
        badge: "outlined",
        chip: "outlined",
        decoration: "editorial",
      },
    }),
    "warm",
  ),
];

export const DEFAULT_THEME_STYLE: ThemeStyleId = "dither";
