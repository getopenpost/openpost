import type { ThemeManifest } from "../contracts.js";
import { composeBuiltInTheme } from "./compose.js";
import { DEFAULT_COLOR, DEFAULT_STYLE_BASE } from "./default-parts.js";

// Dithered in orange is the default and the fallback. Startup and recovery
// import this module rather than the whole catalogue, so it composes directly
// from the default style and colour without pulling the other built-ins.
export const defaultTheme: ThemeManifest = composeBuiltInTheme(
  { ...DEFAULT_STYLE_BASE, tones: [] },
  DEFAULT_COLOR,
);
