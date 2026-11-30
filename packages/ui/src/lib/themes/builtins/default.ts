import type { ThemeManifest } from "../contracts.js";
import { BUILT_IN_COLORS, DEFAULT_THEME_COLOR } from "./colors.js";
import { composeBuiltInTheme } from "./compose.js";
import { BUILT_IN_STYLES, DEFAULT_THEME_STYLE } from "./styles.js";

// Dithered in orange is the default and the fallback. Startup and recovery
// import this module rather than the whole catalogue.
export const defaultTheme: ThemeManifest = composeBuiltInTheme(
  BUILT_IN_STYLES.find((style) => style.id === DEFAULT_THEME_STYLE)!,
  BUILT_IN_COLORS.find((color) => color.id === DEFAULT_THEME_COLOR)!,
);
