import { LruCache } from "../lru.js";
import { getThresholdMap } from "./matrices.js";
import type { DitherMatrix } from "./matrices.js";
import type { DitherColorName } from "./tokens.js";

/** Inline CSS declarations keyed by CSS property name, for any framework. */
export type StyleMap = Readonly<Record<string, string>>;

/** Serialise a `StyleMap` for a `style` attribute. */
export const styleString = (...maps: (StyleMap | undefined)[]): string => {
  let out = "";
  for (let index = 0; index < maps.length; index += 1) {
    const map = maps[index];
    if (!map) continue;
    for (const name in map) {
      if (!Object.hasOwn(map, name)) continue;
      const value = map[name];
      if (value === undefined) continue;
      out = out ? `${out}; ${name}: ${value}` : `${name}: ${value}`;
    }
  }
  return out;
};

/**
 * The style kit: fill variants, bloom and the default series palette.
 * Everything here is pure and server-safe. The SVG pieces that use it
 * (`FillPattern`, `BloomGroup`, `Bloom`) live in `pattern.tsx`.
 */

/**
 * How a shape is filled.
 * `gradient`: dense at the leading edge, thinning through dither levels.
 * `dotted`: a sparse staggered lattice of single cells.
 * `hatched`: diagonal lines one cell wide.
 * `solid`: flat colour.
 */
export const FILL_VARIANTS = ["gradient", "dotted", "hatched", "solid"] as const;
export type FillVariant = (typeof FILL_VARIANTS)[number];

/** The side of a shape where a gradient fill is densest. */
export type FillEdge = "top" | "bottom" | "left" | "right";

/** A soft glow in the fill's colour behind it. */
export const BLOOMS = ["off", "low", "high"] as const;
export type Bloom = (typeof BLOOMS)[number];

/**
 * Series colours in order: distinct hues, so two or more series never
 * rely on texture alone.
 */
export const SERIES_COLORS = [
  "ink",
  "purple",
  "pink",
  "green",
  "orange",
  "red",
  "grey",
] as const satisfies readonly [DitherColorName, ...DitherColorName[]];

/** Write one SVG path covering the inked cells of a grid, in cell units. */
const cellsPath = (width: number, height: number, inked: (x: number, y: number) => boolean) => {
  let path = "";
  for (let y = 0; y < height; y += 1) {
    let start = -1;
    for (let x = 0; x <= width; x += 1) {
      const on = x < width && inked(x, y);
      if (on && start === -1) {
        start = x;
      } else if (!on && start !== -1) {
        path += `M${start} ${y}h${x - start}v1h${start - x}z`;
        start = -1;
      }
    }
  }
  return path;
};

/** One tile of a texture: its side in cells and the inked cells as a path. */
export interface FillTile {
  size: number;
  path: string;
}

// Dots on a staggered lattice: every other cell, rows offset by one.
const DOTTED: FillTile = {
  path: cellsPath(4, 4, (x, y) => y % 2 === 0 && (x + y / 2) % 2 === 0),
  size: 4,
};

// Rising diagonals, one cell wide, four cells apart.
const HATCHED: FillTile = {
  path: cellsPath(4, 4, (x, y) => (x + y) % 4 === 3),
  size: 4,
};

/** The repeating tile of a textured variant. */
export const fillTile = (variant: "dotted" | "hatched"): FillTile =>
  variant === "dotted" ? DOTTED : HATCHED;

export interface RampOptions {
  /** Side where the ramp is densest. */
  edge: FillEdge;
  /** Length of the fade in cells. */
  length: number;
  /** Total length of the tile in cells, at least `length`. Past the fade it holds `to`. */
  extent?: number;
  /** Coverage at the edge, 0 to 1. */
  from: number;
  /** Coverage at the far end of the fade, 0 to 1. */
  to: number;
  /** Threshold matrix. Default `bayer4`. */
  matrix?: DitherMatrix;
}

export interface RampTile {
  /** Tile width in cells. */
  width: number;
  /** Tile height in cells. */
  height: number;
  path: string;
}

const MAX_RAMP_CACHE = 128;
const rampCache = new LruCache<string, RampTile>(MAX_RAMP_CACHE);

/**
 * A dithered ramp: coverage falls linearly from `from` at `edge` to `to`
 * over `length` cells, then holds. The tile is one matrix wide across the
 * ramp, and its length is rounded up to whole matrices so it lines up with
 * a plain dither of the same matrix.
 */
export const ditherRamp = ({
  edge,
  length,
  extent = length,
  from,
  to,
  matrix = "bayer4",
}: RampOptions): RampTile => {
  const { size, thresholds } = getThresholdMap(matrix);
  const fade = Math.max(1, Math.round(length));
  const along = Math.ceil(Math.max(fade, extent) / size) * size;
  const key = `${edge}:${fade}:${along}:${from}:${to}:${matrix}`;
  const cached = rampCache.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const vertical = edge === "top" || edge === "bottom";
  const width = vertical ? size : along;
  const height = vertical ? along : size;
  const levelAt = (index: number) => {
    const step = edge === "top" || edge === "left" ? index : along - 1 - index;
    return step >= fade ? to : from + (to - from) * ((step + 0.5) / fade);
  };
  const tile: RampTile = {
    height,
    path: cellsPath(
      width,
      height,
      (x, y) => levelAt(vertical ? y : x) > (thresholds[(y % size) * size + (x % size)] ?? 1),
    ),
    width,
  };
  rampCache.set(key, tile);
  return tile;
};

/** Blur radius and strength of each bloom level. */
export const BLOOM_LEVELS = {
  high: { blur: 18, strength: 0.55 },
  low: { blur: 10, strength: 0.3 },
} as const satisfies Record<Exclude<Bloom, "off">, { blur: number; strength: number }>;

/**
 * Styles for a bloom layer: a blurred, translucent copy of a fill drawn
 * behind it. `--dither-bloom` scales the strength per theme (1 in dark,
 * lower in light, where glows turn muddy). `undefined` when off.
 */
export const bloomLayerStyle = (bloom: Bloom): StyleMap | undefined => {
  if (bloom === "off") {
    return undefined;
  }
  const { blur, strength } = BLOOM_LEVELS[bloom];
  return {
    filter: `blur(${blur}px)`,
    opacity: `calc(var(--dither-bloom, 1) * ${strength})`,
  };
};
