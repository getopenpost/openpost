import {
  DEFAULT_COLOR,
  DEFAULT_THEME_COLOR,
  THEME_COLOR_OVERLAY_KEYS,
  createBuiltInColor,
  type BuiltInColor,
  type ThemeColorOverlay,
} from "./default-parts.js";

export { DEFAULT_THEME_COLOR, THEME_COLOR_OVERLAY_KEYS, type BuiltInColor, type ThemeColorOverlay };

const blueFocus = { light: "oklch(0.5 0.17 255)", dark: "oklch(0.74 0.13 255)" };

export const BUILT_IN_COLORS: readonly BuiltInColor[] = [
  DEFAULT_COLOR,
  createBuiltInColor("green", "Green", {
    hue: 155,
    focal: { light: [0.46, 0.115], dark: [0.76, 0.14] },
    tint: 0.035,
    chartHues: [155, 255, 45, 305, 85],
  }),
  createBuiltInColor("blue", "Blue", {
    hue: 260,
    focal: { light: [0.48, 0.19], dark: [0.74, 0.14] },
    tint: 0.04,
    chartHues: [260, 45, 155, 320, 85],
  }),
  createBuiltInColor("violet", "Violet", {
    hue: 295,
    focal: { light: [0.5, 0.19], dark: [0.76, 0.13] },
    tint: 0.04,
    chartHues: [295, 155, 45, 230, 85],
  }),
  createBuiltInColor("rose", "Rose", {
    hue: 355,
    focal: { light: [0.52, 0.19], dark: [0.75, 0.14] },
    tint: 0.035,
    chartHues: [355, 230, 155, 85, 290],
  }),
  createBuiltInColor("graphite", "Graphite", {
    hue: 260,
    focal: { light: [0.26, 0.012], dark: [0.9, 0.008] },
    tint: 0.008,
    link: blueFocus,
    focus: blueFocus,
    chartHues: [255, 45, 155, 305, 85],
  }),
];
