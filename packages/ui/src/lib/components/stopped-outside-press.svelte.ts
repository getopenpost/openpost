/**
 * bits-ui closes a menu, popover or select on an outside press only when that
 * pointerdown bubbles to the document; a press whose propagation was stopped
 * counts as handled and keeps the layer open. Editor canvases, timeline clips,
 * rulers and drag handles stop pointerdown to keep their gestures from parent
 * handlers, so without this a menu opened over them could only be dismissed by
 * pressing somewhere else.
 *
 * Root wrappers call this. While the layer is open, a primary press outside
 * every floating layer and dialog that never reached the document closes it.
 * Presses that do reach the document are left to bits-ui.
 */

type Layer = { close: () => void };

const layers = new Set<Layer>();
const outsideLayers =
  '[data-bits-floating-content-wrapper], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

let pending: { event: PointerEvent; layers: Layer[]; reached: boolean } | null = null;

function onCapture(event: PointerEvent): void {
  if (event.button !== 0 || layers.size === 0) return;
  const target = event.target;
  if (!(target instanceof Element) || target.closest(outsideLayers)) return;
  const press = { event, layers: [...layers], reached: false };
  pending = press;
  // Runs once the whole dispatch is over, after bits-ui would have seen it.
  setTimeout(() => {
    if (pending === press) pending = null;
    if (press.reached) return;
    for (const layer of press.layers) if (layers.has(layer)) layer.close();
  });
}

function onBubble(event: PointerEvent): void {
  if (pending?.event === event) pending.reached = true;
}

function listen(on: boolean): void {
  if (on) {
    window.addEventListener("pointerdown", onCapture, true);
    document.addEventListener("pointerdown", onBubble);
  } else {
    window.removeEventListener("pointerdown", onCapture, true);
    document.removeEventListener("pointerdown", onBubble);
  }
}

export function closeOnStoppedOutsidePress(isOpen: () => boolean, close: () => void): void {
  $effect(() => {
    if (!isOpen()) return;
    const layer: Layer = { close };
    if (layers.size === 0) listen(true);
    layers.add(layer);
    return () => {
      layers.delete(layer);
      if (layers.size === 0) listen(false);
    };
  });
}
