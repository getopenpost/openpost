import { readDitherCell, subscribeToTheme } from "@openpost/dither/engine";
import type { FillVariant } from "@openpost/dither/engine";
import type { Attachment } from "svelte/attachments";
import { createSubscriber } from "svelte/reactivity";

/** One observer for every measured element, so a grid of cards resizes in a single callback. */
const sizeListeners = new Map<Element, (size: DOMRectReadOnly) => void>();
let sizeObserver: ResizeObserver | null = null;

const observeSize = (node: Element, listener: (size: DOMRectReadOnly) => void) => {
  sizeObserver ??= new ResizeObserver((entries) => {
    for (const entry of entries) sizeListeners.get(entry.target)?.(entry.contentRect);
  });
  sizeListeners.set(node, listener);
  sizeObserver.observe(node);
  return () => {
    sizeListeners.delete(node);
    sizeObserver?.unobserve(node);
    if (sizeListeners.size > 0) return;
    sizeObserver?.disconnect();
    sizeObserver = null;
  };
};

/**
 * Reactive dither measurements shared by the chart components: the cell size
 * as `--dither-cell` resolves on the element (re-read on theme changes) and
 * the element's content width. Attach with `{@attach measure.attach}`.
 */
export class DitherMeasure {
  cell = $state(2);
  width = $state(0);
  height = $state(0);
  #override: () => number | undefined;

  constructor(override: () => number | undefined = () => undefined) {
    this.#override = override;
    this.cell = override() ?? 2;
  }

  attach: Attachment<HTMLElement | SVGElement> = (node) => {
    const read = () => {
      this.cell = this.#override() ?? readDitherCell(node);
    };
    read();
    const unobserve = observeSize(node, ({ width, height }) => {
      this.width = Math.round(width);
      this.height = Math.round(height);
    });
    const unsubscribe = subscribeToTheme(read);
    $effect(() => {
      // A changed override re-reads without waiting for a theme change.
      this.#override();
      read();
    });
    return () => {
      unobserve();
      unsubscribe();
    };
  };
}

/** A stable id prefix safe inside `url(#…)` references. */
export const svgId = (id: string) => `d${id.replace(/[^a-zA-Z0-9]/g, "")}`;

/** Round to one decimal so SVG paths stay short. */
export const round1 = (value: number) => Math.round(value * 10) / 10;

/** Counts the effects that read it: the first one subscribes and the last one to go unsubscribes. */
const trackDecoration = createSubscriber(subscribeToTheme);

const readDecoration = (): FillVariant => {
  const value = document.documentElement.getAttribute("data-theme-decoration");
  return value === null || value === "dither" ? "gradient" : "solid";
};

/**
 * The fill a chart uses when the caller sets none: dithered under themes
 * whose decoration is `dither` (and outside themed apps), flat otherwise.
 * Reading it never writes state, so this is safe inside `$derived`.
 */
export const themeFill = (): FillVariant => {
  if (typeof document === "undefined") return "gradient";
  trackDecoration();
  return readDecoration();
};
