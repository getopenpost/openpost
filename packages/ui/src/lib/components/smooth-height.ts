import type { Attachment } from "svelte/attachments";
import { EASE_OUT, reducedMotion } from "../motion.js";

/**
 * Eases a surface to its new height when its content is swapped, such as a wizard step or a
 * loading state that turned into a form. Sections that open are handled in CSS (`style.css`), so
 * this only acts on heights that would otherwise jump.
 *
 * The end of the ease is `auto`, not a measured height: an image or a list that arrives halfway
 * would otherwise leave the surface cut off until the ease ends. `style.css` lets these surfaces
 * ease to `auto`; browsers that cannot show the new height at once.
 */
export const smoothHeight: Attachment<HTMLElement> = (node) => {
  if (!CSS.supports("interpolate-size", "allow-keywords")) return;
  let shown = node.offsetHeight;
  let growth: Animation | undefined;
  // A surface that is still opening takes its new height at once, or it would open half drawn.
  const opening = () => node.getAnimations().some((animation) => animation !== growth);
  const changes = new MutationObserver(() => {
    if (node.dataset.state === "closed" || reducedMotion()) return;
    const from = growth ? node.offsetHeight : shown;
    growth?.cancel();
    growth = undefined;
    shown = node.offsetHeight;
    if (!from || Math.abs(shown - from) < 4 || opening()) return;
    const animation = node.animate(
      [
        { height: `${from}px`, overflow: "hidden" },
        { height: "auto", overflow: "hidden" },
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
