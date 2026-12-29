import { LruCache } from "./lru.js";
import { DITHER_CELL_SIZE, gradientMask, type GradientOptions } from "./paint.js";

export interface SurfaceOptions extends Pick<GradientOptions, "direction" | "kind"> {
  interactive?: boolean;
  enabled?: boolean;
}

interface ResizeTarget {
  measure(entry?: ResizeObserverEntry): void;
  apply(): void;
}

const MAX_MASK_CACHE = 64;
const maskCache = new LruCache<string, string>(MAX_MASK_CACHE);
const themeWatchers = new Set<(rootDither: boolean) => void>();
const reducedMotionWatchers = new Set<() => void>();
const pointerUpWatchers = new Set<() => void>();
const resizeTargets = new WeakMap<Element, ResizeTarget>();
const pendingTargets = new Set<ResizeTarget>();

let themeObserver: MutationObserver | null = null;
let sharedResizeObserver: ResizeObserver | null = null;
let observedResizeCount = 0;
let reducedMotionQuery: MediaQueryList | null = null;
let hoverQuery: MediaQueryList | null = null;
let hoverSubscribers = 0;
let pendingFrame = 0;
let cachedButtonStart: number | null = null;

function quantizeHundredth(value: number): number {
  return Math.round(value * 100);
}

function buildMaskKey(
  kind: GradientOptions["kind"],
  direction: GradientOptions["direction"],
  length: number,
  startQ: number,
  intensityQ: number,
): string {
  const rows = Math.max(1, Math.ceil(length / DITHER_CELL_SIZE));
  return `${kind ?? "surface"}:${direction ?? "down"}:${rows}:${startQ}:${intensityQ}`;
}

function cachedGradientMask(key: string, options: GradientOptions): string {
  const hit = maskCache.get(key);
  if (hit !== undefined) return hit;
  const value = gradientMask(options);
  maskCache.set(key, value);
  return value;
}

function readButtonStart(node: HTMLElement | SVGElement): number {
  if (cachedButtonStart !== null) return cachedButtonStart;
  const root = typeof document !== "undefined" ? document.documentElement : node;
  const authored = parseFloat(getComputedStyle(root).getPropertyValue("--dither-button-start"));
  cachedButtonStart = authored >= 0 && authored < 0.85 ? authored : 0.15;
  return cachedButtonStart;
}

function queryMedia(query: string): MediaQueryList | null {
  if (typeof matchMedia === "function") return matchMedia(query);
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia(query);
  }
  return null;
}

const onReducedMotionChange = () => {
  for (const listener of reducedMotionWatchers) listener();
};

function subscribeReducedMotion(listener: () => void): () => void {
  reducedMotionWatchers.add(listener);
  if (!reducedMotionQuery) {
    reducedMotionQuery = queryMedia("(prefers-reduced-motion: reduce)");
    reducedMotionQuery?.addEventListener("change", onReducedMotionChange);
  }
  return () => {
    reducedMotionWatchers.delete(listener);
    if (reducedMotionWatchers.size === 0 && reducedMotionQuery) {
      reducedMotionQuery.removeEventListener("change", onReducedMotionChange);
      reducedMotionQuery = null;
    }
  };
}

function isReducedMotion(): boolean {
  if (reducedMotionQuery) return reducedMotionQuery.matches;
  return Boolean(queryMedia("(prefers-reduced-motion: reduce)")?.matches);
}

function retainHoverQuery(): () => void {
  hoverSubscribers += 1;
  if (!hoverQuery) {
    hoverQuery = queryMedia("(hover: hover)");
  }
  return () => {
    hoverSubscribers -= 1;
    if (hoverSubscribers <= 0) {
      hoverSubscribers = 0;
      hoverQuery = null;
    }
  };
}

const onWindowPointerUp = () => {
  for (const listener of pointerUpWatchers) listener();
};

function subscribePointerUp(listener: () => void): () => void {
  pointerUpWatchers.add(listener);
  if (pointerUpWatchers.size === 1 && typeof window !== "undefined") {
    window.addEventListener("pointerup", onWindowPointerUp);
  }
  return () => {
    pointerUpWatchers.delete(listener);
    if (pointerUpWatchers.size === 0 && typeof window !== "undefined") {
      window.removeEventListener("pointerup", onWindowPointerUp);
    }
  };
}

function flushPendingTargets(): void {
  pendingFrame = 0;
  if (pendingTargets.size === 0) return;
  const batch = [...pendingTargets];
  pendingTargets.clear();
  for (const target of batch) target.measure();
  for (const target of batch) target.apply();
}

