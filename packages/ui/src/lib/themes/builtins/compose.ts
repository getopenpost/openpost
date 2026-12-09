import type { ThemeFamilyId, ThemeManifest, ThemeScheme } from "../contracts.js";
import type { BuiltInColor } from "./colors.js";
import type { BuiltInStyle, BuiltInStyleTone } from "./styles.js";

/** Bump when any style or colour changes so stored references move with it. */
export const BUILT_IN_REVISION = "builtin-v1";

function builtInThemeId(
  style: BuiltInStyle,
  color: BuiltInColor,
  tone?: BuiltInStyleTone,
): ThemeFamilyId {
  return tone ? `${style.id}-${color.id}-${tone.id}` : `${style.id}-${color.id}`;
}

/**
 * A built-in theme is a style with a colour's accent tokens laid over its own.
 * A tone other than the style's own lays its background tokens first and adds
 * "-<tone>" to the id. The server composes the same way from the same fixture,
 * so both sides agree on every combination without storing each one.
 */
export function composeBuiltInTheme(
  style: BuiltInStyle,
  color: BuiltInColor,
  tone?: BuiltInStyleTone,
): ThemeManifest {
  const scheme = (appearance: ThemeScheme) => {
    const base = structuredClone(style.schemes[appearance]);
    return {
      ...base,
      colors: { ...base.colors, ...tone?.schemes[appearance], ...color.schemes[appearance] },
    };
  };
  return {
    schemaVersion: 1,
    id: builtInThemeId(style, color, tone),
    revision: BUILT_IN_REVISION,
    name: [style.name, color.name, ...(tone ? [tone.name] : [])].join(" · "),
    description: style.description,
    iconPack: "lucide",
    supportedSchemes: ["light", "dark"],
    schemes: { light: scheme("light"), dark: scheme("dark") },
    fonts: [],
    assets: [],
  };
}
