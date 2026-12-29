import { LruCache } from "../lru.js";
import { cssColor } from "./tokens.js";
import type { DitherColor, Rgba } from "./tokens.js";

// OpenPost cells are 2 CSS pixels unless `--dither-cell` says otherwise.
const DEFAULT_CELL = 2;
const MAX_HOST_COLOR_CACHE = 64;
const MAX_PARSED_COLOR_CACHE = 64;
const FALLBACK_COLOR: Rgba = Object.freeze([0, 0, 0, 1] as const);

interface HostColorCache {
  revision: number;
  scopeKey: string;
  entries: LruCache<string, Rgba>;
}

let probe: CanvasRenderingContext2D | null = null;
let probeDocument: Document | null = null;
let themeRevision = 0;
let observedRoot: Element | null = null;
let lastRootSignature = "";
const hostCaches = new WeakMap<Element, HostColorCache>();
const parsedColorCache = new LruCache<string, Rgba>(MAX_PARSED_COLOR_CACHE);

const getProbe = () => {
  if (probeDocument !== document) {
    probe = null;
    probeDocument = document;
    parsedColorCache.clear();
  }
  if (!probe) {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    probe = canvas.getContext("2d", { willReadFrequently: true });
  }
  return probe;
};

const readRootSignature = (root: Element | null): string => {
  if (!root || typeof root.getAttribute !== "function") return "";
  return `${root.getAttribute("class") ?? ""}\0${root.getAttribute("style") ?? ""}\0${root.getAttribute("data-theme") ?? ""}\0${root.getAttribute("data-theme-id") ?? ""}\0${root.getAttribute("data-theme-decoration") ?? ""}`;
};

const syncThemeRevision = (): number => {
  const root = typeof document !== "undefined" ? (document.documentElement ?? null) : null;
  const signature = readRootSignature(root);
  if (root !== observedRoot || signature !== lastRootSignature) {
    observedRoot = root;
    lastRootSignature = signature;
    themeRevision += 1;
  }
  return themeRevision;
};

const readHostScopeKey = (host: Element, root: Element | null): string => {
  if (host === root || typeof host.getAttribute !== "function") return "";
  return `${host.getAttribute("class") ?? ""}\0${host.getAttribute("style") ?? ""}`;
};

const getHostCache = (
  host: Element,
  root: Element | null,
  revision: number,
): LruCache<string, Rgba> => {
  const scopeKey = readHostScopeKey(host, root);
  let bucket = hostCaches.get(host);
  if (!bucket) {
    bucket = { entries: new LruCache<string, Rgba>(MAX_HOST_COLOR_CACHE), revision, scopeKey };
    hostCaches.set(host, bucket);
  } else if (bucket.revision !== revision || bucket.scopeKey !== scopeKey) {
    bucket.entries.clear();
    bucket.revision = revision;
    bucket.scopeKey = scopeKey;
  }
  return bucket.entries;
};

/**
 * Resolve a colour to sRGB. CSS variables resolve in the context of `el`
 * (the document root by default), so scoped overrides apply. Any format
 * the browser understands works, including oklch, because the colour is
 * painted into a 1x1 canvas and read back.
 */
export const resolveColor = (value: DitherColor, el?: Element | null): Rgba => {
  const root = typeof document !== "undefined" ? (document.documentElement ?? null) : null;
  const host = el ?? root;
  const revision = syncThemeRevision();
  const css = cssColor(value);
  const cache = host ? getHostCache(host, root, revision) : null;
  const cached = cache?.get(css);
  if (cached !== undefined) {
    return cached;
  }

  const context = getProbe();
  if (!context) {
    return FALLBACK_COLOR;
  }

  const span = document.createElement("span");
  span.style.color = css;
  span.style.display = "none";
  host?.append(span);
  const { color } = getComputedStyle(span);
  span.remove();

  if (typeof color === "string" && color.length > 0) {
    const parsed = parsedColorCache.get(color);
    if (parsed !== undefined) {
      cache?.set(css, parsed);
      return parsed;
    }
  }

  context.clearRect(0, 0, 1, 1);
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0, a = 0] = context.getImageData(0, 0, 1, 1).data;
  const resolved: Rgba = Object.freeze([r / 255, g / 255, b / 255, a / 255] as const);
  if (typeof color === "string" && color.length > 0) {
    parsedColorCache.set(color, resolved);
  }
  cache?.set(css, resolved);
  return resolved;
};

/** The dither cell size in CSS pixels, read from `--dither-cell` on `el`. */
export const readDitherCell = (el?: Element | null): number => {
  const host = el ?? document.documentElement;
  const value = Number.parseFloat(getComputedStyle(host).getPropertyValue("--dither-cell"));
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_CELL;
};

const themeListeners = new Set<() => void>();
let themeObserver: MutationObserver | null = null;

/**
 * Call `listener` whenever the class or style of `<html>` changes, which is
 * how next-themes and most theme switchers swap palettes. One observer is
 * shared by every subscriber. Returns the unsubscribe function.
 */
export const subscribeToTheme = (listener: () => void): (() => void) => {
  themeListeners.add(listener);
  if (!themeObserver && typeof MutationObserver !== "undefined") {
    themeObserver = new MutationObserver(() => {
      observedRoot = typeof document !== "undefined" ? (document.documentElement ?? null) : null;
      lastRootSignature = readRootSignature(observedRoot);
      themeRevision += 1;
      for (const notify of themeListeners) {
        notify();
      }
    });
    themeObserver.observe(document.documentElement, {
      attributeFilter: ["class", "style", "data-theme", "data-theme-id", "data-theme-decoration"],
      attributes: true,
    });
  }
  return () => {
    themeListeners.delete(listener);
    if (themeListeners.size === 0) {
      themeObserver?.disconnect();
      themeObserver = null;
    }
  };
};

/**
 * Resolve `names` now and again whenever the theme changes. Returns the
 * unsubscribe function. Framework adapters wrap this in their own state.
 */
export const watchDitherColors = (
  names: readonly DitherColor[],
  el: Element | null | undefined,
  onChange: (colors: readonly Rgba[]) => void,
): (() => void) => {
  const read = () => onChange(names.map((name) => resolveColor(name, el)));
  read();
  return subscribeToTheme(read);
};