function scheduleTargetResize(target: ResizeTarget): void {
  pendingTargets.add(target);
  if (!pendingFrame && typeof requestAnimationFrame !== "undefined") {
    pendingFrame = requestAnimationFrame(flushPendingTargets);
  }
}

function observeResize(node: HTMLElement | SVGElement, target: ResizeTarget): void {
  const alreadyObserved = resizeTargets.has(node);
  resizeTargets.set(node, target);
  if (!alreadyObserved) observedResizeCount += 1;
  if (typeof ResizeObserver === "undefined") return;
  if (!sharedResizeObserver) {
    sharedResizeObserver = new ResizeObserver((entries) => {
      const batch: ResizeTarget[] = [];
      // Read every entry before any style write so sibling surfaces never trigger style recalcs.
      for (const entry of entries) {
        const hit = resizeTargets.get(entry.target);
        if (!hit) continue;
        hit.measure(entry);
        batch.push(hit);
      }
      for (const hit of batch) hit.apply();
    });
  }
  if (!alreadyObserved) sharedResizeObserver.observe(node);
}

function unobserveResize(node: HTMLElement | SVGElement, target: ResizeTarget): void {
  pendingTargets.delete(target);
  if (pendingTargets.size === 0 && pendingFrame && typeof cancelAnimationFrame !== "undefined") {
    cancelAnimationFrame(pendingFrame);
    pendingFrame = 0;
  }
  if (!resizeTargets.delete(node)) return;
  observedResizeCount = Math.max(0, observedResizeCount - 1);
  sharedResizeObserver?.unobserve(node);
  if (observedResizeCount === 0 && sharedResizeObserver) {
    sharedResizeObserver.disconnect();
    sharedResizeObserver = null;
  }
}

function readRootThemeDither(): boolean {
  return (
    typeof document !== "undefined" &&
    document.documentElement?.getAttribute("data-theme-button") === "dither"
  );
}

function subscribeThemeButton(callback: (rootDither: boolean) => void): () => void {
  themeWatchers.add(callback);
  if (
    !themeObserver &&
    typeof document !== "undefined" &&
    document.documentElement &&
    typeof MutationObserver !== "undefined"
  ) {
    themeObserver = new MutationObserver((records) => {
      cachedButtonStart = null;
      const onlyClassChanged =
        Array.isArray(records) &&
        records.length > 0 &&
        records.every((record) => record.attributeName === "class");
      if (onlyClassChanged) return;
      const rootDither = readRootThemeDither();
      for (const listener of themeWatchers) listener(rootDither);
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme-button", "class"],
    });
  }
  return () => {
    themeWatchers.delete(callback);
    if (themeWatchers.size === 0 && themeObserver) {
      themeObserver.disconnect();
      themeObserver = null;
      cachedButtonStart = null;
    }
  };
}

function hasAlwaysButtonDescendant(node: HTMLElement | SVGElement): boolean {
  if (typeof node.childElementCount === "number" && node.childElementCount === 0) return false;
  return node.querySelector('[data-dither-button="always"]') !== null;
}

