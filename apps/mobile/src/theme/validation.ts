import { isBundledFontFamily } from "./bundled-fonts";
import {
  MINIMUM_FOCUS_CONTRAST,
  MINIMUM_SEMANTIC_ACTION_DISTANCE,
  MINIMUM_TEXT_CONTRAST,
} from "@openpost/dither/theme-validation";
import {
  ACTION_INTENTS,
  NATIVE_CANVAS_TREATMENTS,
  NATIVE_COMPONENT_RECIPE_OPTIONS,
  NATIVE_ICON_ROLES,
  NATIVE_MIN_TEXT_SIZE,
  PUBLICATION_STATUSES,
  type NativeIconPackId,
  type NativeActionStyle,
  type NativeTextRole,
  type NativeThemeManifest,
} from "./contract";
import { BUILTIN_ICON_ROLE_MAPS } from "./icon-packs";

import {
  hasReadableContrast,
  hasReadableContrastOn,
  parseNativeColor,
  perceptualColorDistanceOn,
} from "./color-math";

const COLOR_KEYS = [
  "background",
  "surface",
  "surfaceContainer",
  "surfaceContainerHigh",
  "onSurface",
  "onSurfaceVariant",
  "outline",
  "outlineVariant",
  "primary",
  "onPrimary",
  "primaryContainer",
  "onPrimaryContainer",
  "secondaryContainer",
  "onSecondaryContainer",
  "error",
  "onError",
  "errorContainer",
  "onErrorContainer",
  "success",
  "onSuccess",
  "warning",
  "onWarning",
  "link",
  "focus",
  "scrim",
  "shadow",
] as const;

const EDITOR_COLOR_KEYS = [
  "canvas",
  "canvasGrid",
  "canvasSelection",
  "canvasSelectionText",
  "transparencyLight",
  "transparencyDark",
  "timeline",
  "timelineTrack",
  "timelinePlayhead",
  "waveform",
  "handle",
  "safeArea",
  "mediaScrim",
] as const;

const TYPOGRAPHY_KEYS = [
  "displayLarge",
  "headlineLarge",
  "titleLarge",
  "titleMedium",
  "bodyLarge",
  "bodyMedium",
  "bodySmall",
  "labelLarge",
  "labelMedium",
] as const;

export function validateNativeThemeManifest(
  value: NativeThemeManifest | null | undefined,
): value is NativeThemeManifest {
  if (
    !value ||
    !boundedText(value.id, 256) ||
    !boundedText(value.familyId, 256) ||
    !boundedText(value.displayName, 80) ||
    (value.scheme !== "light" && value.scheme !== "dark")
  ) {
    return false;
  }

  const colors = value.colors;
  if (
    !colors ||
    COLOR_KEYS.some((key) => !parseNativeColor(colors[key])) ||
    PUBLICATION_STATUSES.some((status) => !parseNativeColor(colors.status?.[status]))
  ) {
    return false;
  }

  if (
    !hasReadableContrast(colors.onSurface, colors.background, MINIMUM_TEXT_CONTRAST) ||
    !hasReadableContrast(colors.onSurface, colors.surface, MINIMUM_TEXT_CONTRAST) ||
    !hasReadableContrast(colors.onSurfaceVariant, colors.background, MINIMUM_TEXT_CONTRAST) ||
    !hasReadableContrast(colors.onSurfaceVariant, colors.surface, MINIMUM_TEXT_CONTRAST) ||
    !hasReadableContrast(colors.primary, colors.onPrimary, MINIMUM_TEXT_CONTRAST) ||
    !hasReadableContrast(colors.focus, colors.background, MINIMUM_FOCUS_CONTRAST) ||
    !hasReadableContrast(colors.focus, colors.surface, MINIMUM_FOCUS_CONTRAST) ||
    PUBLICATION_STATUSES.some(
      (status) =>
        !hasReadableContrast(colors.status[status], colors.background, MINIMUM_TEXT_CONTRAST) ||
        !hasReadableContrast(colors.status[status], colors.surface, MINIMUM_TEXT_CONTRAST),
    )
  ) {
    return false;
  }

  if (
    ACTION_INTENTS.some((intent) => {
      const action = value.actions?.[intent];
      if (
        !action ||
        !parseNativeColor(action.container) ||
        !parseNativeColor(action.content) ||
        !parseNativeColor(action.border) ||
        !parseNativeColor(action.pressedContainer) ||
        !parseNativeColor(action.pressedContent) ||
        !parseNativeColor(action.depthColor) ||
        !boundedNumber(action.borderWidth, 0, 4) ||
        !boundedNumber(action.depth, 0, 8) ||
        !boundedNumber(action.disabledOpacity, 0, 1) ||
        typeof action.underline !== "boolean"
      ) {
        return true;
      }
      return !hasReadableActionContrast(action, colors.background, colors.surface);
    })
  ) {
    return false;
  }

  if (!hasDistinctDestructiveAction(value.actions, colors.background, colors.surface)) return false;

  if (EDITOR_COLOR_KEYS.some((key) => !parseNativeColor(value.editor?.[key]))) return false;
  if (TYPOGRAPHY_KEYS.some((key) => !validTextRole(value.typography?.[key]))) return false;

  const shape = value.shape;
  if (
    !shape ||
    !boundedNumber(shape.extraSmall, 0, 16) ||
    !boundedNumber(shape.small, shape.extraSmall, 20) ||
    !boundedNumber(shape.medium, shape.small, 32) ||
    !boundedNumber(shape.large, shape.medium, 32) ||
    !boundedNumber(shape.extraLarge, shape.large, 32) ||
    !boundedNumber(shape.full, shape.extraLarge, 999)
  ) {
    return false;
  }

  const spacing = value.spacing;
  if (
    !spacing ||
    !boundedNumber(spacing.extraSmall, 2, 8) ||
    !boundedNumber(spacing.small, spacing.extraSmall, 16) ||
    !boundedNumber(spacing.medium, spacing.small, 20) ||
    !boundedNumber(spacing.large, spacing.medium, 24) ||
    !boundedNumber(spacing.extraLarge, spacing.large, 32) ||
    !boundedNumber(spacing.doubleExtraLarge, spacing.extraLarge, 48)
  ) {
    return false;
  }

  const motion = value.motion;
  if (
    !motion ||
    !boundedNumber(motion.quickMs, 0, 2000) ||
    !boundedNumber(motion.standardMs, motion.quickMs, 2000) ||
    !boundedNumber(motion.emphasizedMs, motion.standardMs, 2000)
  ) {
    return false;
  }

  const shell = value.shell;
  if (
    !shell ||
    !boundedNumber(shell.contentMaxWidth, 320, 4096) ||
    !boundedNumber(shell.sidebarWidth, 160, 1024) ||
    !boundedNumber(shell.headerHeight, 44, 256) ||
    !boundedNumber(shell.mobileNavigationHeight, 44, 256) ||
    !NATIVE_CANVAS_TREATMENTS.some((candidate) => candidate === shell.canvasTreatment)
  ) {
    return false;
  }

  const components = value.components;
  if (
    !components ||
    Object.keys(NATIVE_COMPONENT_RECIPE_OPTIONS).some((key) => {
      const recipe = key as keyof typeof NATIVE_COMPONENT_RECIPE_OPTIONS;
      return !NATIVE_COMPONENT_RECIPE_OPTIONS[recipe].some(
        (candidate) => candidate === components[recipe],
      );
    })
  ) {
    return false;
  }

  if (
    !value.assetSlots ||
    Object.entries(value.assetSlots).some(
      ([slot, binding]) =>
        ![
          "background-texture",
          "sidebar-decoration",
          "header-decoration",
          "empty-state-illustration",
          "loading-illustration",
        ].includes(slot) ||
        !binding ||
        !boundedText(binding.resourceId, 256) ||
        (binding.alt !== undefined && !boundedText(binding.alt, 240)),
    )
  ) {
    return false;
  }

  const packId = value.iconography?.packId as NativeIconPackId | undefined;
  const protectedRoleMap = packId ? BUILTIN_ICON_ROLE_MAPS[packId] : undefined;
  return (
    Array.isArray(value.decoration?.celebration) &&
    value.decoration.celebration.length > 0 &&
    value.decoration.celebration.length <= 12 &&
    value.decoration.celebration.every((color) => parseNativeColor(color) !== null) &&
    protectedRoleMap !== undefined &&
    NATIVE_ICON_ROLES.every((role) => value.iconography?.roles?.[role] === protectedRoleMap[role])
  );
}

