import { tabbable } from "tabbable";

export function preserveOpeningFocus(
  event: Event,
  getContent: () => HTMLElement | null,
  onOpenAutoFocus?: (event: Event) => void,
  {
    trapFocus = false,
    initial,
  }: {
    trapFocus?: boolean;
    /** Where focus starts when it is not the first control. */
    initial?: (content: HTMLElement) => HTMLElement | null | undefined;
  } = {},
) {
  onOpenAutoFocus?.(event);
  if (event.defaultPrevented) return;
  event.preventDefault();
  const content = getContent();
  if (!content) return;
  const previousFocus = content.ownerDocument.activeElement;
  // Bits defers opening focus to a frame. A choice made before that frame
  // must keep focus instead of being reset to the first control.
  content.ownerDocument.defaultView?.requestAnimationFrame(() => {
    if (getContent() !== content || !content.isConnected || content.dataset.state !== "open")
      return;
    const active = content.ownerDocument.activeElement;
    const first = tabbable(content, { includeContainer: false, getShadowRoot: true })[0];
    const start = initial?.(content) ?? first;
    // The focus trap sends focus that slipped out to the first control. That is not a choice.
    const pulledBack = active === first && start !== first;
    if (content.contains(active) && !pulledBack) return;
    // Closing a menu can restore outside focus while its dialog opens.
    // Trapped surfaces must still move focus inside after that restoration.
    if (!trapFocus && active !== previousFocus) return;
    (start ?? content).focus();
  });
}

/**
 * On touch, a list with a search field opens on its choices. Focusing the search would raise a
 * keyboard over them.
 */
export function initialWithoutKeyboard(content: HTMLElement): HTMLElement | undefined {
  if (!matchMedia("(pointer: coarse)").matches) return undefined;
  const first = tabbable(content, { includeContainer: false, getShadowRoot: true })[0];
  return first?.matches('input[type="search"]') ? content : undefined;
}
