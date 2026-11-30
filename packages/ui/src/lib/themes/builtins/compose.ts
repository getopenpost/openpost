import type { ThemeFamilyId, ThemeManifest, ThemeScheme } from "../contracts.js";
import type { BuiltInColor } from "./colors.js";
import type { BuiltInStyle } from "./styles.js";

/** Bump when any style or colour changes so stored references move with it. */
export const BUILT_IN_REVISION = "builtin-v1";

function builtInThemeId(style: BuiltInStyle, color: BuiltInColor): ThemeFamilyId {
  return `${style.id}-${color.id}`;
}

/**
 * A built-in theme is a style with a colour's accent tokens laid over its own.
 * The server composes the same way from the same fixture, so both sides agree
 * on every combination without storing each one.
 */
export function composeBuiltInTheme(style: BuiltInStyle, color: BuiltInColor): ThemeManifest {
  const scheme = (appearance: ThemeScheme) => {
    const base = structuredClone(style.schemes[appearance]);
    return { ...base, colors: { ...base.colors, ...color.schemes[appearance] } };
  };
  return {
    schemaVersion: 1,
    id: builtInThemeId(style, color),
    revision: BUILT_IN_REVISION,
    name: `${style.name} · ${color.name}`,
    description: style.description,
    iconPack: "lucide",
    supportedSchemes: ["light", "dark"],
    schemes: { light: scheme("light"), dark: scheme("dark") },
    fonts: [],
    assets: [],
  };
}
