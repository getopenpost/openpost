/**
 * How much of the window the on-screen keyboard covers. Browsers that shrink the page for the
 * keyboard report nothing here; iOS leaves the page as it is and only moves the visual viewport.
 */
export class KeyboardInset {
  inset = $state(0);
  /** Height left above the keyboard. */
  visible = $state(0);

  watch(content: () => HTMLElement | null): () => void {
    const view = window.visualViewport;
    if (!view) return () => {};
    let frame = 0;
    const read = () => {
      const covered = window.innerHeight - view.height - view.offsetTop;
      // Browser bars come and go within a smaller range, and pinch zoom is not a keyboard.
      const next = view.scale < 1.01 && covered > 80 ? Math.round(covered) : 0;
      const changed = next !== this.inset;
      this.inset = next;
      this.visible = Math.round(view.height);
      if (!changed) return;
      cancelAnimationFrame(frame);
      if (!next) return;
      frame = requestAnimationFrame(() => {
        const field = document.activeElement;
        if (field && content()?.contains(field)) field.scrollIntoView({ block: "nearest" });
      });
    };
    read();
    view.addEventListener("resize", read);
    view.addEventListener("scroll", read);
    return () => {
      cancelAnimationFrame(frame);
      view.removeEventListener("resize", read);
      view.removeEventListener("scroll", read);
      this.inset = 0;
    };
  }
}
