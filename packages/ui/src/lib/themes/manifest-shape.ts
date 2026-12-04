import {
  THEME_BORDER_STYLES,
  THEME_CANVAS_TREATMENTS,
  THEME_COLOR_TOKEN_KEYS,
  THEME_COMPONENT_RECIPE_KEYS,
  THEME_COMPONENT_RECIPE_OPTIONS,
  THEME_DENSITIES,
  THEME_MOTION_RECIPE_KEYS,
  THEME_PROTECTED_EDITOR_TOKEN_KEYS,
  THEME_REDUCED_MOTION_OPTIONS,
  THEME_TYPOGRAPHY_ROLE_KEYS,
  type ThemeMotionRecipe,
  type ThemeScheme,
  type ThemeSchemeManifest,
  type ThemeTypographyRoleTokens,
} from "./contracts.js";
import { PROTECTED_EDITOR_TOKENS } from "./protected.js";

const typographyRoleKeys = [
  "family",
  "fallbacks",
  "weight",
  "size",
  "lineHeight",
  "tracking",
] as const;
const spacingKeys = [
  "density",
  "base",
  "controlHeight",
  "compactControlHeight",
  "touchTarget",
  "pageGutter",
  "sectionGap",
  "componentGap",
] as const;
const spacingValueKeys = spacingKeys.filter((key) => key !== "density");
const cornerKeys = [
  "radius",
  "radiusSm",
  "radiusMd",
  "radiusLg",
  "radiusMedia",
  "radiusPill",
  "borderWidth",
  "borderStyle",
] as const;
const cornerValueKeys = cornerKeys.filter((key) => key !== "borderStyle");
const elevationKeys = ["card", "popover", "dialog", "focalAction"] as const;
const motionKeys = [...THEME_MOTION_RECIPE_KEYS, "reducedMotion"] as const;
const motionRecipeKeys = ["duration", "easing", "distance", "opacity"] as const;
const motionRecipeValueKeys = ["duration", "easing", "distance"] as const;
const shellKeys = [
  "contentMaxWidth",
  "sidebarWidth",
  "headerHeight",
  "mobileNavigationHeight",
  "canvasTreatment",
] as const;
const shellValueKeys = shellKeys.filter((key) => key !== "canvasTreatment");

const schemeManifestKeys = [
  "colors",
  "protectedEditor",
  "typography",
  "spacing",
  "shape",
  "elevation",
  "motion",
  "shell",
  "components",
] as const;

function hasKeys<Owner extends object>(
  value: Owner | null | undefined,
  keys: readonly (keyof Owner)[],
): boolean {
  if (!value) return false;
  return Object.keys(value).length === keys.length && keys.every((key) => value[key] !== undefined);
}

function isString(value: unknown): value is string {
  return value !== Object(value) && Object.prototype.toString.call(value) === "[object String]";
}

function hasStringValues<Owner extends object>(
  value: Owner | null | undefined,
  keys: readonly (keyof Owner)[],
): boolean {
  return Boolean(value && keys.every((key) => isString(value[key])));
}

function isCompleteTypographyRole(value: ThemeTypographyRoleTokens | undefined): boolean {
  return Boolean(
    hasKeys(value, typographyRoleKeys) &&
    isString(value?.family) &&
    Array.isArray(value?.fallbacks) &&
    value.fallbacks.every(isString) &&
    Number.isInteger(value.weight) &&
    value.weight >= 100 &&
    value.weight <= 900 &&
    value.weight % 100 === 0 &&
    isString(value.size) &&
    isString(value.lineHeight) &&
    isString(value.tracking),
  );
}

function isCompleteMotionRecipe(value: ThemeMotionRecipe | undefined): boolean {
  if (!value || !hasKeys(value, motionRecipeKeys)) return false;
  return (
    hasStringValues(value, motionRecipeValueKeys) &&
    Number.isFinite(value.opacity) &&
    value.opacity >= 0 &&
    value.opacity <= 1
  );
}

/**
 * Checks that a manifest has every field the runtime reads, with the right
 * types. Value safety (colors, contrast, bounds) is checked separately by
 * isCompleteThemeSchemeManifest in validation.ts, which needs a CSS color engine.
 */
export function hasThemeSchemeManifestShape(
  value: unknown,
  scheme?: ThemeScheme,
): value is ThemeSchemeManifest {
  if (value !== Object(value)) return false;
  // SAFETY: only known manifest properties are read, and every nested field is checked below.
  const candidate = value as Partial<ThemeSchemeManifest>;
  const protectedEditor = candidate.protectedEditor;
  return (
    hasKeys(candidate, schemeManifestKeys) &&
    hasKeys(candidate.colors, THEME_COLOR_TOKEN_KEYS) &&
    hasStringValues(candidate.colors, THEME_COLOR_TOKEN_KEYS) &&
    hasKeys(protectedEditor, THEME_PROTECTED_EDITOR_TOKEN_KEYS) &&
    hasKeys(candidate.typography, THEME_TYPOGRAPHY_ROLE_KEYS) &&
    THEME_TYPOGRAPHY_ROLE_KEYS.every((role) =>
      isCompleteTypographyRole(candidate.typography?.[role]),
    ) &&
    hasKeys(candidate.spacing, spacingKeys) &&
    hasStringValues(candidate.spacing, spacingValueKeys) &&
    THEME_DENSITIES.some((density) => density === candidate.spacing?.density) &&
    hasKeys(candidate.shape, cornerKeys) &&
    hasStringValues(candidate.shape, cornerValueKeys) &&
    THEME_BORDER_STYLES.some((style) => style === candidate.shape?.borderStyle) &&
    hasKeys(candidate.elevation, elevationKeys) &&
    hasStringValues(candidate.elevation, elevationKeys) &&
    hasKeys(candidate.motion, motionKeys) &&
    THEME_MOTION_RECIPE_KEYS.every((recipe) =>
      isCompleteMotionRecipe(candidate.motion?.[recipe]),
    ) &&
    THEME_REDUCED_MOTION_OPTIONS.some((option) => option === candidate.motion?.reducedMotion) &&
    hasKeys(candidate.shell, shellKeys) &&
    hasStringValues(candidate.shell, shellValueKeys) &&
    THEME_CANVAS_TREATMENTS.some((treatment) => treatment === candidate.shell?.canvasTreatment) &&
    hasKeys(candidate.components, THEME_COMPONENT_RECIPE_KEYS) &&
    THEME_COMPONENT_RECIPE_KEYS.every((recipe) =>
      THEME_COMPONENT_RECIPE_OPTIONS[recipe].some(
        (option) => option === candidate.components?.[recipe],
      ),
    ) &&
    (!scheme ||
      THEME_PROTECTED_EDITOR_TOKEN_KEYS.every(
        (key) => protectedEditor?.[key] === PROTECTED_EDITOR_TOKENS[scheme][key],
      ))
  );
}
