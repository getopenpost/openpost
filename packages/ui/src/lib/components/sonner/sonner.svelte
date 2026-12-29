<script lang="ts">
  import { Toaster as SonnerToaster, toast, type ToasterProps as SonnerProps } from "svelte-sonner";
  import { onDestroy } from "svelte";
  import { mode } from "mode-watcher";
  import { ProtectedIcon, ThemeIcon } from "../../themes/icons/index.js";

  let { ...restProps }: SonnerProps = $props();

  /** A message that never leaves by itself needs a way out, unless its caller says no. */
  $effect(() => {
    for (const message of toast.getActiveToasts()) {
      if ((message.duration ?? restProps.duration) === Infinity) message.closeButton ??= true;
    }
  });

  /** Long enough to read a message under a still pointer. */
  const REST_MS = 8000;
  let rest: ReturnType<typeof setTimeout> | undefined;
  let place = "";
  let resting = false;
  onDestroy(() => clearTimeout(rest));

  /**
   * Sonner stops the clock of every message while a pointer is over them, and has no end for it:
   * a pointer left there, one that crawls out by a pixel, or a touch the page turns into a scroll
   * would keep a message for good. Telling it the pointer left lets the clock run again.
   */
  function letGo(list: HTMLElement, pressed: boolean): void {
    clearTimeout(rest);
    if (pressed) list.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    list.dispatchEvent(new MouseEvent("mouseleave", { clientX: -1e4, clientY: -1e4 }));
  }

  function hold(event: MouseEvent & { currentTarget: HTMLElement }): void {
    const list = event.currentTarget;
    const next = `${event.clientX},${event.clientY}`;
    if (next === place && event.type !== "pointerdown") {
      // The browser repeats the last position whenever the page under a still pointer changes.
      if (resting) event.stopImmediatePropagation();
      return;
    }
    place = next;
    resting = false;
    clearTimeout(rest);
    rest = setTimeout(() => {
      resting = true;
      letGo(list, true);
    }, REST_MS);
  }

  function leave(event: MouseEvent & { currentTarget: HTMLElement }): void {
    if (!event.isTrusted) return;
    place = "";
    letGo(event.currentTarget, false);
  }

  /** Runs before Sonner's own handler. Svelte supports it, but its types leave it out. */
  const enterFirst = { onmouseentercapture: hold };
</script>

<SonnerToaster
  data-slot="toaster"
  theme={mode.current}
  class="toaster group"
  offset={{ bottom: "calc(var(--toast-bottom-clearance, 0px) + 24px)" }}
  mobileOffset={{
    top: "calc(env(safe-area-inset-top, 0px) + 4rem)",
    bottom: "calc(var(--toast-bottom-clearance, 0px) + 16px)",
  }}
  {...enterFirst}
  onmousemovecapture={hold}
  onpointerdown={hold}
  onmouseleave={leave}
  onpointercancel={(event) => letGo(event.currentTarget, true)}
  style="--normal-bg: var(--popover); --normal-text: var(--popover-foreground); --normal-border: var(--border);"
  {...restProps}
>
  {#snippet loadingIcon()}
    <ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
  {/snippet}
  {#snippet successIcon()}<ProtectedIcon icon="success" class="size-4" />{/snippet}
  {#snippet errorIcon()}<ProtectedIcon icon="error" class="size-4" />{/snippet}
  {#snippet infoIcon()}<ProtectedIcon icon="info" class="size-4" />{/snippet}
  {#snippet warningIcon()}<ProtectedIcon icon="warning" class="size-4" />{/snippet}
</SonnerToaster>

<style>
  /* Undo has to be there while the hand is still near. */
  :global([data-sonner-toaster] [data-sonner-toast]) {
    transition:
      transform 240ms cubic-bezier(0.16, 1, 0.3, 1),
      opacity 240ms cubic-bezier(0.16, 1, 0.3, 1),
      height 240ms cubic-bezier(0.16, 1, 0.3, 1),
      box-shadow 200ms;
  }

  /* Custom messages are not styled below, so the font is set for all of them here. */
  :global([data-sonner-toaster][data-x-position]) {
    font-family: inherit;
  }

  /* One quiet surface for every message. The icon carries the tone. */
  :global([data-sonner-toast][data-styled="true"]) {
    padding: 0.625rem 0.75rem;
    box-shadow: var(--theme-shadow-popover);
  }

  :global([data-sonner-toast][data-styled="true"] [data-content]) {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  :global([data-sonner-toast][data-styled="true"]) :global([data-title]) {
    font-weight: 500;
  }

  :global([data-sonner-toaster] [data-sonner-toast][data-styled="true"] [data-description]) {
    color: var(--muted-foreground);
  }

  :global([data-sonner-toast][data-type="success"] [data-icon]) {
    color: var(--success-foreground);
  }

  :global([data-sonner-toast][data-type="warning"] [data-icon]) {
    color: var(--warning-foreground);
  }

  :global([data-sonner-toast][data-type="error"] [data-icon]) {
    color: var(--destructive);
  }

  /* The close button sits in the row instead of hanging off the corner. */
  :global([data-sonner-toaster] [data-sonner-toast][data-styled="true"] [data-close-button]) {
    position: static;
    order: 1;
    flex-shrink: 0;
    transform: none;
    border: 0;
    background: transparent;
    color: var(--muted-foreground);
  }

  :global([data-sonner-toaster] [data-sonner-toast][data-styled="true"] [data-close-button]:hover) {
    background: var(--accent);
    color: var(--accent-foreground);
  }

  /* On touch the buttons keep the size of their text; the area around them takes the tap. */
  @media (pointer: coarse) {
    :global([data-sonner-toast][data-styled="true"] :is([data-button], [data-close-button])) {
      position: relative;
      min-width: 0;
      min-height: 0;
    }

    :global([data-sonner-toast][data-styled="true"] [data-button]) {
      height: 1.75rem;
      padding-inline: 0.625rem;
      font-size: 0.8125rem;
    }

    :global([data-sonner-toaster] [data-sonner-toast][data-styled="true"] [data-close-button]) {
      position: relative;
      width: 1.75rem;
      height: 1.75rem;
    }

    :global(
      [data-sonner-toast][data-styled="true"] :is([data-button], [data-close-button])::after
    ) {
      position: absolute;
      inset: -0.5rem;
      content: "";
    }
  }

  @media (max-width: 600px) {
    :global([data-sonner-toaster][data-x-position]) {
      left: var(--mobile-offset-left);
      right: var(--mobile-offset-right);
      width: auto;
      transform: none !important;
      transition: none;
    }

    :global([data-sonner-toaster][data-x-position] [data-sonner-toast]) {
      width: 100%;
    }
  }
</style>