function hasReadableActionContrast(
  action: NativeActionStyle,
  background: string,
  surface: string,
): boolean {
  return [background, surface].every(
    (underlay) =>
      hasReadableContrastOn(action.content, action.container, underlay, MINIMUM_TEXT_CONTRAST) &&
      hasReadableContrastOn(
        action.pressedContent,
        action.pressedContainer,
        underlay,
        MINIMUM_TEXT_CONTRAST,
      ),
  );
}

function hasDistinctDestructiveAction(
  actions: NativeThemeManifest["actions"],
  background: string,
  surface: string,
): boolean {
  const destructive = actions.destructive;
  return (["focal", "primary", "ordinary", "quiet"] as const).every((intent) => {
    const safe = actions[intent];
    return [background, surface].every((underlay) => {
      const containerDistance = perceptualColorDistanceOn(
        destructive.container,
        safe.container,
        underlay,
      );
      const contentDistance = perceptualColorDistanceOn(
        destructive.content,
        safe.content,
        underlay,
      );
      return (
        (containerDistance !== null && containerDistance >= MINIMUM_SEMANTIC_ACTION_DISTANCE) ||
        (contentDistance !== null && contentDistance >= MINIMUM_SEMANTIC_ACTION_DISTANCE)
      );
    });
  });
}

function validTextRole(value: NativeTextRole | null | undefined): boolean {
  if (
    !value ||
    !boundedNumber(value.fontSize, NATIVE_MIN_TEXT_SIZE, 64) ||
    !boundedNumber(value.lineHeight, value.fontSize, value.fontSize * 2.5) ||
    !boundedNumber(value.letterSpacing, value.fontSize * -0.04, value.fontSize * 0.2) ||
    !/^[1-9]00$/.test(value.fontWeight)
  ) {
    return false;
  }
  const hasFamily = value.fontFamily !== undefined;
  const hasResource = value.fontResourceId !== undefined;
  return (
    (hasFamily === hasResource || (!hasResource && isBundledFontFamily(value.fontFamily))) &&
    (!hasFamily || boundedText(value.fontFamily, 120)) &&
    (!hasResource || boundedText(value.fontResourceId, 256))
  );
}

function boundedText(value: unknown, maximumCodePoints: number): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    Array.from(value).length <= maximumCodePoints
  );
}

function boundedNumber(value: unknown, minimum: number, maximum: number): value is number {
  return (
    typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum
  );
}
