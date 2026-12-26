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
const maskCache = new Map<string, string>();
const themeWatchers = new Set<() => void>();
const resizeTargets = new WeakMap<Element, ResizeTarget>();
const pendingTargets = new Set<ResizeTarget>();
let themeObserver: MutationObserver | null = null;
let sharedResizeObserver: ResizeObserver | null = null;
let pendingFrame = 0;
let cachedButtonStart: number | null = null;

function cachedGradientMask(options: GradientOptions): string {
  const key = `${options.kind ?? "surface"}:${options.direction ?? "down"}:${options.length ?? 64}:${Math.round((options.start ?? 0.15) * 100)}:${Math.round((options.intensity ?? 0) * 100)}`;
  const hit = maskCache.get(key);
  if (hit !== undefined) return hit;
  const value = gradientMask(options);
  if (maskCache.size >= MAX_MASK_CACHE) maskCache.clear();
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
  resizeTargets.set(node, target);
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
  sharedResizeObserver.observe(node);
}

function unobserveResize(node: HTMLElement | SVGElement, target: ResizeTarget): void {
  pendingTargets.delete(target);
  resizeTargets.delete(node);
  sharedResizeObserver?.unobserve(node);
}

function subscribeThemeButton(callback: () => void): () => void {
  themeWatchers.add(callback);
  if (
    !themeObserver &&
    typeof document !== "undefined" &&
    typeof MutationObserver !== "undefined"
  ) {
    themeObserver = new MutationObserver(() => {
      cachedButtonStart = null;
      for (const listener of themeWatchers) listener();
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

function isSurfaceActive(node: HTMLElement | SVGElement, options: SurfaceOptions): boolean {
  if (options.enabled === false) return false;
  if (options.kind !== "button") return true;
  if (node.getAttribute("data-dither-button") === "always") return true;
  const intent = node.getAttribute("data-action-intent");
  if (intent && intent !== "focal" && intent !== "primary" && intent !== "ordinary") {
    return false;
  }
  if (
    typeof document !== "undefined" &&
    document.documentElement.getAttribute("data-theme-button") === "dither"
  ) {
    return true;
  }
  if (node.closest('[data-theme-button="dither"]')) return true;
  if (!options.interactive && node.querySelector('[data-dither-button="always"]')) return true;
  return false;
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
  let active = false;
  let pendingSizeValue = "";
  let appliedSizeValue = "";
  let appliedMaskValue = "";
  let interaction: HTMLElement | SVGElement | null = null;
  let reduced: MediaQueryList | null = null;
  let hover: MediaQueryList | null = null;
  let stateObserver: MutationObserver | null = null;

  const disabled = () => node.matches(':disabled, [aria-disabled="true"]');
  const paint = () => {
    if (!length) return;
    const mask = cachedGradientMask({ ...options, length, intensity, start });
    if (mask === appliedMaskValue) return;
    appliedMaskValue = mask;
    node.style.setProperty("--dither-mask", mask);
  };
  const tick = (time: number) => {
    const elapsed = previousTime ? Math.min(time - previousTime, 64) : 16;
    previousTime = time;
    intensity += (target - intensity) * (1 - Math.exp(-elapsed / 60));
    if (Math.abs(target - intensity) < 0.01) intensity = target;
    paint();
    frame = intensity === target ? 0 : requestAnimationFrame(tick);
  };
  const settle = () => {
    if (!active || !interaction || !reduced) return;
    const enabled =
      options.interactive &&
      !disabled() &&
      getComputedStyle(node).getPropertyValue("--dither-enabled").trim() === "1";
    target = enabled
      ? pressed
        ? 1.5
        : hovered || interaction.matches(":focus-visible")
          ? 1
          : 0
      : 0;
    if (reduced.matches) {
      cancelAnimationFrame(frame);
      frame = 0;
      intensity = target;
      paint();
    } else if (!frame && intensity !== target) {
      previousTime = 0;
      frame = requestAnimationFrame(tick);
    }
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
        node instanceof SVGGraphicsElement && node.ownerSVGElement ? node.getScreenCTM() : null;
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
    hovered = Boolean(hover?.matches);
    settle();
  };
  const leave = () => {
    hovered = false;
    pressed = false;
    settle();
  };
  const down = () => {
    pressed = true;
    settle();
  };
  const up = () => {
    if (!pressed) return;
    pressed = false;
    settle();
  };
  const keydown = (event: Event) => {
    if (event instanceof KeyboardEvent && [" ", "Enter"].includes(event.key)) down();
  };
  const events: [string, EventListener][] = [
    ["pointerenter", enter],
    ["pointerleave", leave],
    ["pointerdown", down],
    ["pointercancel", leave],
    ["focus", settle],
    ["blur", leave],
    ["keydown", keydown],
  ];

  const activate = () => {
    if (active) return;
    active = true;
    interaction = node.closest<HTMLElement | SVGElement>("[data-dither-interaction]") ?? node;
    reduced = matchMedia("(prefers-reduced-motion: reduce)");
    hover = matchMedia("(hover: hover)");
    for (const [event, handler] of events) interaction.addEventListener(event, handler);
    window.addEventListener("pointerup", up);
    interaction.addEventListener("keyup", up);
    reduced.addEventListener("change", settle);
    // The shared observer's first report measures every surface after layout and before paint.
    observeResize(node, resizeTarget);
    stateObserver = new MutationObserver(settle);
    stateObserver.observe(node, {
      attributes: true,
      attributeFilter: ["disabled", "aria-disabled"],
    });
  };

  const deactivate = () => {
    if (!active) return;
    active = false;
    cancelAnimationFrame(frame);
    frame = 0;
    intensity = 0;
    target = 0;
    hovered = false;
    pressed = false;
    pendingSizeValue = "";
    unobserveResize(node, resizeTarget);
    stateObserver?.disconnect();
    stateObserver = null;
    if (interaction) {
      for (const [event, handler] of events) interaction.removeEventListener(event, handler);
      interaction.removeEventListener("keyup", up);
      interaction = null;
    }
    window.removeEventListener("pointerup", up);
    reduced?.removeEventListener("change", settle);
    reduced = null;
    hover = null;
    if (appliedMaskValue) {
      appliedMaskValue = "";
      node.style.removeProperty("--dither-mask");
    }
    if (appliedSizeValue) {
      appliedSizeValue = "";
      node.style.removeProperty("--dither-mask-size");
    }
  };

  const syncActive = () => {
    if (isSurfaceActive(node, options)) activate();
    else deactivate();
  };

  const unsubscribeTheme = subscribeThemeButton(syncActive);
  syncActive();

  return {
    update(next: SurfaceOptions) {
      const changedLayout = next.kind !== options.kind || next.direction !== options.direction;
      const changedInteraction = next.interactive !== options.interactive;
      const changedEnabled = next.enabled !== options.enabled;
      options = next;
      if (!changedLayout && !changedInteraction && !changedEnabled) return;
      const wasActive = active;
      syncActive();
      if (active && wasActive) {
        if (changedLayout) scheduleTargetResize(resizeTarget);
        if (changedInteraction) settle();
      }
    },
    destroy() {
      unsubscribeTheme();
      deactivate();
    },
  };
}
