import type { Attachment } from "svelte/attachments";
import { cubicOut } from "svelte/easing";

/** Strong ease-out for things that arrive, matching the themes' own entry curve. */
export const EASE_OUT = "cubic-bezier(0.16, 1, 0.3, 1)";

export function reducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

let byKeyboard = false;
if (typeof window !== "undefined") {
  window.addEventListener("keydown", () => (byKeyboard = true), { capture: true, passive: true });
  window.addEventListener("pointerdown", () => (byKeyboard = false), {
    capture: true,
    passive: true,
  });
}

/** A selection made from the keyboard, or under reduced motion, lands at once. */
function instant(): boolean {
  return byKeyboard || reducedMotion();
}

/**
 * For `animate:` in lists whose items change size. Svelte's own `flip` scales an item to its old
 * size, which stretches the words in it. This one only moves it, and stays still when it did not move.
 */
export function shift(
  _node: Element,
  { from, to }: { from: DOMRect; to: DOMRect },
  { duration = 180 }: { duration?: number } = {},
) {
  const x = from.left - to.left;
  const y = from.top - to.top;
  return {
    duration: (x || y) && !reducedMotion() ? duration : 0,
    easing: cubicOut,
    css: (_t: number, left: number) => `transform: translate(${x * left}px, ${y * left}px)`,
  };
}

/** The selected item of a tab strip, route nav or segmented control. */
const SELECTED =
  ':is([data-state="active"], [aria-current="page"], [aria-pressed="true"], [aria-selected="true"])';
const STATES = ["data-state", "aria-current", "aria-pressed", "aria-selected", "aria-checked"];

export interface GlideOptions {
  /** The part of an item that marks the selection. */
  indicator?: "::before" | "::after";
  duration?: number;
  /** Play only inside this ancestor, for marks that a theme recipe can turn off. */
  within?: string;
  /** Tabs that lead to separate pages share a name, so the mark glides on from the page before. */
  name?: string;
}

/** Where the mark of a named strip last stood, and when that strip left the page. */
const lastMark = new Map<
  string,
  { list: HTMLElement; left: number; width: number; gone: number }
>();

/**
 * Slides the selection mark from the previous item to the new one. The settled look stays in CSS:
 * this only plays the way there, so it can be interrupted and needs no extra element.
 */
export function glide({
  indicator = "::after",
  duration = 220,
  within,
  name,
}: GlideOptions = {}): Attachment<HTMLElement> {
  return (list) => {
    let selected = list.querySelector<HTMLElement>(SELECTED);
    let moving: Animation | undefined;
    // On a narrow screen the row scrolls, and the open tab can start past its edge.
    const reveal = (item: HTMLElement) => {
      const row = list.getBoundingClientRect();
      const tab = item.getBoundingClientRect();
      if (tab.left < row.left) list.scrollLeft -= row.left - tab.left + 24;
      else if (tab.right > row.right) list.scrollLeft += tab.right - row.right + 24;
    };
    const remember = () => {
      if (!name || !selected?.isConnected) return;
      const { left, width } = selected.getBoundingClientRect();
      if (width) lastMark.set(name, { list, left, width, gone: Infinity });
    };
    const slide = (item: HTMLElement, left: number, width: number) => {
      const to = item.getBoundingClientRect();
      if (!width || !to.width) return;
      moving = item.animate(
        [
          {
            opacity: 1,
            transformOrigin: "0 0",
            transform: `translateX(${left - to.left}px) scaleX(${width / to.width})`,
          },
          { opacity: 1, transformOrigin: "0 0", transform: "none" },
        ],
        { duration, easing: EASE_OUT, pseudoElement: indicator },
      );
    };
    const allowed = () => !instant() && (!within || Boolean(list.closest(within)));
    const opening = requestAnimationFrame(() => {
      const before = name ? lastMark.get(name) : undefined;
      if (selected) {
        reveal(selected);
        const fresh = before && before.list !== list && performance.now() - before.gone < 500;
        if (fresh && allowed()) slide(selected, before.left, before.width);
      }
      remember();
    });
    const follow = () => {
      const next = list.querySelector<HTMLElement>(SELECTED);
      const previous = selected;
      if (!next || next === previous) return;
      selected = next;
      reveal(next);
      remember();
      if (!previous?.isConnected || !allowed()) return;
      const from = previous.getBoundingClientRect();
      // A second press halfway: leave from where the mark is, not from the tab it was heading to.
      const midway =
        moving?.playState === "running"
          ? new DOMMatrixReadOnly(getComputedStyle(previous, indicator).transform)
          : undefined;
      const left = from.left + (midway?.e ?? 0);
      const width = from.width * (midway?.a ?? 1);
      const to = next.getBoundingClientRect();
      if (!from.width || !to.width || Math.abs(from.top - to.top) > 1) return;
      slide(next, left, width);
      // The mark has left: the item it came from must not fade out a second one.
      previous.animate([{ opacity: 0 }, { opacity: 0 }], { duration, pseudoElement: indicator });
    };
    const observer = new MutationObserver(follow);
    observer.observe(list, {
      attributeFilter: STATES,
      childList: true,
      subtree: true,
    });
    // Fonts, labels, badges and the window move the mark without selecting another tab.
    const size = new ResizeObserver(remember);
    size.observe(list);
    for (const item of list.children) size.observe(item);
    return () => {
      cancelAnimationFrame(opening);
      observer.disconnect();
      size.disconnect();
      const mine = name ? lastMark.get(name) : undefined;
      if (mine?.list === list) mine.gone = performance.now();
    };
  };
}

