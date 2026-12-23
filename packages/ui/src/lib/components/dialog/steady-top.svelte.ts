import { tick } from "svelte";
import type { Attachment } from "svelte/attachments";

const MARGIN = 16;

/**
 * A centred dialog that grows moves both of its edges, so the title slides away from the reader.
 * This keeps the dialog centred while its content loads. From the first press or key on, it grows
 * downwards instead, and the top edge only moves when the dialog would run off the window.
 */
export class SteadyTop {
  /** Undefined while CSS places the dialog: full screens, bottom sheets and custom positions. */
  top = $state<number>();

  attach: Attachment<HTMLElement> = (node) => {
    let measured = false;
    let used = false;
    let windowHeight = innerHeight;
    const centred = (height: number) => Math.max(MARGIN, (innerHeight - height) / 2);
    const place = (height: number) => {
      if (!measured) {
        measured = true;
        const byTransform = getComputedStyle(node).translate.split(" ")[1] === "-50%";
        this.top = byTransform ? centred(height) : undefined;
      } else if (this.top !== undefined) {
        const lowest = innerHeight - MARGIN - height;
        this.top = used ? Math.max(MARGIN, Math.min(this.top, lowest)) : centred(height);
      }
    };
    const size = new ResizeObserver(([entry]) => {
      const height = entry?.borderBoxSize[0]?.blockSize;
      // A kept-alive dialog that was hidden starts over the next time it shows.
      if (!height) measured = used = false;
      else if (innerHeight === windowHeight) place(height);
    });
    size.observe(node);
    const recentre = async () => {
      windowHeight = innerHeight;
      this.top = undefined;
      await tick();
      measured = false;
      place(node.offsetHeight);
    };
    const use = () => {
      used = true;
    };
    const listeners = new AbortController();
    const { signal } = listeners;
    addEventListener("resize", recentre, { signal });
    node.addEventListener("pointerdown", use, { signal, capture: true });
    node.addEventListener("keydown", use, { signal, capture: true });
    return () => {
      size.disconnect();
      listeners.abort();
    };
  };
}
