import { tick } from "svelte";
import type { Attachment } from "svelte/attachments";
import { reducedMotion } from "../../motion.js";

/** Parts that always drag the drawer, whatever the body's scroll position is. */
const GRIP =
  '[data-slot="drag-handle"], [data-slot="panel-handle"], [data-slot="panel-header"], [data-slot="dialog-header"], [data-slot="sheet-header"], [data-slot="panel-content"] > [data-slot="dialog-stage"]';
const CONTROL =
  'button, a, input, textarea, select, [contenteditable="true"], [data-panel-no-drag]';

/** Pixels per millisecond that count as a flick. */
const FLICK = 0.5;
const SLACK = 48;
const STIFFNESS = 0.022;

/** Pulling past the open position gives less and less, and never more than SLACK. */
const resist = (pull: number) => SLACK * (1 - Math.exp(-pull / 120));
const unresist = (shown: number) => -120 * Math.log(1 - Math.min(shown, SLACK - 1) / SLACK);

interface DragOptions {
  enabled: () => boolean;
  /** Fades with the drag, so it always matches how far the drawer has gone. */
  overlay: () => HTMLElement | null;
  /** Returns false when the panel stays open. */
  requestClose: () => boolean;
}

/**
 * Lets a bottom drawer follow the finger and be thrown away. The header drags with any pointer.
 * The body drags by touch, and only for a downward pull that starts while nothing under the finger
 * can scroll up, so scrolling, text selection and sliders keep working.
 */
