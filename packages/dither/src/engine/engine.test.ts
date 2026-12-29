import { afterEach, describe, expect, test } from "bun:test";
import { gradientMask, gradientSvg, ditherThreshold, type DitherDirection } from "../paint";
import { resolveColor, subscribeToTheme } from "./color";
import { DITHER_METHODS, ditherImage, type ImagePalette } from "./diffuse";
import { ditherMask, ditherPath } from "./mask";
import { DITHER_MATRICES, getThresholdMap } from "./matrices";
import { watchReducedMotion } from "./motion";
import { ditherMaskStyle, fillPatternSpec } from "./pattern";
import { ditherRamp, fillStyle, styleString } from "./style";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanups.splice(0).reverse()) dispose();
});

function referenceDitherPath(level: number, matrix: (typeof DITHER_MATRICES)[number]): string {
  const { size, thresholds } = getThresholdMap(matrix);
  let path = "";
  for (let y = 0; y < size; y += 1) {
    let start = -1;
    for (let x = 0; x <= size; x += 1) {
      const inked = x < size && level > (thresholds[y * size + x] ?? 1);
      if (inked && start === -1) start = x;
      else if (!inked && start !== -1) {
        path += `M${start} ${y}h${x - start}v1h${start - x}z`;
        start = -1;
      }
    }
  }
  return path;
}

