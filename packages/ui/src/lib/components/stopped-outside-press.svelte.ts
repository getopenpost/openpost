/**
 * bits-ui closes a menu, popover or select on an outside press only when that
 * pointerdown bubbles to the document; a press whose propagation was stopped
 * counts as handled and keeps the layer open. Editor canvases, timeline clips,
 * rulers and drag handles stop pointerdown to keep their gestures from parent
 * handlers, so without this a menu opened over them could only be dismissed by
 * pressing somewhere else.
 *
 * Root wrappers call this. While the layer is open, a primary press outside
 * floating layers and unrelated dialogs that never reached the document closes it.
 * Presses that do reach the document are left to bits-ui.
 */

import { getContext, setContext } from "svelte";

type Dialog = () => HTMLElement | null;
const host = Symbol("dialog");
export const provideLayerDialog = (dialog: Dialog) => setContext(host, dialog);

type Layer = { close: () => void; dialog?: Dialog };

const layers = new Set<Layer>();
const pending = new Map<PointerEvent, ReturnType<typeof setTimeout>>();

function isOutside(target: EventTarget | null): target is Element {
  return (
    target instanceof Element &&
    !target.closest('[data-bits-floating-content-wrapper], [role="menu"], [role="listbox"]')
  );
}

function onCapture(event: PointerEvent): void {
  if (event.button !== 0 || (event.pointerType === "touch" && !event.isPrimary)) return;
  const target = event.target;
  if (!isOutside(target)) return;
  // A canvas inside the dialog that owns the menu is outside the menu.
  // Leave presses in a different dialog (such as a confirmation) alone.
  const dialog = target.closest('[role="dialog"], [role="alertdialog"]');
  const outside = [...layers].filter((layer) => !dialog || layer.dialog?.() === dialog);
  if (!outside.length) return;
  pending.set(
    event,
    setTimeout(() => {
      pending.delete(event);
      for (const layer of outside) if (layers.has(layer)) layer.close();
    }),
  );
}

function onBubble(event: PointerEvent): void {
  clearTimeout(pending.get(event));
  pending.delete(event);
}

function listen(on: boolean): void {
  if (on) {
    window.addEventListener("pointerdown", onCapture, true);
    document.addEventListener("pointerdown", onBubble);
  } else {
    for (const timer of pending.values()) clearTimeout(timer);
    pending.clear();
    window.removeEventListener("pointerdown", onCapture, true);
    document.removeEventListener("pointerdown", onBubble);
  }
}

export function closeOnStoppedOutsidePress(isOpen: () => boolean, close: () => void): void {
  const dialog = getContext<Dialog | undefined>(host);
  $effect(() => {
    if (!isOpen()) return;
    const layer: Layer = { close, dialog };
    if (layers.size === 0) listen(true);
    layers.add(layer);
    return () => {
      layers.delete(layer);
      if (layers.size === 0) listen(false);
    };
  });
}
