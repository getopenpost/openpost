import { defaultTheme } from "./builtins/default.js";
import type { ThemeScheme } from "./contracts.js";
import { resolveLocalTheme } from "./resolve.js";

// Startup and runtime recovery need only the default theme, not the appearance catalogue.
export function resolveDefaultTheme(scheme: ThemeScheme) {
  return resolveLocalTheme(defaultTheme, scheme);
}