function referenceGradientSvg({
  length = 64,
  direction = "down" as DitherDirection,
  intensity = 0,
  kind = "surface" as "button" | "surface",
  start = 0.15,
  ink = "white",
} = {}): string {
  const horizontal = direction === "left" || direction === "right";
  const reverse = direction === "up" || direction === "left";
  const rows = Math.max(1, Math.ceil(length / 2));
  const pixels: string[] = [];
  for (let row = 0; row < rows; row++) {
    const fraction = (row + 0.5) / rows;
    const position = reverse ? 1 - fraction : fraction;
    const density =
      kind === "button" ? Math.max(0, Math.min(1, (position - start) / (0.85 - start))) : position;
    for (let column = 0; column < 4; column++) {
      const x = horizontal ? row : column;
      const y = horizontal ? column : row;
      const coverage =
        kind === "button"
          ? density + 0.4 * intensity * density * (1 - density)
          : density + 0.1 * intensity;
      const lit = coverage > ditherThreshold(x, y);
      const strength = (0.3 + density * 0.7) * (1 + 0.22 * intensity);
      const alpha = kind === "button" ? (lit ? 1 : 0) : Math.min(1, strength * (lit ? 1 : 0.4));
      pixels.push(
        `<rect x="${x * 2}" y="${y * 2}" width="2" height="2" fill-opacity="${alpha.toFixed(3)}"/>`,
      );
    }
  }
  const width = horizontal ? rows * 2 : 8;
  const height = horizontal ? 8 : rows * 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" shape-rendering="crispEdges"><g fill="${ink.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`)}">${pixels.join("")}</g></svg>`;
}

describe("ditherPath and ditherMask quantization and caching", () => {
  test("matches brute-force threshold comparison across all matrices and boundary levels", () => {
    for (const matrix of DITHER_MATRICES) {
      const { steps } = getThresholdMap(matrix);
      const levels = [
        -1,
        0,
        0.5 / steps - 1e-12,
        0.5 / steps,
        0.5 / steps + 1e-12,
        1 / steps,
        0.5,
        (steps - 0.5) / steps,
        (steps - 0.5) / steps + 1e-12,
        1,
        2,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
      ];
      for (const level of levels) {
        expect(ditherPath(level, matrix)).toBe(referenceDitherPath(level, matrix));
      }
    }
  });

  test("ditherMask and ditherMaskStyle reuse cached values for equivalent quantized levels", () => {
    // For bayer4 (16 steps), 0.5 and 0.51 both sit in bucket 8 (between 7.5/16 and 8.5/16).
    const maskA = ditherMask(0.5, { matrix: "bayer4", cell: 2 });
    const maskB = ditherMask(0.51, { matrix: "bayer4", cell: 2 });
    expect(maskA).toBe(maskB);

    const styleA = ditherMaskStyle(0.5, { matrix: "bayer4", cell: 2 });
    const styleB = ditherMaskStyle(0.51, { matrix: "bayer4", cell: 2 });
    expect(styleA).toBe(styleB);
    expect(styleA["mask-size"]).toBe("8px");
  });

  test("fillPatternSpec, ditherRamp, fillStyle, and styleString produce exact geometry and CSS", () => {
    for (const edge of ["top", "bottom", "left", "right"] as const) {
      const spec = fillPatternSpec({
        fill: "gradient",
        cell: 2,
        ramp: { edge, at: 50, length: 16, extent: 32 },
      });
      const tile = ditherRamp({ edge, length: 8, extent: 16, from: 1, to: 0.0625 });
      expect(spec.path).toBe(tile.path);
      expect(spec.width).toBe(tile.width * 2);
      expect(spec.height).toBe(tile.height * 2);
    }

    const dottedA = fillStyle("dotted", { color: "ink", cell: 2 });
    const dottedB = fillStyle("dotted", { color: "blue", cell: 2 });
    expect(dottedA["mask-image"]).toBe(dottedB["mask-image"]);

    expect(styleString({ a: "1", b: "2" }, undefined, { c: "3" })).toBe("a: 1; b: 2; c: 3");
  });
});

describe("resolveColor caching, invalidation, and fallback", () => {
  test("caches resolved tokens per theme revision and invalidates on <html> attribute change", () => {
    let spanCreates = 0;
    let getImageDataCalls = 0;
    let observerCreates = 0;
    let observerActive = 0;
    let observerCallback: MutationCallback | null = null;
    let themeColor = "rgb(10, 20, 30)";

    const rootAttrs = new Map<string, string>([["class", "light"]]);
    const root = {
      getAttribute: (name: string) => rootAttrs.get(name) ?? null,
      setAttribute: (name: string, value: string) => rootAttrs.set(name, value),
      append() {},
    };

    const canvasContext = {
      fillStyle: "",
      clearRect() {},
      fillRect() {},
      getImageData() {
        getImageDataCalls += 1;
        const match = this.fillStyle.match(/\d+/g)?.map(Number) ?? [0, 0, 0];
        return { data: new Uint8ClampedArray([match[0] ?? 0, match[1] ?? 0, match[2] ?? 0, 255]) };
      },
    };

    const globals = {
      document: {
        documentElement: root,
        createElement: (tag: string) => {
          if (tag === "canvas") {
            return { width: 0, height: 0, getContext: () => canvasContext };
          }
          spanCreates += 1;
          return { style: { color: "", display: "" }, remove() {} };
        },
      },
      getComputedStyle: () => ({ color: themeColor }),
      MutationObserver: class {
        private active = true;
        constructor(callback: MutationCallback) {
          observerCreates += 1;
          observerActive += 1;
          observerCallback = callback;
        }
        observe() {}
        disconnect() {
          if (this.active) {
            this.active = false;
            observerActive -= 1;
          }
        }
      },
    };

    for (const [key, value] of Object.entries(globals)) {
      const original = Object.getOwnPropertyDescriptor(globalThis, key);
      cleanups.push(() => {
        if (original) Object.defineProperty(globalThis, key, original);
        else Reflect.deleteProperty(globalThis, key);
      });
      Object.defineProperty(globalThis, key, { configurable: true, value });
    }

    const first = resolveColor("ink");
    const second = resolveColor("ink");
    expect(first).toBe(second);
    expect(first).toEqual([10 / 255, 20 / 255, 30 / 255, 1]);
    expect(spanCreates).toBe(1);
    expect(getImageDataCalls).toBe(1);

    // Changing <html> class invalidates the cache even without an active subscriber.
    themeColor = "rgb(200, 100, 50)";
    root.setAttribute("class", "dark");
    const dark = resolveColor("ink");
    expect(dark).toEqual([200 / 255, 100 / 255, 50 / 255, 1]);
    expect(spanCreates).toBe(2);

    // Subscribing shares 1 observer across multiple listeners and invalidates on mutation.
    let notified = 0;
    const unsubA = subscribeToTheme(() => {
      notified += 1;
    });
    const unsubB = subscribeToTheme(() => {
      notified += 1;
    });
    cleanups.push(unsubA, unsubB);
    expect(observerCreates).toBe(1);
    expect(observerActive).toBe(1);

    themeColor = "rgb(5, 6, 7)";
    observerCallback?.([], {} as MutationObserver);
    expect(notified).toBe(2);
    expect(resolveColor("ink")).toEqual([5 / 255, 6 / 255, 7 / 255, 1]);
    expect(spanCreates).toBe(3);

    unsubA();
    expect(observerActive).toBe(1);
    unsubB();
    expect(observerActive).toBe(0);
  });

  test("returns [0, 0, 0, 1] fallback without creating DOM probes when 2D canvas is unavailable", () => {
    let spanCreates = 0;
    const globals = {
      document: {
        documentElement: { getAttribute: () => null, append() {} },
        createElement: (tag: string) => {
          if (tag === "canvas") return { width: 0, height: 0, getContext: () => null };
          spanCreates += 1;
          return { style: {}, remove() {} };
        },
      },
      getComputedStyle: () => ({ color: "rgb(255, 0, 0)" }),
    };

    for (const [key, value] of Object.entries(globals)) {
      const original = Object.getOwnPropertyDescriptor(globalThis, key);
      cleanups.push(() => {
        if (original) Object.defineProperty(globalThis, key, original);
        else Reflect.deleteProperty(globalThis, key);
      });
      Object.defineProperty(globalThis, key, { configurable: true, value });
    }

    expect(resolveColor("ink")).toEqual([0, 0, 0, 1]);
    expect(spanCreates).toBe(0);
  });
});

describe("watchReducedMotion refcounted sharing", () => {
  test("shares one MediaQueryList listener across subscribers and cleans up on last unsubscribe", () => {
    let matchMediaCalls = 0;
    let activeListeners = 0;
    const target = new EventTarget();
    const baseAdd = target.addEventListener.bind(target);
    const baseRemove = target.removeEventListener.bind(target);
    const mql = Object.assign(target, {
      matches: false,
      addEventListener(type: string, listener: EventListenerOrEventListenerObject | null) {
        if (type === "change") activeListeners += 1;
        baseAdd(type, listener);
      },
      removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null) {
        if (type === "change") activeListeners -= 1;
        baseRemove(type, listener);
      },
    });
    const original = Object.getOwnPropertyDescriptor(globalThis, "window");
    cleanups.push(() => {
      if (original) Object.defineProperty(globalThis, "window", original);
      else Reflect.deleteProperty(globalThis, "window");
    });
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        matchMedia: () => {
          matchMediaCalls += 1;
          return mql;
        },
      },
    });

    const seen: boolean[] = [];
    const u1 = watchReducedMotion((v) => seen.push(v));
    const u2 = watchReducedMotion((v) => seen.push(v));
    expect(matchMediaCalls).toBe(1);
    expect(activeListeners).toBe(1);

    mql.matches = true;
    mql.dispatchEvent(new Event("change"));
    expect(seen).toEqual([true, true]);

    u1();
    expect(activeListeners).toBe(1);
    u2();
    expect(activeListeners).toBe(0);
  });
});

