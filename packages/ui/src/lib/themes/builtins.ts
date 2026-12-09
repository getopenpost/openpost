import { resolveLocalTheme } from "./resolve.js";
import type { ResolvedTheme, ThemeManifest, ThemeScheme } from "./contracts.js";
import { BUILT_IN_COLORS } from "./builtins/colors.js";
import { composeBuiltInTheme } from "./builtins/compose.js";
import { defaultTheme } from "./builtins/default.js";
import { BUILT_IN_STYLES } from "./builtins/styles.js";
import { resolveDefaultTheme } from "./default-theme.js";

export { BUILT_IN_COLORS, DEFAULT_THEME_COLOR, type BuiltInColor } from "./builtins/colors.js";
export {
  BUILT_IN_STYLES,
  BUILT_IN_TONES,
  DEFAULT_THEME_STYLE,
  type BuiltInStyle,
  type BuiltInStyleTone,
} from "./builtins/styles.js";
export { BUILT_IN_REVISION, composeBuiltInTheme } from "./builtins/compose.js";

export const DEFAULT_BUILT_IN_THEME: ThemeManifest = defaultTheme;

/**
 * Every style in every colour, then in each of its other tones, style-major,
 * matching the server's catalogue order.
 */
export const BUILT_IN_THEMES: readonly ThemeManifest[] = BUILT_IN_STYLES.flatMap((style) =>
  BUILT_IN_COLORS.flatMap((color) => [
    composeBuiltInTheme(style, color),
    ...style.tones.map((tone) => composeBuiltInTheme(style, color, tone)),
  ]),
);

const builtInThemesById = new Map(BUILT_IN_THEMES.map((item) => [item.id, item]));

export function getBuiltInTheme(id: string): ThemeManifest | undefined {
  return builtInThemesById.get(id);
}

// Static client mirror of the server built-in resolution rule (unsupported
// scheme falls back as a whole to the default theme, never a hybrid). Used for
// offline-capable preview and unavailable-theme placeholders; authoritative
// resolution always goes through the server resolver.
export function resolveBuiltInTheme(id: string, requestedScheme: ThemeScheme): ResolvedTheme {
  const requested = builtInThemesById.get(id);
  const selected = requested?.schemes[requestedScheme];

  if (requested && selected) {
    return resolveLocalTheme(requested, requestedScheme);
  }

  return {
    ...resolveDefaultTheme(requestedScheme),
    source: "fallback",
    assets: [],
    fallbackReason: requested ? "unsupported-scheme" : "missing-theme",
  };
}
