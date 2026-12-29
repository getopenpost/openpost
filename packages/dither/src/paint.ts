// Adapted from Dither Kit (MIT). See ../NOTICE.md for source and license.
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const THRESHOLDS = BAYER.map((rank) => (rank + 0.5) / 16);
export const DITHER_CELL_SIZE = 2;
export const DITHER_BUTTON_OPACITY = 0.16;
export const DITHER_BUTTON_MIN_CONTRAST = 1.18;
export const DITHER_BUTTON_MAX_CONTRAST = 1.8;
const PERIOD = 4;

export type DitherDirection = "up" | "down" | "left" | "right";
export function ditherThreshold(x: number, y: number): number {
  return THRESHOLDS[((y & 3) << 2) | (x & 3)]!;
}

export interface GradientOptions {
  length?: number;
  direction?: DitherDirection;
  intensity?: number;
  kind?: "button" | "surface";
  /** Where a button's ramp begins, from 0 at its light edge. Later starts keep the label clear. */
  start?: number;
}

const ESCAPE_ATTR = /[&<>"']/g;
const escapeAttr = (value: string) =>
  value === "white"
    ? "white"
    : value.replace(ESCAPE_ATTR, (character) => `&#${character.charCodeAt(0)};`);

/** One native-resolution Bayer strip. Repeating across the gradient keeps every cell square. */
export function gradientSvg({
  length = 64,
  direction = "down",
  intensity = 0,
  kind = "surface",
  start = 0.15,
  ink = "white",
}: GradientOptions & { ink?: string } = {}): string {
  const horizontal = direction === "left" || direction === "right";
  const reverse = direction === "up" || direction === "left";
  const isButton = kind === "button";
  const rows = Math.max(1, Math.ceil(length / DITHER_CELL_SIZE));
  const span = 0.85 - start;
  const buttonBoost = 0.4 * intensity;
  const surfaceBoost = 0.1 * intensity;
  const strengthScale = 1 + 0.22 * intensity;
  let body = "";
  for (let row = 0; row < rows; row++) {
    const fraction = (row + 0.5) / rows;
    const position = reverse ? 1 - fraction : fraction;
    // Solid endpoints frame the dithered transition, including during interaction.
    const density = isButton ? Math.max(0, Math.min(1, (position - start) / span)) : position;
    const coverage = isButton
      ? density + buttonBoost * density * (1 - density)
      : density + surfaceBoost;
    let litAlpha: string;
    let unlitAlpha: string;
    if (isButton) {
      // Buttons keep two fixed colors; interaction changes coverage, not contrast.
      litAlpha = "1.000";
      unlitAlpha = "0.000";
    } else {
      const strength = (0.3 + density * 0.7) * strengthScale;
      litAlpha = Math.min(1, strength).toFixed(3);
      unlitAlpha = Math.min(1, strength * 0.4).toFixed(3);
    }
    const rowPos = row * DITHER_CELL_SIZE;
    if (horizontal) {
      const xMod = row & 3;
      for (let column = 0; column < PERIOD; column++) {
        const lit = coverage > THRESHOLDS[(column << 2) | xMod]!;
        body += `<rect x="${rowPos}" y="${column * DITHER_CELL_SIZE}" width="2" height="2" fill-opacity="${lit ? litAlpha : unlitAlpha}"/>`;
      }
    } else {
      const yOffset = (row & 3) << 2;
      for (let column = 0; column < PERIOD; column++) {
        const lit = coverage > THRESHOLDS[yOffset | column]!;
        body += `<rect x="${column * DITHER_CELL_SIZE}" y="${rowPos}" width="2" height="2" fill-opacity="${lit ? litAlpha : unlitAlpha}"/>`;
      }
    }
  }
  const width = horizontal ? rows * DITHER_CELL_SIZE : PERIOD * DITHER_CELL_SIZE;
  const height = horizontal ? PERIOD * DITHER_CELL_SIZE : rows * DITHER_CELL_SIZE;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" shape-rendering="crispEdges"><g fill="${escapeAttr(ink)}">${body}</g></svg>`;
}

export function gradientMask(options: GradientOptions = {}): string {
  return `url("data:image/svg+xml,${encodeURIComponent(gradientSvg(options))}")`;
}

export const DITHER_GRADIENT_MASK = gradientMask();
