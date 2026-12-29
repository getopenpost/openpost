import { getThresholdMap } from "./matrices.js";
import type { Rgba } from "./tokens.js";

/**
 * CPU dithering for still images. Pure functions over RGBA pixels: the
 * input is never changed and the result is a new `ImageData`, so this runs
 * on the main thread or in a Web Worker (anywhere `ImageData` exists).
 */

export type OrderedMethod = "bayer4" | "bayer8" | "blue-noise";
export type DiffusionMethod = "floyd-steinberg" | "atkinson" | "sierra-lite";
export type DitherMethod = OrderedMethod | DiffusionMethod;

export const DITHER_METHODS = [
  "bayer4",
  "bayer8",
  "blue-noise",
  "floyd-steinberg",
  "atkinson",
  "sierra-lite",
] as const satisfies readonly DitherMethod[];

/** An RGB colour, each channel in [0, 1]. Alpha in an `Rgba` is ignored. */
export type PaletteColor = readonly [number, number, number] | Rgba;

/** At least two colours. Pixels map to the nearest one. */
export type ImagePalette = readonly [PaletteColor, PaletteColor, ...PaletteColor[]];

/** Anything shaped like `ImageData`: RGBA bytes, row by row. */
export interface PixelBuffer {
  readonly data: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
}

interface SharedOptions {
  /** Output colours. Default black and white. */
  palette?: ImagePalette;
  /**
   * Brightness cut-off in [0, 1]. Lower values push more pixels towards
   * the lighter colours. Default 0.5.
   */
  threshold?: number;
}

/** Ordered dithering: stable between frames, a visible pattern. */
export interface OrderedOptions extends SharedOptions {
  method: OrderedMethod;
}

/** Error diffusion: finer detail on photos and logos. */
export interface DiffusionOptions extends SharedOptions {
  method: DiffusionMethod;
  /** Alternate the scan direction each row. Default `true`. */
  serpentine?: boolean;
}

export type DiffuseOptions = OrderedOptions | DiffusionOptions;

const BLACK_AND_WHITE: ImagePalette = [
  [0, 0, 0],
  [1, 1, 1],
];

// [dx, dy, weight] for each neighbour that receives part of the error.
type Kernel = readonly (readonly [number, number, number])[];

const KERNELS = {
  atkinson: [
    [1, 0, 1 / 8],
    [2, 0, 1 / 8],
    [-1, 1, 1 / 8],
    [0, 1, 1 / 8],
    [1, 1, 1 / 8],
    [0, 2, 1 / 8],
  ],
  "floyd-steinberg": [
    [1, 0, 7 / 16],
    [-1, 1, 3 / 16],
    [0, 1, 5 / 16],
    [1, 1, 1 / 16],
  ],
  "sierra-lite": [
    [1, 0, 2 / 4],
    [-1, 1, 1 / 4],
    [0, 1, 1 / 4],
  ],
} as const satisfies Record<DiffusionMethod, Kernel>;

interface PreparedPalette {
  readonly count: number;
  readonly r: Float64Array;
  readonly g: Float64Array;
  readonly b: Float64Array;
  readonly bytes: Uint8ClampedArray;
}

const preparePalette = (palette: ImagePalette): PreparedPalette => {
  const count = palette.length;
  const r = new Float64Array(count);
  const g = new Float64Array(count);
  const b = new Float64Array(count);
  const bytes = new Uint8ClampedArray(count * 3);
  for (let index = 0; index < count; index += 1) {
    const color = palette[index]!;
    const cr = color[0];
    const cg = color[1];
    const cb = color[2];
    r[index] = cr;
    g[index] = cg;
    b[index] = cb;
    const base = index * 3;
    bytes[base] = cr * 255;
    bytes[base + 1] = cg * 255;
    bytes[base + 2] = cb * 255;
  }
  return { b, bytes, count, g, r };
};

const nearest = (prepared: PreparedPalette, r: number, g: number, b: number): number => {
  const { count, r: pr, g: pg, b: pb } = prepared;
  if (count === 2) {
    const dr0 = r - pr[0]!;
    const dg0 = g - pg[0]!;
    const db0 = b - pb[0]!;
    const d0 = 0.3 * dr0 * dr0 + 0.59 * dg0 * dg0 + 0.11 * db0 * db0;
    const dr1 = r - pr[1]!;
    const dg1 = g - pg[1]!;
    const db1 = b - pb[1]!;
    const d1 = 0.3 * dr1 * dr1 + 0.59 * dg1 * dg1 + 0.11 * db1 * db1;
    return d1 < d0 ? 1 : 0;
  }
  let best = 0;
  let bestDistance = Infinity;
  for (let index = 0; index < count; index += 1) {
    const dr = r - pr[index]!;
    const dg = g - pg[index]!;
    const db = b - pb[index]!;
    // Weighted towards green, as the eye is.
    const distance = 0.3 * dr * dr + 0.59 * dg * dg + 0.11 * db * db;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = index;
    }
  }
  return best;
};

