import type { ThemeColorId, ThemeColorTokens, ThemeScheme } from "../contracts.js";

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

interface ColorSpec {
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

function color(id: ThemeColorId, name: string, spec: ColorSpec): BuiltInColor {
  return { id, name, schemes: { light: overlay(spec, "light"), dark: overlay(spec, "dark") } };
}

const blueFocus = { light: "oklch(0.5 0.17 255)", dark: "oklch(0.74 0.13 255)" };

export const BUILT_IN_COLORS: readonly BuiltInColor[] = [
  color("orange", "Orange", {
    hue: 45,
    focal: { light: [0.5, 0.165], dark: [0.72, 0.155] },
    tint: 0.035,
    chartHues: [45, 255, 155, 305, 85],
  }),
  color("green", "Green", {
    hue: 155,
    focal: { light: [0.46, 0.115], dark: [0.76, 0.14] },
    tint: 0.035,
    chartHues: [155, 255, 45, 305, 85],
  }),
  color("blue", "Blue", {
    hue: 260,
    focal: { light: [0.48, 0.19], dark: [0.74, 0.14] },
    tint: 0.04,
    chartHues: [260, 45, 155, 320, 85],
  }),
  color("violet", "Violet", {
    hue: 295,
    focal: { light: [0.5, 0.19], dark: [0.76, 0.13] },
    tint: 0.04,
    chartHues: [295, 155, 45, 230, 85],
  }),
  color("rose", "Rose", {
    hue: 355,
    focal: { light: [0.52, 0.19], dark: [0.75, 0.14] },
    tint: 0.035,
    chartHues: [355, 230, 155, 85, 290],
  }),
  color("graphite", "Graphite", {
    hue: 260,
    focal: { light: [0.26, 0.012], dark: [0.9, 0.008] },
    tint: 0.008,
    link: blueFocus,
    focus: blueFocus,
    chartHues: [255, 45, 155, 305, 85],
  }),
];

export const DEFAULT_THEME_COLOR: ThemeColorId = "orange";
