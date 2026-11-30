import { resolveLocalTheme } from "./resolve.js";
import type { ResolvedTheme, ThemeFamilyId, ThemeManifest, ThemeScheme } from "./contracts.js";
import { workshopTheme } from "./builtins/workshop.js";
import { resolveWorkshopTheme } from "./workshop.js";
import { graphiteTheme, irisTheme, mossTheme, studioTheme } from "./builtins/palettes.js";

export const WORKSHOP_FALLBACK_THEME: ThemeManifest = workshopTheme;

export const BUILT_IN_THEMES: readonly ThemeManifest[] = [
  WORKSHOP_FALLBACK_THEME,
  mossTheme,
  studioTheme,
  irisTheme,
  graphiteTheme,
];

const builtInThemesById = new Map(BUILT_IN_THEMES.map((item) => [item.id, item]));

export function getBuiltInTheme(id: ThemeFamilyId): ThemeManifest {
  const value = builtInThemesById.get(id);
  if (!value) throw new Error(`Unknown built-in theme: ${id}`);
  return value;
}

// Static client mirror of the server built-in resolution rule (unsupported
// scheme falls back as a whole to Workshop, never a hybrid). Used for
// offline-capable preview and unavailable-theme placeholders; authoritative
// resolution always goes through the server resolver.
export function resolveBuiltInTheme(
  id: ThemeFamilyId | string,
  requestedScheme: ThemeScheme,
): ResolvedTheme {
  const requested = builtInThemesById.get(id);
  const selected = requested?.schemes[requestedScheme];

  if (requested && selected) {
    return resolveLocalTheme(requested, requestedScheme);
  }

  return {
    ...resolveWorkshopTheme(requestedScheme),
    source: "fallback",
    assets: [],
    fallbackReason: requested ? "unsupported-scheme" : "missing-theme",
  };
}
