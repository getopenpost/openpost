import { houseTheme } from "./house.js";

export const mossTheme = houseTheme("moss", "Moss", "Workshop structure in a calm forest green.", {
  accentHue: 155,
  focal: { light: [0.46, 0.115], dark: [0.76, 0.14] },
  neutralHue: 110,
  neutralChroma: 0.004,
  tintChroma: 0.035,
  chartHues: [155, 255, 45, 305, 85],
});

export const studioTheme = houseTheme(
  "studio",
  "Studio",
  "Cool paper with a clear cobalt signal.",
  {
    accentHue: 260,
    focal: { light: [0.48, 0.19], dark: [0.74, 0.14] },
    neutralHue: 250,
    neutralChroma: 0.004,
    tintChroma: 0.04,
    chartHues: [260, 45, 155, 320, 85],
  },
  3,
);

export const irisTheme = houseTheme("iris", "Iris", "Soft violet accents on neutral paper.", {
  accentHue: 295,
  focal: { light: [0.5, 0.19], dark: [0.76, 0.13] },
  neutralHue: 290,
  neutralChroma: 0.004,
  tintChroma: 0.04,
  chartHues: [295, 155, 45, 230, 85],
});

export const graphiteTheme = houseTheme(
  "graphite",
  "Graphite",
  "Black, white, and grey. Colour is kept for data.",
  {
    accentHue: 260,
    focal: { light: [0.26, 0.012], dark: [0.9, 0.008] },
    neutralHue: 260,
    neutralChroma: 0.002,
    tintChroma: 0.008,
    focus: { light: "oklch(0.5 0.17 255)", dark: "oklch(0.74 0.13 255)" },
    chartHues: [255, 45, 155, 305, 85],
  },
);
