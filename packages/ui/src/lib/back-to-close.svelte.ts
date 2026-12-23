import { getContext, setContext, untrack } from "svelte";

/**
 * Lets the Back button close the top dialog, panel, sheet or phone menu before it leaves the page.
 * History belongs to the app's router, so the app provides it and this package only reports layers.
 */
export interface BackToCloseHost {
  /** Called when a layer opens. Returns what to call once it has closed. */
  layerOpened: () => () => void;
}

const key = Symbol("openpost-back-to-close");

export const provideBackToClose = (host: BackToCloseHost) => setContext(key, host);

export function closeOnBack(isOpen: () => boolean): void {
  const host = getContext<BackToCloseHost | undefined>(key);
  if (!host) return;
  $effect(() => {
    if (isOpen()) return untrack(() => host.layerOpened());
  });
}

/**
 * Closes the top layer the way Escape does, so a layer that ignores Escape while it is busy, or
 * asks before discarding work, answers a gesture and the Back button the same way.
 */
export function dismissTopLayer(): void {
  document.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
  );
}
