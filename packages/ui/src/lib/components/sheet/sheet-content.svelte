<script lang="ts" module>
  export type Side = "top" | "right" | "bottom" | "left";
</script>

<script lang="ts">
  import { Dialog as SheetPrimitive } from "bits-ui";
  import type { Snippet } from "svelte";
  import SheetPortal from "./sheet-portal.svelte";
  import SheetOverlay from "./sheet-overlay.svelte";
  import { Button } from "../button/index.js";
  import { ThemeIcon } from "../../themes/icons/index.js";
  import { cn, type WithoutChildrenOrChild } from "../../utils.js";
  import type { ComponentProps } from "svelte";
  import DragHandle from "../drag-handle.svelte";
  import { getLayerDismiss } from "../layer-context.js";
  import { provideLayerDialog } from "../stopped-outside-press.svelte.js";
  import { dragToDismiss } from "../panel/drag.js";
  import { getUiMessages } from "../../messages.js";
  const m = getUiMessages();

  let {
    ref = $bindable(null),
    class: className,
    side = "right",
    showCloseButton = true,
    modal = true,
    portalProps,
    children,
    ...restProps
  }: WithoutChildrenOrChild<SheetPrimitive.ContentProps> & {
    portalProps?: WithoutChildrenOrChild<ComponentProps<typeof SheetPortal>>;
    side?: Side;
    showCloseButton?: boolean;
    modal?: boolean;
    children: Snippet;
  } = $props();

  let overlay = $state<HTMLElement | null>(null);
  provideLayerDialog(() => ref);
  const drag = dragToDismiss({
    enabled: () => side === "bottom",
    overlay: () => overlay,
    requestClose: getLayerDismiss(),
  });
</script>

<SheetPortal {...portalProps}>
  {#if modal}<SheetOverlay bind:ref={overlay} />{/if}
  <SheetPrimitive.Content
    bind:ref
    data-slot="sheet-content"
    data-has-close={showCloseButton || undefined}
    data-side={side}
    class={cn(
      "fixed z-50 flex max-h-dvh flex-col overflow-y-auto overscroll-contain bg-background bg-clip-padding text-(length:--app-text-ui)/relaxed shadow-(--theme-shadow-dialog) data-[side=bottom]:inset-x-0 data-[side=bottom]:bottom-0 data-[side=bottom]:h-auto data-[side=bottom]:border-t data-[side=left]:inset-y-0 data-[side=left]:start-0 data-[side=left]:h-full data-[side=left]:w-3/4 data-[side=left]:border-e data-[side=right]:inset-y-0 data-[side=right]:end-0 data-[side=right]:h-full data-[side=right]:w-3/4 data-[side=right]:border-s data-[side=top]:inset-x-0 data-[side=top]:top-0 data-[side=top]:h-auto data-[side=top]:border-b data-[side=left]:sm:max-w-sm data-[side=right]:sm:max-w-sm",
      // Transitions, never keyframes: a bottom sheet follows the finger, and a side sheet
      // closed halfway leaves from where it is.
      side === "bottom"
        ? "transition-[opacity,transform] duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] data-closed:pointer-events-none! data-closed:duration-200 *:data-[slot=sheet-header]:touch-none *:data-[slot=sheet-header]:select-none motion-safe:starting:transform-[translateY(100%)] motion-safe:data-closed:transform-[translateY(100%)] motion-reduce:starting:opacity-0 motion-reduce:data-closed:opacity-0"
        : [
            "transition-[opacity,transform] duration-(--theme-motion-entry-duration) ease-(--theme-motion-entry-easing) starting:opacity-0 data-closed:pointer-events-none! data-closed:opacity-0 data-closed:duration-(--theme-motion-exit-duration)",
            "motion-safe:starting:transform-(--sheet-away) motion-safe:data-closed:transform-(--sheet-away)",
            "data-[side=left]:[--sheet-away:translateX(-1.5rem)] data-[side=left]:rtl:[--sheet-away:translateX(1.5rem)] data-[side=right]:[--sheet-away:translateX(1.5rem)] data-[side=right]:rtl:[--sheet-away:translateX(-1.5rem)] data-[side=top]:[--sheet-away:translateY(-1.5rem)]",
          ],
      className,
    )}
    trapFocus={modal}
    preventScroll={modal}
    interactOutsideBehavior={modal ? "close" : "ignore"}
    {...restProps}
  >
    {#snippet child({ props })}
      <div {...props} {@attach drag}>
        {#if side === "bottom"}<DragHandle />{/if}
        {@render children?.()}
        {#if showCloseButton}
          <SheetPrimitive.Close data-slot="sheet-close">
            {#snippet child({ props })}
              <Button
                variant="ghost"
                class="absolute top-4 end-4 min-h-8 min-w-8 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11"
                size="icon-sm"
                {...props}
              >
                <ThemeIcon role="close" />
                <span class="sr-only">{m.common_close()}</span>
              </Button>
            {/snippet}
          </SheetPrimitive.Close>
        {/if}
      </div>
    {/snippet}
  </SheetPrimitive.Content>
</SheetPortal>