export function dragToDismiss({
  enabled,
  overlay,
  requestClose,
}: DragOptions): Attachment<HTMLElement> {
  return (node) => {
    let offset = 0;
    let grabbed = false;
    let pulled = 0;
    let startY = 0;
    let height = 1;
    let frame = 0;
    let leaving = false;
    let samples: { y: number; time: number }[] = [];

    const show = (next: number) => {
      offset = next;
      node.style.transform = `translateY(${next}px)`;
      const scrim = overlay();
      if (scrim) scrim.style.opacity = String(Math.min(1, Math.max(0, 1 - next / height)));
    };
    const release = () => {
      for (const element of [node, overlay()]) {
        element?.style.removeProperty("transition");
        element?.style.removeProperty("transform");
        element?.style.removeProperty("opacity");
      }
      grabbed = false;
      offset = 0;
    };

    /** Takes over from wherever the drawer is right now, including halfway through a motion. */
    const grab = (y: number) => {
      cancelAnimationFrame(frame);
      frame = 0;
      grabbed = true;
      height = node.offsetHeight || 1;
      const current = new DOMMatrix(getComputedStyle(node).transform).m42;
      node.style.transition = "none";
      overlay()?.style.setProperty("transition", "none");
      show(current);
      pulled = current < 0 ? -unresist(-current) : current;
      startY = y;
      samples = [];
    };
    const drag = (y: number, time: number) => {
      samples = [...samples.filter((sample) => time - sample.time < 100), { y, time }];
      const next = pulled + y - startY;
      show(next < 0 ? -resist(-next) : next);
    };
    const velocityAt = (time: number) => {
      const recent = samples.filter((sample) => time - sample.time < 100);
      const first = recent[0];
      const last = recent.at(-1);
      return first && last && last.time > first.time
        ? (last.y - first.y) / (last.time - first.time)
        : 0;
    };

    /** A critically damped spring that starts at the finger's speed. */
    const settle = (velocity: number) => {
      if (reducedMotion()) return release();
      const from = offset;
      const push = velocity + STIFFNESS * from;
      let started: number | undefined;
      const step = (now: number) => {
        started ??= now;
        const time = now - started;
        const next = (from + push * time) * Math.exp(-STIFFNESS * time);
        if (time > 60 && Math.abs(next) < 0.4) {
          frame = 0;
          return release();
        }
        show(next);
        frame = requestAnimationFrame(step);
      };
      frame = requestAnimationFrame(step);
    };
    const leave = async (velocity: number) => {
      leaving = true;
      await tick();
      if (!leaving) return;
      if (reducedMotion()) {
        // The closing fade in the class list takes it from here.
        node.style.removeProperty("transition");
        overlay()?.style.removeProperty("transition");
        return;
      }
      const left = Math.max(0, height - offset);
      const duration = Math.min(220, Math.max(100, left / Math.max(velocity, 0.01)));
      node.style.transition = `transform ${duration}ms cubic-bezier(0.25, 0.6, 0.5, 1)`;
      node.style.transform = "translateY(100%)";
      const scrim = overlay();
      if (scrim) {
        scrim.style.transition = `opacity ${duration}ms ease-out`;
        scrim.style.opacity = "0";
      }
    };
    const drop = (time: number) => {
      const velocity = velocityAt(time);
      const thrown = offset > 0 && velocity > FLICK;
      const pushedAway = offset > height * 0.4 && velocity > -0.1;
      if ((thrown || pushedAway) && requestClose()) void leave(velocity);
      else settle(velocity);
    };

    let pointer: AbortController | undefined;
    let touch: { x: number; y: number; dragging: boolean } | undefined;

    function interrupt() {
      pointer?.abort();
      pointer = undefined;
      touch = undefined;
      if (leaving || !grabbed) return;
      cancelAnimationFrame(frame);
      frame = 0;
      release();
    }

    const reopened = new MutationObserver(() => {
      if (node.dataset.state !== "open") return interrupt();
      // Reopened before the exit finished: come back from where it is.
      if (!leaving) return;
      leaving = false;
      grab(0);
      settle(0);
    });
    reopened.observe(node, { attributeFilter: ["data-state"] });

    const listeners = new AbortController();
    const { signal } = listeners;
    const ready = () => enabled() && node.dataset.state === "open";

    const isGrip = (target: EventTarget | null): target is Element => {
      if (!(target instanceof Element) || target.closest(CONTROL)) return false;
      const grip = target.closest(GRIP);
      return !!grip && node.contains(grip);
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!ready() || !event.isPrimary || event.button !== 0 || !isGrip(event.target)) return;
      const id = event.pointerId;
      const from = event.clientY;
      let dragging = frame !== 0;
      if (dragging) grab(from);
      pointer?.abort();
      const press = (pointer = new AbortController());
      const during = { signal: press.signal, capture: true };
      if (event.isTrusted) event.target.setPointerCapture(id);
      window.addEventListener(
        "pointermove",
        (move) => {
          if (move.pointerId !== id) return;
          if (!ready()) return interrupt();
          if (!dragging) {
            if (Math.abs(move.clientY - from) < 4) return;
            dragging = true;
            grab(move.clientY);
          }
          drag(move.clientY, move.timeStamp);
        },
        during,
      );
      const end = (up: PointerEvent) => {
        if (up.pointerId !== id) return;
        press.abort();
        pointer = undefined;
        if (!ready()) return interrupt();
        if (!dragging) return;
        if (up.type === "pointerup") drop(up.timeStamp);
        else settle(0);
      };
      window.addEventListener("pointerup", end, during);
      window.addEventListener("pointercancel", end, during);
      window.addEventListener("lostpointercapture", end, during);
    };

    const canPull = (target: Element) => {
      if (target.closest('[data-panel-no-drag], input[type="range"], [role="slider"]'))
        return false;
      // The caret and the selection handles belong to the field being edited.
      if (target === document.activeElement && target.matches("input, textarea")) return false;
      if (target.closest('[contenteditable="true"]')?.contains(document.activeElement))
        return false;
      for (let part: Element | null = target; part; part = part.parentElement) {
        if (part.scrollTop > 0) return false;
        if (part === node) break;
      }
      return true;
    };
    const onTouchStart = (event: TouchEvent) => {
      const point = event.touches[0];
      const target = event.target;
      if (touch?.dragging) settle(0);
      touch = undefined;
      if (!ready() || event.touches.length !== 1 || !point || !(target instanceof Element)) return;
      if (!node.contains(target) || target.closest(GRIP) || !canPull(target)) return;
      touch = { x: point.clientX, y: point.clientY, dragging: false };
    };
    const onTouchMove = (event: TouchEvent) => {
      const point = event.touches[0];
      if (!touch || !point) return;
      if (!touch.dragging) {
        const down = point.clientY - touch.y;
        const across = Math.abs(point.clientX - touch.x);
        if (down === 0 && across === 0) return;
        const selecting = !(getSelection()?.isCollapsed ?? true);
        if (down <= across || selecting || !event.cancelable) {
          touch = undefined;
          return;
        }
        touch.dragging = true;
        grab(point.clientY);
      }
      event.preventDefault();
      drag(point.clientY, event.timeStamp);
    };
    const onTouchEnd = (event: TouchEvent) => {
      if (!ready()) return interrupt();
      if (touch?.dragging) {
        if (event.type === "touchend") drop(event.timeStamp);
        else settle(0);
      }
      touch = undefined;
    };

    window.addEventListener("blur", interrupt, { signal });
    node.addEventListener("pointerdown", onPointerDown, { signal });
    node.addEventListener("touchstart", onTouchStart, { signal, passive: true });
    node.addEventListener("touchmove", onTouchMove, { signal, passive: false });
    node.addEventListener("touchend", onTouchEnd, { signal });
    node.addEventListener("touchcancel", onTouchEnd, { signal });
    return () => {
      listeners.abort();
      pointer?.abort();
      reopened.disconnect();
      cancelAnimationFrame(frame);
      // A scrim can outlive its sheet; without this it stays faded the next time it opens.
      leaving = false;
      release();
    };
  };
}
