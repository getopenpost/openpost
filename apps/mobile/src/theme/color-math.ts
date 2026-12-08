import {
  MINIMUM_TEXT_CONTRAST,
  compositeValidationColor,
  contrastRatio as sharedContrastRatio,
  oklabDistance,
  type ThemeValidationRgba,
} from "@openpost/dither/theme-validation";
type Rgba = readonly [red: number, green: number, blue: number, alpha: number];

export function isReadableOnThemeSurfaces(
  foreground: string,
  background: string,
  surface: string,
): boolean {
  return (
    hasReadableContrast(foreground, background, MINIMUM_TEXT_CONTRAST) &&
    hasReadableContrast(foreground, surface, MINIMUM_TEXT_CONTRAST)
  );
}

export function readableThemeForeground(
  preferred: string,
  fallback: string,
  background: string,
  surface: string,
): string {
  if (isReadableOnThemeSurfaces(preferred, background, surface)) return preferred;

  const preferredColor = parseNativeColor(preferred);
  const fallbackColor = parseNativeColor(fallback);
  if (
    !preferredColor ||
    !fallbackColor ||
    preferredColor[3] !== 1 ||
    fallbackColor[3] !== 1 ||
    !isReadableOnThemeSurfaces(fallback, background, surface)
  ) {
    return fallback;
  }

  let lower = 0;
  let upper = 1;
  let result = fallback;
  for (let iteration = 0; iteration < 16; iteration += 1) {
    const amount = (lower + upper) / 2;
    const blend = (index: 0 | 1 | 2) =>
      preferredColor[index] + (fallbackColor[index] - preferredColor[index]) * amount;
    const candidate = serializeNativeColor([blend(0), blend(1), blend(2), 1]);
    if (isReadableOnThemeSurfaces(candidate, background, surface)) {
      result = candidate;
      upper = amount;
    } else {
      lower = amount;
    }
  }
  return result;
}

export function hasReadableContrastOn(
  foreground: string,
  container: string,
  underlay: string,
  minimum: number,
): boolean {
  const foregroundColor = parseNativeColor(foreground);
  const containerColor = parseNativeColor(container);
  const underlayColor = parseNativeColor(underlay);
  if (
    !foregroundColor ||
    !containerColor ||
    !underlayColor ||
    foregroundColor[3] !== 1 ||
    underlayColor[3] !== 1
  ) {
    return false;
  }
  return contrastRatio(foregroundColor, compositeColor(containerColor, underlayColor)) >= minimum;
}

export function perceptualColorDistanceOn(
  first: string,
  second: string,
  underlay: string,
): number | null {
  const firstColor = parseNativeColor(first);
  const secondColor = parseNativeColor(second);
  const underlayColor = parseNativeColor(underlay);
  if (!firstColor || !secondColor || !underlayColor || underlayColor[3] !== 1) return null;
  return (
    oklabDistance(
      toSharedColor(firstColor),
      toSharedColor(secondColor),
      toSharedColor(underlayColor),
    ) ?? null
  );
}

/** Native tuples run 0-255; the shared core runs 0-1. Scale, never re-derive. */
function toSharedColor([red, green, blue, alpha]: Rgba): ThemeValidationRgba {
  return { red: red / 255, green: green / 255, blue: blue / 255, alpha };
}

function fromSharedColor(color: ThemeValidationRgba): Rgba {
  return [color.red * 255, color.green * 255, color.blue * 255, color.alpha];
}

export function compositeColor(foreground: Rgba, background: Rgba): Rgba {
  return fromSharedColor(
    compositeValidationColor(toSharedColor(foreground), toSharedColor(background)),
  );
}

export function parseNativeColor(value: unknown): Rgba | null {
  if (value === "transparent") return [0, 0, 0, 0];
  if (typeof value !== "string") return null;

  const hex = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(value);
  if (hex) {
    return [
      Number.parseInt(hex[1]!.slice(0, 2), 16),
      Number.parseInt(hex[1]!.slice(2, 4), 16),
      Number.parseInt(hex[1]!.slice(4, 6), 16),
      hex[2] ? Number.parseInt(hex[2], 16) / 255 : 1,
    ];
  }

  const rgba =
    /^rgba\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(0(?:\.\d+)?|1(?:\.0+)?)\s*\)$/i.exec(
      value,
    );
  if (!rgba) return null;
  const channels = rgba.slice(1, 4).map(Number);
  if (channels.some((channel) => channel < 0 || channel > 255)) return null;
  return [channels[0]!, channels[1]!, channels[2]!, Number(rgba[4])];
}

export function serializeNativeColor([red, green, blue, alpha]: Rgba): string {
  return `#${[red, green, blue, alpha * 255]
    .map((channel) => Math.round(channel).toString(16).padStart(2, "0"))
    .join("")}`;
}

export function hasReadableContrast(
  foreground: string,
  background: string,
  minimum: number,
): boolean {
  const foregroundColor = parseNativeColor(foreground);
  const backgroundColor = parseNativeColor(background);
  if (
    !foregroundColor ||
    !backgroundColor ||
    foregroundColor[3] !== 1 ||
    backgroundColor[3] !== 1
  ) {
    return false;
  }
  return contrastRatio(foregroundColor, backgroundColor) >= minimum;
}

export function contrastRatio(foreground: Rgba, background: Rgba): number {
  return sharedContrastRatio(toSharedColor(foreground), toSharedColor(background));
}
