import type { ThemeManifest } from "../contracts.js";
import { houseTheme } from "./house.js";

// Workshop is the default and the fallback, so startup and recovery import
// only this palette rather than the whole catalogue.
export const workshopTheme: ThemeManifest = houseTheme(
  "workshop",
  "Workshop",
  "Warm paper, charcoal ink, and one dithered orange signal.",
  {
    accentHue: 45,
    focal: { light: [0.5, 0.165], dark: [0.72, 0.155] },
    neutralHue: 70,
    neutralChroma: 0.003,
    tintChroma: 0.035,
    chartHues: [45, 255, 155, 305, 85],
  },
  4,
);