/** Shakes the fields a rejected form still needs. Call it after the invalid state has rendered. */
export function shakeInvalid(form: HTMLElement): void {
  if (reducedMotion()) return;
  for (const field of form.querySelectorAll<HTMLElement>('[aria-invalid="true"]')) {
    field.animate(
      [0, -5, 5, -3, 2, 0].map((x) => ({ transform: `translateX(${x}px)` })),
      { duration: 280, easing: "ease-out" },
    );
  }
}

const CHOSEN =
  ':is([aria-pressed="true"], [aria-current="page"], [aria-selected="true"], [aria-checked="true"], [data-state="active"], label:has([data-state="checked"]))';

/** Where the thumb of a named track last stood, and when that track left the page. */
const lastStood = new Map<
  string,
  { track: HTMLElement; thumb: [name: string, value: string][]; left: number }
>();

/**
 * Moves one thumb between the options of a segmented control. Put it on the track with the
 * `segments` class; the options themselves stay transparent. The thumb is a CSS transition, so a
 * second press redirects it mid-way. A control that every page of a set draws again, such as List,
 * Grid and Calendar, takes a shared `data-segments` name: its thumb then glides on from the page
 * before. `--thumb-fill` and `--thumb-shadow` dress the thumb for surfaces with their own colours.
 */
export const segments: Attachment<HTMLElement> = (track) => {
  let ready = 0;
  const name = track.dataset.segments;
  const before = name ? lastStood.get(name) : undefined;
  if (before && before.track !== track && performance.now() - before.left < 500 && !instant()) {
    for (const [property, value] of before.thumb) track.style.setProperty(property, value);
    track.setAttribute("data-chosen", "");
    // Drawn once where it stood, so the first placement is a move.
    void track.offsetWidth;
    track.setAttribute("data-ready", "");
  }
  const place = () => {
    const option = track.querySelector<HTMLElement>(CHOSEN);
    track.toggleAttribute("data-chosen", Boolean(option));
    if (!option) return;
    const jump = instant() && track.hasAttribute("data-ready");
    if (jump) track.removeAttribute("data-ready");
    const thumb: [string, string][] = [
      ["--thumb-x", `${option.offsetLeft}px`],
      ["--thumb-y", `${option.offsetTop}px`],
      ["--thumb-width", `${option.offsetWidth}px`],
      ["--thumb-height", `${option.offsetHeight}px`],
      // Themes give buttons their own corners.
      ["--thumb-radius", getComputedStyle(option).borderRadius],
    ];
    for (const [property, value] of thumb) track.style.setProperty(property, value);
    if (jump) {
      // Drawn once in its new place, so there is no way there to play.
      void track.offsetWidth;
      track.setAttribute("data-ready", "");
    }
    if (name) lastStood.set(name, { track, thumb, left: Infinity });
  };
  const changes = new MutationObserver(place);
  changes.observe(track, {
    attributeFilter: STATES,
    childList: true,
    subtree: true,
  });
  // Also runs once at the start, and again when fonts, labels or the track change size.
  const size = new ResizeObserver(() => {
    place();
    // The first placement must not slide in from the corner.
    ready ||= requestAnimationFrame(() => track.setAttribute("data-ready", ""));
  });
  size.observe(track);
  for (const option of track.children) size.observe(option);
  place();
  return () => {
    changes.disconnect();
    size.disconnect();
    cancelAnimationFrame(ready);
    const mine = name ? lastStood.get(name) : undefined;
    if (mine?.track === track) mine.left = performance.now();
  };
};

/** A small bounce for a mark that was just switched on by hand, such as a like. */
export function pop(mark: Element | null | undefined): void {
  if (!mark || reducedMotion()) return;
  mark.animate(
    [
      { transform: "scale(0.7)" },
      { transform: "scale(1.22)", offset: 0.45 },
      { transform: "none" },
    ],
    {
      duration: 320,
      easing: EASE_OUT,
    },
  );
}
