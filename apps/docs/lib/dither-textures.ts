import { ditherThreshold, gradientMask } from "@openpost/dither";

const CELL = 2;
const PERIOD = 4;

/** A repeating 8px tile with every Bayer cell at one coverage, for rails of any length. */
function uniformMask(coverage: number) {
  const cells: string[] = [];
  for (let y = 0; y < PERIOD; y++) {
    for (let x = 0; x < PERIOD; x++) {
      if (coverage > ditherThreshold(x, y)) {
        cells.push(`<rect x="${x * CELL}" y="${y * CELL}" width="2" height="2"/>`);
      }
    }
  }
  const size = PERIOD * CELL;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" shape-rendering="crispEdges"><g fill="white">${cells.join("")}</g></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

/**
 * Static dither textures for documentation brand moments: step rails, card
 * washes, callout strips, rules and the home hero. They are CSS masks, so the
 * pages need no script and nothing animates at rest. Hover raises coverage.
 */
export const docsDitherTextures = {
  "--docs-dither-half": uniformMask(0.5),
  "--docs-dither-quarter": uniformMask(0.25),
  // "down" is dense at the bottom edge. The button kind fades to fully clear cells at
  // the top, so the card wash has no hard edge where it starts.
  "--docs-dither-wash": gradientMask({ direction: "down", length: 72, kind: "button" }),
  "--docs-dither-wash-hover": gradientMask({
    direction: "down",
    length: 72,
    intensity: 1.5,
    kind: "button",
  }),
  "--docs-dither-rule": gradientMask({ direction: "left", length: 192 }),
  "--docs-dither-field": gradientMask({ direction: "up", length: 280 }),
} as Record<string, string>;
