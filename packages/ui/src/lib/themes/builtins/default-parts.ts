import type {
  ThemeColorId,
  ThemeColorTokens,
  ThemeScheme,
  ThemeSchemeManifest,
  ThemeStyleId,
  ThemeToneId,
} from "../contracts.js";
import { colors, familyTypography, scheme } from "./shared.js";

/**
 * A built-in colour is an accent layered over any built-in style. It owns only
 * the accent-driven tokens (focal actions, links, selection, active navigation
 * and charts); the style keeps its neutrals, type, shape and components. Every
 * colour must pass validation on every style, so overlays never depend on the
 * style they land on.
 */
export const THEME_COLOR_OVERLAY_KEYS = [
  "caret",
  "link",
  "actionLink",
  "actionLinkHover",
  "selection",
  "workspace",
  "brand",
  "brandInk",
  "actionFocal",
  "actionFocalInk",
  "actionFocalHover",
  "actionFocalActive",
  "navigationActive",
  "navigationActiveInk",
  "sidebarActive",
  "sidebarActiveInk",
  "chart1",
  "chart2",
  "chart3",
  "chart4",
  "chart5",
] as const satisfies readonly (keyof ThemeColorTokens)[];

export type ThemeColorOverlay = Pick<ThemeColorTokens, (typeof THEME_COLOR_OVERLAY_KEYS)[number]> &
  Partial<Pick<ThemeColorTokens, "focus">>;

export interface BuiltInColor {
  id: ThemeColorId;
  name: string;
  schemes: Record<ThemeScheme, ThemeColorOverlay>;
}

export interface ColorSpec {
  hue: number;
  /** Lightness and chroma of the focal fill in light and dark schemes. */
  focal: { light: [number, number]; dark: [number, number] };
  /** Chroma of the selection and active-navigation tint. */
  tint: number;
  /** Link colour when the focal fill is too quiet to read as a link. */
  link?: { light: string; dark: string };
  /** Focus ring when the focal fill sits too close to the charcoal ink. */
  focus?: { light: string; dark: string };
  /** Five chart hues. The first carries the accent. */
  chartHues: readonly [number, number, number, number, number];
}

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

function round(value: number) {
  return Number(value.toFixed(3));
}

function ok(lightness: number, chroma: number, hue: number) {
  return `oklch(${round(lightness)} ${round(chroma)} ${hue})`;
}

function overlay(spec: ColorSpec, appearance: ThemeScheme): ThemeColorOverlay {
  const dark = appearance === "dark";
  const { hue, tint } = spec;
  const [l, c] = dark ? spec.focal.dark : spec.focal.light;
  const focal = ok(l, c, hue);
  const focalInk = dark ? "oklch(0.15 0 0)" : "oklch(0.99 0 0)";
  const link = spec.link
    ? dark
      ? spec.link.dark
      : spec.link.light
    : dark
      ? ok(Math.max(l, 0.78), c * 0.85, hue)
      : ok(0.48, c, hue);
  const linkHover = spec.link
    ? link
    : dark
      ? ok(Math.max(l, 0.78) + 0.06, c * 0.7, hue)
      : ok(0.4, c, hue);
  const selection = dark ? ok(0.3, tint * 1.4, hue) : ok(0.93, tint * 1.2, hue);
  const active = dark ? ok(0.28, tint * 1.3, hue) : ok(0.935, tint, hue);
  const activeInk = dark ? ok(0.95, tint * 0.4, hue) : ok(0.25, tint * 2, hue);
  const chart = (index: number) => {
    const chartHue = spec.chartHues[index]!;
    // Yellows and greens read lighter, so they sit a little higher to keep their chroma.
    const warm = chartHue >= 60 && chartHue <= 110;
    return dark
      ? ok(warm ? 0.8 : 0.74, 0.15, chartHue)
      : ok(warm ? 0.62 : 0.54, warm ? 0.14 : 0.16, chartHue);
  };
  return {
    caret: focal,
    link,
    actionLink: link,
    actionLinkHover: linkHover,
    selection,
    workspace: selection,
    brand: focal,
    brandInk: focalInk,
    actionFocal: focal,
    actionFocalInk: focalInk,
    actionFocalHover: dark ? ok(l + 0.05, c * 0.92, hue) : ok(l - 0.04, c, hue),
    actionFocalActive: dark ? ok(l + 0.09, c * 0.82, hue) : ok(l - 0.08, c * 0.94, hue),
    navigationActive: active,
    navigationActiveInk: activeInk,
    sidebarActive: active,
    sidebarActiveInk: activeInk,
    chart1: chart(0),
    chart2: chart(1),
    chart3: chart(2),
    chart4: chart(3),
    chart5: chart(4),
    ...(spec.focus ? { focus: dark ? spec.focus.dark : spec.focus.light } : {}),
  };
}

export function createBuiltInColor(id: ThemeColorId, name: string, spec: ColorSpec): BuiltInColor {
  return { id, name, schemes: { light: overlay(spec, "light"), dark: overlay(spec, "dark") } };
}

export const DEFAULT_THEME_COLOR: ThemeColorId = "orange";

export const DEFAULT_COLOR: BuiltInColor = createBuiltInColor("orange", "Orange", {
  hue: 45,
  focal: { light: [0.5, 0.165], dark: [0.72, 0.155] },
  tint: 0.035,
  chartHues: [45, 255, 155, 305, 85],
});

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
  const accent = DEFAULT_COLOR.schemes[appearance];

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

export const DEFAULT_THEME_STYLE: ThemeStyleId = "dither";
export const DITHER_STYLE_NEUTRALS: ThemeNeutrals = { hue: 70, chroma: 0.003, canvas: 0.985 };

function ditherScheme(appearance: ThemeScheme): ThemeSchemeManifest {
  return scheme(
    {
      colors: neutralColors(DITHER_STYLE_NEUTRALS, appearance),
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
    },
    appearance,
  );
}

export const DEFAULT_STYLE_BASE: {
  id: ThemeStyleId;
  name: string;
  description: string;
  tone: ThemeToneId;
  schemes: Record<ThemeScheme, ThemeSchemeManifest>;
} = {
  id: "dither",
  name: "Dithered",
  description: "Warm paper, charcoal ink, and a dithered texture on actions and charts.",
  tone: "warm",
  schemes: {
    light: ditherScheme("light"),
    dark: ditherScheme("dark"),
  },
};