/** DOM lifecycle shared by Svelte actions and React effects. No frames run once settled. */
export function ditherSurface(node: HTMLElement | SVGElement, initial: SurfaceOptions = {}) {
  let options = initial;
  let length = 0;
  let start = 0.15;
  let intensity = 0;
  let target = 0;
  let frame = 0;
  let previousTime = 0;
  let hovered = false;
  let pressed = false;
  let focused = false;
  let active = false;
  let interactiveBound = false;
  let pendingSizeValue = "";
  let appliedSizeValue = "";
  let appliedMaskKey = "";
  let appliedMaskValue = "";
  let cachedAlwaysDescendant: boolean | null = null;
  let interaction: HTMLElement | SVGElement | null = null;
  let stateObserver: MutationObserver | null = null;
  let unsubscribeTheme: (() => void) | null = null;
  let unsubscribeReduced: (() => void) | null = null;
  let releaseHover: (() => void) | null = null;
  let unsubscribePointerUp: (() => void) | null = null;

  const disabled = () => node.matches(':disabled, [aria-disabled="true"]');

  const paint = () => {
    if (!length) return;
    const startQ = quantizeHundredth(start);
    const intensityQ = quantizeHundredth(intensity);
    const key = buildMaskKey(options.kind, options.direction, length, startQ, intensityQ);
    if (key === appliedMaskKey) return;
    const mask = cachedGradientMask(key, {
      ...(options.kind === undefined ? {} : { kind: options.kind }),
      ...(options.direction === undefined ? {} : { direction: options.direction }),
      length,
      start: startQ / 100,
      intensity: intensityQ / 100,
    });
    appliedMaskKey = key;
    if (mask === appliedMaskValue) return;
    appliedMaskValue = mask;
    node.style.setProperty("--dither-mask", mask);
  };

  const syncStateObserver = () => {
    const needObserver =
      active &&
      interactiveBound &&
      (hovered || pressed || focused || intensity !== 0 || target !== 0);
    if (needObserver) {
      if (!stateObserver && typeof MutationObserver !== "undefined") {
        stateObserver = new MutationObserver(settle);
        stateObserver.observe(node, {
          attributes: true,
          attributeFilter: ["disabled", "aria-disabled"],
        });
      }
    } else if (stateObserver) {
      stateObserver.disconnect();
      stateObserver = null;
    }
  };

  const releasePointerUp = () => {
    if (!unsubscribePointerUp) return;
    unsubscribePointerUp();
    unsubscribePointerUp = null;
  };

  const tick = (time: number) => {
    const elapsed = previousTime ? Math.min(time - previousTime, 64) : 16;
    previousTime = time;
    intensity += (target - intensity) * (1 - Math.exp(-elapsed / 60));
    if (Math.abs(target - intensity) < 0.01) intensity = target;
    paint();
    if (intensity === target) {
      frame = 0;
      syncStateObserver();
    } else {
      frame = requestAnimationFrame(tick);
    }
  };

  const settle = () => {
    if (!active || !interaction) return;
    const wanted =
      options.interactive && !disabled()
        ? pressed
          ? 1.5
          : hovered || interaction.matches(":focus-visible")
            ? 1
            : 0
        : 0;
    target =
      wanted > 0 && getComputedStyle(node).getPropertyValue("--dither-enabled").trim() === "1"
        ? wanted
        : 0;
    if (isReducedMotion()) {
      cancelAnimationFrame(frame);
      frame = 0;
      intensity = target;
      paint();
    } else if (!frame && intensity !== target) {
      previousTime = 0;
      frame = requestAnimationFrame(tick);
    }
    syncStateObserver();
  };

  const resizeTarget: ResizeTarget = {
    measure(entry?: ResizeObserverEntry) {
      if (!active) return;
      const horizontal = options.direction === "left" || options.direction === "right";
      const borderSize = entry?.borderBoxSize?.[0];
      if (borderSize) {
        length = Math.ceil(horizontal ? borderSize.inlineSize : borderSize.blockSize);
      } else {
        const box = node.getBoundingClientRect();
        length = Math.ceil(horizontal ? box.width : box.height);
      }
      const extent = Math.ceil(length / DITHER_CELL_SIZE) * DITHER_CELL_SIZE;
      if (options.kind === "button") start = readButtonStart(node);
      const transform =
        typeof SVGGraphicsElement !== "undefined" &&
        node instanceof SVGGraphicsElement &&
        node.ownerSVGElement
          ? node.getScreenCTM()
          : null;
      const scaleX = transform ? Math.hypot(transform.a, transform.b) || 1 : 1;
      const scaleY = transform ? Math.hypot(transform.c, transform.d) || 1 : 1;
      const width = (horizontal ? extent : DITHER_CELL_SIZE * 4) / scaleX;
      const height = (horizontal ? DITHER_CELL_SIZE * 4 : extent) / scaleY;
      pendingSizeValue = `${width}px ${height}px`;
    },
    apply() {
      if (!active) return;
      if (pendingSizeValue && pendingSizeValue !== appliedSizeValue) {
        appliedSizeValue = pendingSizeValue;
        node.style.setProperty("--dither-mask-size", pendingSizeValue);
      }
      paint();
    },
  };

  const enter = () => {
    hovered = Boolean(hoverQuery?.matches);
    settle();
  };
  const leave = () => {
    hovered = false;
    pressed = false;
    releasePointerUp();
    settle();
  };
  const focus = () => {
    focused = true;
    settle();
  };
  const blur = () => {
    hovered = false;
    pressed = false;
    focused = false;
    releasePointerUp();
    settle();
  };
  const down = () => {
    pressed = true;
    if (!unsubscribePointerUp) {
      unsubscribePointerUp = subscribePointerUp(up);
    }
    settle();
  };
  const up = () => {
    if (!pressed) return;
    pressed = false;
    releasePointerUp();
    settle();
  };
  const keydown = (event: Event) => {
    const key = (event as KeyboardEvent).key;
    if (key === " " || key === "Enter") down();
  };
  const events: [string, EventListener][] = [
    ["pointerenter", enter],
    ["pointerleave", leave],
    ["pointerdown", down],
    ["pointercancel", leave],
    ["focus", focus],
    ["blur", blur],
    ["keydown", keydown],
  ];

  const attachInteraction = () => {
    if (interactiveBound) return;
    interactiveBound = true;
    interaction = node.closest<HTMLElement | SVGElement>("[data-dither-interaction]") ?? node;
    unsubscribeReduced = subscribeReducedMotion(settle);
    releaseHover = retainHoverQuery();
    for (const [event, handler] of events) interaction.addEventListener(event, handler);
    interaction.addEventListener("keyup", up);
    if (interaction.matches(":focus-visible")) {
      focused = true;
      settle();
    }
  };

  const detachInteraction = (resetPaint: boolean) => {
    if (!interactiveBound) return;
    interactiveBound = false;
    cancelAnimationFrame(frame);
    frame = 0;
    const hadIntensity = intensity !== 0;
    intensity = 0;
    target = 0;
    hovered = false;
    pressed = false;
    focused = false;
    releasePointerUp();
    stateObserver?.disconnect();
    stateObserver = null;
    if (interaction) {
      for (const [event, handler] of events) interaction.removeEventListener(event, handler);
      interaction.removeEventListener("keyup", up);
      interaction = null;
    }
    unsubscribeReduced?.();
    unsubscribeReduced = null;
    releaseHover?.();
    releaseHover = null;
    if (resetPaint && hadIntensity) paint();
  };

  const activate = () => {
    if (active) return;
    active = true;
    if (options.interactive) attachInteraction();
    // The shared observer's first report measures every surface after layout and before paint.
    observeResize(node, resizeTarget);
  };

  const deactivate = () => {
    if (!active) return;
    active = false;
    pendingSizeValue = "";
    unobserveResize(node, resizeTarget);
    detachInteraction(false);
    appliedMaskKey = "";
    if (appliedMaskValue) {
      appliedMaskValue = "";
      node.style.removeProperty("--dither-mask");
    }
    if (appliedSizeValue) {
      appliedSizeValue = "";
      node.style.removeProperty("--dither-mask-size");
    }
  };

  const checkActive = (rootDither?: boolean): boolean => {
    if (options.enabled === false) return false;
    if (options.kind !== "button") return true;
    if (node.getAttribute("data-dither-button") === "always") return true;
    const intent = node.getAttribute("data-action-intent");
    if (intent && intent !== "focal" && intent !== "primary" && intent !== "ordinary") {
      return false;
    }
    if (rootDither ?? readRootThemeDither()) return true;
    if (node.closest('[data-theme-button="dither"]')) return true;
    if (!options.interactive) {
      if (cachedAlwaysDescendant === null) {
        cachedAlwaysDescendant = hasAlwaysButtonDescendant(node);
      }
      if (cachedAlwaysDescendant) return true;
    }
    return false;
  };

  const syncActive = (rootDither?: boolean) => {
    if (checkActive(rootDither)) activate();
    else deactivate();
  };

  const syncThemeSubscription = () => {
    if (options.kind === "button") {
      if (!unsubscribeTheme) {
        unsubscribeTheme = subscribeThemeButton(syncActive);
      }
    } else if (unsubscribeTheme) {
      unsubscribeTheme();
      unsubscribeTheme = null;
    }
  };

  syncThemeSubscription();
  syncActive();

  return {
    update(next: SurfaceOptions) {
      const changedLayout = next.kind !== options.kind || next.direction !== options.direction;
      const changedInteraction = Boolean(next.interactive) !== Boolean(options.interactive);
      const changedEnabled = next.enabled !== options.enabled;
      options = next;
      if (!changedLayout && !changedInteraction && !changedEnabled) return;
      cachedAlwaysDescendant = null;
      syncThemeSubscription();
      const wasActive = active;
      syncActive();
      if (active && wasActive) {
        if (changedLayout) scheduleTargetResize(resizeTarget);
        if (changedInteraction) {
          if (options.interactive) {
            attachInteraction();
            settle();
          } else {
            detachInteraction(true);
          }
        }
      }
    },
    destroy() {
      unsubscribeTheme?.();
      unsubscribeTheme = null;
      deactivate();
    },
  };
}
