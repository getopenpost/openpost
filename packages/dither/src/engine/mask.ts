import { LruCache } from "../lru.js";
import { getThresholdMap } from "./matrices.js";
import type { DitherMatrix, ThresholdMap } from "./matrices.js";

/** One matrix tile of a dither level as SVG geometry and a CSS mask. Shared by patterns and fill styles. */

const MAX_PATH_CACHE = 256;
const MAX_MASK_CACHE = 256;

const pathCache = new LruCache<string, string>(MAX_PATH_CACHE);
const maskCache = new LruCache<string, string>(MAX_MASK_CACHE);

/**
 * Exact discrete threshold bucket in `[0, steps]`. Thresholds are `(rank + 0.5) / steps`
 * where `steps` is a power of two, so `rank < bucket` matches `level > threshold` exactly.
 */
export function quantizeDitherLevel(level: number, steps: number): number {
  if (!(level > 0)) return 0;
  const scaled = level * steps - 0.5;
  if (scaled <= 0) return 0;
  if (scaled >= steps) return steps;
  return Math.ceil(scaled);
}

function ditherPathForBucket(matrix: DitherMatrix, map: ThresholdMap, bucket: number): string {
  if (bucket === 0) return "";
  const key = `${matrix}:${bucket}`;
  const cached = pathCache.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const { size, ranks } = map;
  let path = "";
  for (let y = 0; y < size; y += 1) {
    const rowOffset = y * size;
    let start = -1;
    for (let x = 0; x <= size; x += 1) {
      const inked = x < size && ranks[rowOffset + x]! < bucket;
      if (inked && start === -1) {
        start = x;
      } else if (!inked && start !== -1) {
        path += `M${start} ${y}h${x - start}v1h${start - x}z`;
        start = -1;
      }
    }
  }
  pathCache.set(key, path);
  return path;
}

/**
 * One SVG path covering the inked cells of one matrix tile, in cell units.
 * Runs of neighbouring cells in a row merge into one rectangle.
 */
export const ditherPath = (level: number, matrix: DitherMatrix = "bayer4"): string => {
  const map = getThresholdMap(matrix);
  const bucket = quantizeDitherLevel(level, map.steps);
  return ditherPathForBucket(matrix, map, bucket);
};

export interface DitherMaskOptions {
  /** Threshold matrix. Default `"bayer4"`. */
  matrix?: DitherMatrix;
  /**
   * Cell size in CSS pixels. When set, the image has that intrinsic size
   * and tiles without a `mask-size`.
   */
  cell?: number;
}

/**
 * A CSS `mask-image` value: one matrix tile with the cells below `level`
 * filled. Paint the element with the ink colour and mask it.
 */
export const ditherMask = (
  level: number,
  { matrix = "bayer4", cell }: DitherMaskOptions = {},
): string => {
  const map = getThresholdMap(matrix);
  const bucket = quantizeDitherLevel(level, map.steps);
  const key = cell === undefined ? `${matrix}:${bucket}` : `${matrix}:${bucket}:${cell}`;
  const cached = maskCache.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const { size } = map;
  const dimensions = cell === undefined ? "" : ` width="${size * cell}" height="${size * cell}"`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}"${dimensions} shape-rendering="crispEdges"><path d="${ditherPathForBucket(matrix, map, bucket)}"/></svg>`;
  const value = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
  maskCache.set(key, value);
  return value;
};
