<script lang="ts" module>
  export type DialogMobileLayout = "center" | "fullscreen" | "sheet";
  export type DialogSize = "default" | "wide";
</script>

<script lang="ts">
  import { Dialog as DialogPrimitive } from "bits-ui";
  import { preserveOpeningFocus } from "../opening-focus";
  import DialogPortal from "./dialog-portal.svelte";
  import type { Snippet } from "svelte";
  import DialogOverlay from "./dialog-overlay.svelte";
  import { cn, type WithoutChildrenOrChild } from "../../utils.js";
  import type { ComponentProps } from "svelte";
  import { Button } from "../button/index.js";
  import { getUiMessages } from "../../messages.js";
  const m = getUiMessages();
  import { ThemeIcon } from "../../themes/icons/index.js";
  import DragHandle from "../drag-handle.svelte";
  import { smoothHeight } from "../smooth-height.js";
  import { getLayerDismiss } from "../layer-context.js";
  import { provideLayerDialog } from "../stopped-outside-press.svelte.js";
  import { dragToDismiss } from "../panel/drag.js";
  import { SteadyTop } from "./steady-top.svelte.js";

  let {
    ref = $bindable(null),
    class: className,
    portalProps,
    overlayProps,
    children,
    showCloseButton = true,
    onOpenAutoFocus,
    trapFocus = true,
    mobileLayout = "center",
    size = "default",
    ...restProps
  }: WithoutChildrenOrChild<DialogPrimitive.ContentProps> & {
    portalProps?: WithoutChildrenOrChild<ComponentProps<typeof DialogPortal>>;
    overlayProps?: ComponentProps<typeof DialogOverlay>;
    children: Snippet;
    showCloseButton?: boolean;
    /**
     * How the dialog sits below the `sm` breakpoint. `center` floats a card, `fullscreen`
     * fills the screen (tasks with a footer), `sheet` rises from the bottom edge (pickers
     * and short forms). From `sm` up every layout is a centred card.
     */
    mobileLayout?: DialogMobileLayout;
    /** `wide` is for landscape tasks: a preview or picker beside its controls. */
    size?: DialogSize;
  } = $props();

  // From `sm` up a dialog is at most 40rem tall. Longer forms belong in a Panel.
  // Horizontal centring uses `inset-x-0 mx-auto` so it is direction-safe and a call site's
  // width classes never have to undo a translate. Vertical placement is per layout.
  const mobileLayouts = {
    center:
      "top-1/2 max-h-[calc(100dvh-2rem)] sm:max-h-[min(40rem,calc(100dvh-2rem))] max-w-[calc(100%-2rem)] -translate-y-1/2 rounded-xl",
    fullscreen:
      "top-0 h-dvh max-h-dvh max-w-none rounded-none sm:top-1/2 sm:h-auto sm:max-h-[min(40rem,calc(100dvh-2rem))] sm:-translate-y-1/2 sm:rounded-xl",
    sheet:
      "top-auto bottom-0 max-h-[calc(100dvh-0.75rem)] max-w-none rounded-t-xl rounded-b-none sm:top-1/2 sm:bottom-auto sm:max-h-[min(40rem,calc(100dvh-2rem))] sm:-translate-y-1/2 sm:rounded-xl",
  } satisfies Record<DialogMobileLayout, string>;

  const sizes = {
    default: "sm:max-w-sm",
    wide: "sm:max-w-[min(56rem,calc(100%-2rem))]",
  } satisfies Record<DialogSize, string>;

  const steady = new SteadyTop();
  let overlay = $state<HTMLElement | null>(null);
  provideLayerDialog(() => ref);
  const drag = dragToDismiss({
    enabled: () => mobileLayout === "sheet" && matchMedia("(width < 40rem)").matches,
    overlay: () => overlay,
    requestClose: getLayerDismiss(),
  });

  function handleOpenAutoFocus(event: Event) {
    preserveOpeningFocus(event, () => ref, onOpenAutoFocus, { trapFocus });
  }
</script>

<DialogPortal {...portalProps}>
  <DialogOverlay bind:ref={overlay} {...overlayProps} />
  <DialogPrimitive.Content
    bind:ref
    {trapFocus}
    data-slot="dialog-content"
    onOpenAutoFocus={handleOpenAutoFocus}
    class={cn(
      "fixed inset-x-0 z-50 mx-auto grid w-full grid-cols-1 gap-4 overflow-y-auto overscroll-contain bg-background p-(--dialog-padding) text-(length:--app-text-ui)/relaxed shadow-(--theme-shadow-dialog) ring-1 ring-foreground/10 outline-none",
      "transition-[opacity,transform] duration-(--theme-motion-entry-duration) ease-(--theme-motion-entry-easing) starting:opacity-0 data-closed:pointer-events-none! data-closed:opacity-0 data-closed:duration-(--theme-duration-fast)",
      "motion-safe:starting:transform-(--dialog-transform) motion-safe:data-closed:transform-(--dialog-transform)",
      "[--dialog-padding:1rem] [--dialog-transform:translateY(0.5rem)_scale(0.97)]",
      mobileLayout === "fullscreen" && "max-sm:[--dialog-transform:translateY(10%)]",
      mobileLayout === "sheet" &&
        "max-sm:ease-[cubic-bezier(0.32,0.72,0,1)] max-sm:[--dialog-transform:translateY(100%)] max-sm:*:data-[slot=dialog-header]:touch-none max-sm:*:data-[slot=dialog-header]:select-none",
      mobileLayouts[mobileLayout],
      sizes[size],
      className,
    )}
    {...restProps}
  >
    {#snippet child({ props })}
      <div
        {...props}
        data-has-close={showCloseButton || undefined}
        style:top={steady.top === undefined ? undefined : `${steady.top}px`}
        style:translate={steady.top === undefined ? undefined : "none"}
        {@attach steady.attach}
        {@attach drag}
        {@attach smoothHeight}
      >
        {#if mobileLayout === "sheet"}<DragHandle class="sm:hidden" />{/if}
        {@render children?.()}
        {#if showCloseButton}
          <DialogPrimitive.Close data-slot="dialog-close">
            {#snippet child({ props })}
              <Button
                variant="ghost"
                class="absolute end-2 top-2 min-h-8 min-w-8 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11"
                size="icon-sm"
                {...props}
              >
                <ThemeIcon role="close" />
                <span class="sr-only">{m.common_close()}</span>
              </Button>
            {/snippet}
          </DialogPrimitive.Close>
        {/if}
      </div>
    {/snippet}
  </DialogPrimitive.Content>
</DialogPortal>
