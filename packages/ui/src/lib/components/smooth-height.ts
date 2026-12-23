import type { Attachment } from "svelte/attachments";
import { EASE_OUT, reducedMotion } from "../motion.js";

/**
 * Eases a surface to its new height when its content is swapped, such as a wizard step or a
 * loading state that turned into a form. Sections that open are handled in CSS (`style.css`), so
 * this only acts on heights that would otherwise jump.
 */
export const smoothHeight: Attachment<HTMLElement> = (node) => {
  let shown = node.offsetHeight;
  let growth: Animation | undefined;
  const changes = new MutationObserver(() => {
    if (node.dataset.state === "closed" || reducedMotion()) return;
    const from = growth ? node.offsetHeight : shown;
    growth?.cancel();
    growth = undefined;
    const to = node.offsetHeight;
    shown = to;
    if (!from || Math.abs(to - from) < 4) return;
    const animation = node.animate(
      [
        { height: `${from}px`, overflow: "hidden" },
        { height: `${to}px`, overflow: "hidden" },
      ],
      { duration: 220, easing: EASE_OUT },
    );
    growth = animation;
    animation.onfinish = () => {
      if (growth === animation) growth = undefined;
    };
  });
  changes.observe(node, { childList: true, subtree: true });
  // Typing, disclosures and window resizes change the height without a jump to smooth.
  const size = new ResizeObserver(() => {
    if (!growth) shown = node.offsetHeight;
  });
  size.observe(node);
  return () => {
    changes.disconnect();
    size.disconnect();
    growth?.cancel();
  };
};