describe("paint.ts byte-for-byte identity", () => {
  test("gradientSvg and gradientMask match the reference output across all variants", () => {
    const directions: DitherDirection[] = ["up", "down", "left", "right"];
    const kinds = ["surface", "button"] as const;
    for (const kind of kinds) {
      for (const direction of directions) {
        for (const intensity of [0, 0.45, 1, 1.5]) {
          for (const length of [1, 35, 44, 64]) {
            const actual = gradientSvg({
              kind,
              direction,
              intensity,
              length,
              start: 0.25,
              ink: kind === "button" ? "currentColor&\"<>'" : "white",
            });
            const expected = referenceGradientSvg({
              kind,
              direction,
              intensity,
              length,
              start: 0.25,
              ink: kind === "button" ? "currentColor&\"<>'" : "white",
            });
            expect(actual).toBe(expected);
          }
        }
      }
    }
    expect(gradientMask({ kind: "button", length: 44 })).toBe(
      `url("data:image/svg+xml,${encodeURIComponent(referenceGradientSvg({ kind: "button", length: 44 }))}")`,
    );
  });
});

describe("diffuse.ts pixel accuracy", () => {
  test("dithers 2-color and multi-color palettes deterministically across all 6 methods", () => {
    if (typeof globalThis.ImageData === "undefined") {
      const original = Object.getOwnPropertyDescriptor(globalThis, "ImageData");
      cleanups.push(() => {
        if (original) Object.defineProperty(globalThis, "ImageData", original);
        else Reflect.deleteProperty(globalThis, "ImageData");
      });
      Object.defineProperty(globalThis, "ImageData", {
        configurable: true,
        value: class {
          constructor(
            public readonly data: Uint8ClampedArray,
            public readonly width: number,
            public readonly height: number,
          ) {}
        },
      });
    }

    const width = 16;
    const height = 12;
    const input = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const i = (y * width + x) * 4;
        input[i] = Math.round((x / (width - 1)) * 255);
        input[i + 1] = Math.round((y / (height - 1)) * 255);
        input[i + 2] = Math.round(((x + y) / (width + height - 2)) * 255);
        input[i + 3] = 200;
      }
    }

    const multiPalette: ImagePalette = [
      [0, 0, 0],
      [1, 0, 0],
      [0, 1, 0],
      [1, 1, 1],
    ];

    const refNearest = (palette: ImagePalette, r: number, g: number, b: number) => {
      let best = 0;
      let bestDistance = Infinity;
      for (let i = 0; i < palette.length; i += 1) {
        const c = palette[i]!;
        const dr = r - c[0];
        const dg = g - c[1];
        const db = b - c[2];
        const d = 0.3 * dr * dr + 0.59 * dg * dg + 0.11 * db * db;
        if (d < bestDistance) {
          bestDistance = d;
          best = i;
        }
      }
      return best;
    };

    const refDiffusion = (
      palette: ImagePalette,
      kernel: readonly (readonly [number, number, number])[],
      serpentine: boolean,
    ) => {
      const out = new Uint8ClampedArray(input.length);
      const work = new Float32Array(width * height * 3);
      for (let index = 0; index < width * height; index += 1) {
        for (let channel = 0; channel < 3; channel += 1) {
          work[index * 3 + channel] = (input[index * 4 + channel] ?? 0) / 255;
        }
      }
      for (let y = 0; y < height; y += 1) {
        const reverse = serpentine && y % 2 === 1;
        for (let step = 0; step < width; step += 1) {
          const x = reverse ? width - 1 - step : step;
          const index = y * width + x;
          const r = work[index * 3]!;
          const g = work[index * 3 + 1]!;
          const b = work[index * 3 + 2]!;
          const color = palette[refNearest(palette, r, g, b)]!;
          out[index * 4] = color[0] * 255;
          out[index * 4 + 1] = color[1] * 255;
          out[index * 4 + 2] = color[2] * 255;
          out[index * 4 + 3] = input[index * 4 + 3]!;
          const error = [r - color[0], g - color[1], b - color[2]] as const;
          for (const [dx, dy, weight] of kernel) {
            const nx = reverse ? x - dx : x + dx;
            const ny = y + dy;
            if (nx < 0 || nx >= width || ny >= height) continue;
            const target = (ny * width + nx) * 3;
            for (let c = 0; c < 3; c += 1) {
              work[target + c] = work[target + c]! + error[c]! * weight;
            }
          }
        }
      }
      return out;
    };

    const refOrdered = (palette: ImagePalette, method: "bayer4" | "bayer8" | "blue-noise") => {
      const out = new Uint8ClampedArray(input.length);
      const map = getThresholdMap(method);
      const spread = 1 / (palette.length - 1);
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const offset = (y * width + x) * 4;
          const threshold = map.thresholds[(y % map.size) * map.size + (x % map.size)] ?? 0.5;
          const shift = (0.5 - threshold) * spread;
          const r = input[offset]! / 255 + shift;
          const g = input[offset + 1]! / 255 + shift;
          const b = input[offset + 2]! / 255 + shift;
          const color = palette[refNearest(palette, r, g, b)]!;
          out[offset] = color[0] * 255;
          out[offset + 1] = color[1] * 255;
          out[offset + 2] = color[2] * 255;
          out[offset + 3] = input[offset + 3]!;
        }
      }
      return out;
    };

    const kernels = {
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
    } as const;

    const bwPalette: ImagePalette = [
      [0, 0, 0],
      [1, 1, 1],
    ];

    for (const method of DITHER_METHODS) {
      for (const palette of [bwPalette, multiPalette] as const) {
        if (method === "bayer4" || method === "bayer8" || method === "blue-noise") {
          const actual = ditherImage({ data: input, width, height }, { method, palette });
          expect(actual.data).toEqual(refOrdered(palette, method));
        } else {
          for (const serpentine of [true, false]) {
            const actual = ditherImage(
              { data: input, width, height },
              { method, palette, serpentine },
            );
            expect(actual.data).toEqual(refDiffusion(palette, kernels[method], serpentine));
          }
        }
      }
    }
  });
});