const ditherOrdered = (
  image: PixelBuffer,
  method: OrderedMethod,
  palette: ImagePalette,
  bias: number,
): Uint8ClampedArray<ArrayBuffer> => {
  const { data, width, height } = image;
  const out = new Uint8ClampedArray(data.length);
  const map = getThresholdMap(method);
  const { size, thresholds } = map;
  const sizeMask = size - 1;
  const isPow2 = (size & sizeMask) === 0;
  const prepared = preparePalette(palette);
  const { bytes } = prepared;
  // Spread the threshold over one step between palette colours.
  const spread = 1 / (palette.length - 1);
  let offset = 0;
  for (let y = 0; y < height; y += 1) {
    const rowOffset = (isPow2 ? y & sizeMask : y % size) * size;
    for (let x = 0; x < width; x += 1) {
      const threshold = thresholds[rowOffset + (isPow2 ? x & sizeMask : x % size)] ?? 0.5;
      const shift = (0.5 - threshold) * spread + bias;
      const r = (data[offset] ?? 0) / 255 + shift;
      const g = (data[offset + 1] ?? 0) / 255 + shift;
      const b = (data[offset + 2] ?? 0) / 255 + shift;
      const base = nearest(prepared, r, g, b) * 3;
      out[offset] = bytes[base]!;
      out[offset + 1] = bytes[base + 1]!;
      out[offset + 2] = bytes[base + 2]!;
      out[offset + 3] = data[offset + 3] ?? 255;
      offset += 4;
    }
  }
  return out;
};

/** Pass one pixel's rounding error on to its unvisited neighbours without per-pixel allocations. */
const spreadError = (
  work: Float32Array,
  width: number,
  height: number,
  x: number,
  y: number,
  reverse: boolean,
  kernel: Kernel,
  er: number,
  eg: number,
  eb: number,
) => {
  for (let k = 0; k < kernel.length; k += 1) {
    const tap = kernel[k]!;
    const nx = reverse ? x - tap[0] : x + tap[0];
    const ny = y + tap[1];
    if (nx < 0 || nx >= width || ny >= height) {
      continue;
    }
    const weight = tap[2];
    const target = (ny * width + nx) * 3;
    work[target] = work[target]! + er * weight;
    work[target + 1] = work[target + 1]! + eg * weight;
    work[target + 2] = work[target + 2]! + eb * weight;
  }
};

const ditherDiffusion = (
  image: PixelBuffer,
  kernel: Kernel,
  palette: ImagePalette,
  bias: number,
  serpentine: boolean,
): Uint8ClampedArray<ArrayBuffer> => {
  const { data, width, height } = image;
  const out = new Uint8ClampedArray(data.length);
  const pixelCount = width * height;
  const work = new Float32Array(pixelCount * 3);
  for (let src = 0, dst = 0; dst < work.length; src += 4, dst += 3) {
    work[dst] = (data[src] ?? 0) / 255 + bias;
    work[dst + 1] = (data[src + 1] ?? 0) / 255 + bias;
    work[dst + 2] = (data[src + 2] ?? 0) / 255 + bias;
  }

  const prepared = preparePalette(palette);
  const { r: pr, g: pg, b: pb, bytes } = prepared;

  for (let y = 0; y < height; y += 1) {
    const reverse = serpentine && (y & 1) === 1;
    const rowStart = y * width;
    for (let step = 0; step < width; step += 1) {
      const x = reverse ? width - 1 - step : step;
      const index = rowStart + x;
      const workIndex = index * 3;
      const r = work[workIndex]!;
      const g = work[workIndex + 1]!;
      const b = work[workIndex + 2]!;
      const best = nearest(prepared, r, g, b);
      const byteBase = best * 3;
      const outIndex = index * 4;
      out[outIndex] = bytes[byteBase]!;
      out[outIndex + 1] = bytes[byteBase + 1]!;
      out[outIndex + 2] = bytes[byteBase + 2]!;
      out[outIndex + 3] = data[outIndex + 3] ?? 255;

      spreadError(
        work,
        width,
        height,
        x,
        y,
        reverse,
        kernel,
        r - pr[best]!,
        g - pg[best]!,
        b - pb[best]!,
      );
    }
  }
  return out;
};

const DEFAULT_OPTIONS: DiffuseOptions = { method: "floyd-steinberg" };

/**
 * Dither an image to a palette. Returns a new `ImageData` the same size;
 * `image` is not modified. Default: Floyd–Steinberg in black and white.
 */
export const ditherImage = (
  image: PixelBuffer,
  options: DiffuseOptions = DEFAULT_OPTIONS,
): ImageData => {
  const palette = options.palette ?? BLACK_AND_WHITE;
  const bias = 0.5 - (options.threshold ?? 0.5);
  let data: Uint8ClampedArray<ArrayBuffer>;
  switch (options.method) {
    case "bayer4":
    case "bayer8":
    case "blue-noise": {
      data = ditherOrdered(image, options.method, palette, bias);
      break;
    }
    case "floyd-steinberg":
    case "atkinson":
    case "sierra-lite": {
      data = ditherDiffusion(
        image,
        KERNELS[options.method],
        palette,
        bias,
        options.serpentine ?? true,
      );
      break;
    }
    default: {
      const exhaustive: never = options;
      return exhaustive;
    }
  }
  return new ImageData(data, image.width, image.height);
};
