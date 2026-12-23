/**
 * Pointer, keyboard and legend mechanics shared by the polar charts (donut and
 * radar). Each chart keeps its own geometry and hit testing.
 */

type Point = { x: number; y: number };

const ARROW_STEPS = new Map([
  ["ArrowDown", 1],
  ["ArrowLeft", -1],
  ["ArrowRight", 1],
  ["ArrowUp", -1],
]);

/**
 * The position a scrubbing key moves to in a list of `count` entries, wrapping
 * at both ends. `current` is -1 when nothing is selected; arrows then start at
 * the first entry. Returns undefined for keys that do not scrub.
 */
export function wrappingPosition(key: string, current: number, count: number): number | undefined {
  if (count <= 0) return undefined;
  const step = ARROW_STEPS.get(key);
  if (step !== undefined) return current === -1 ? 0 : (current + step + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return undefined;
}

/**
 * Coalesces pointer moves over an SVG to one `onmove` per animation frame, in
 * coordinates relative to the element's box. Create it during component
 * initialisation so a pending frame is cancelled on unmount.
 */
export class FramePointer {
  #frame = 0;
  #point: Point | null = null;
  #onmove: (point: Point) => void;
  #onleave: () => void;

  constructor(onmove: (point: Point) => void, onleave: () => void) {
    this.#onmove = onmove;
    this.#onleave = onleave;
    $effect(() => () => cancelAnimationFrame(this.#frame));
  }

  move = (event: PointerEvent) => {
    this.#point = boxPoint(event);
    if (this.#frame !== 0) return;
    this.#frame = requestAnimationFrame(() => {
      this.#frame = 0;
      if (this.#point !== null) this.#onmove(this.#point);
    });
  };

  leave = () => {
    this.#point = null;
    cancelAnimationFrame(this.#frame);
    this.#frame = 0;
    this.#onleave();
  };
}

/** The pointer position relative to the event target's bounding box. */
export function boxPoint(event: MouseEvent): Point {
  // SAFETY: chart pointer handlers are attached to elements, so the current target is one.
  const box = (event.currentTarget as Element).getBoundingClientRect();
  return { x: event.clientX - box.left, y: event.clientY - box.top };
}

/**
 * Which series a chart spotlights: the hovered or keyboard-focused one, else
 * the one a click locked. Legend rows hover, focus and lock through `legend`.
 */
export class ChartSpotlight {
  hovered = $state<number | null>(null);
  locked = $state<number | null>(null);
  #interactive: () => boolean;
  #outside: () => number | null;
  readonly focus = $derived.by(() =>
    this.#interactive() ? (this.hovered ?? this.locked ?? this.#outside()) : null,
  );

  /** `outside` is a series lit from the page, such as by a control that lists the series. */
  constructor(interactive: () => boolean, outside: () => number | null = () => null) {
    this.#interactive = interactive;
    this.#outside = outside;
  }

  /** Whether `index` is dimmed because another series is in focus. */
  dims(index: number): boolean {
    return this.focus !== null && this.focus !== index;
  }

  toggleLock(index: number | null) {
    this.locked = this.locked === index ? null : index;
  }

  /** Attributes and handlers for an interactive legend button. */
  legend(index: number) {
    return {
      "aria-pressed": this.locked === index,
      onpointerenter: () => (this.hovered = index),
      onpointerleave: () => (this.hovered = null),
      onfocus: () => (this.hovered = index),
      onblur: () => (this.hovered = null),
      onclick: () => this.toggleLock(index),
      onkeydown: (event: KeyboardEvent) => {
        if (event.key === "Escape") this.locked = null;
      },
    };
  }
}
