<script lang="ts" module>
  export type PanelSize = "sm" | "md" | "lg";
</script>

<script lang="ts">
  import { Dialog as PanelPrimitive } from "bits-ui";
  import type { Snippet } from "svelte";
  import { cn, type WithoutChildrenOrChild } from "../../utils.js";
  import { preserveOpeningFocus } from "../opening-focus.js";
  import { smoothHeight } from "../smooth-height.js";
  import { getPanelContext } from "./context.js";
  import { provideLayerDialog } from "../stopped-outside-press.svelte.js";
  import { dragToDismiss } from "./drag.js";
  import { KeyboardInset } from "./keyboard.svelte.js";

  /**
   * A card beside the page on desktop and a bottom drawer below `sm`. Give a form inside it
   * `class="contents"`, so its body scrolls and its footer stays put.
   */
  let {
    ref = $bindable(null),
    class: className,
    size = "md",
    portalProps,
    overlayProps,
    children,
    onOpenAutoFocus,
    ...restProps
  }: WithoutChildrenOrChild<PanelPrimitive.ContentProps> & {
    portalProps?: WithoutChildrenOrChild<PanelPrimitive.PortalProps>;
    overlayProps?: PanelPrimitive.OverlayProps;
    size?: PanelSize;
    children: Snippet;
  } = $props();

  const sizes = {
    sm: "sm:w-96",
    md: "sm:w-[30rem]",
    lg: "sm:w-[40rem]",
  } satisfies Record<PanelSize, string>;

  const panel = getPanelContext();
  const keyboard = new KeyboardInset();
  let overlay = $state<HTMLElement | null>(null);

  const isDrawer = () => matchMedia("(width < 40rem)").matches;
  provideLayerDialog(() => ref);
  const drag = dragToDismiss({
    enabled: isDrawer,
    overlay: () => overlay,
    requestClose: panel.requestClose,
  });

  $effect(() => {
    if (ref) return keyboard.watch(() => ref);
  });

  function handleOpenAutoFocus(event: Event) {
    preserveOpeningFocus(event, () => ref, onOpenAutoFocus, {
      trapFocus: true,
      // A keyboard that opens by itself would hide half of a drawer before it is read.
      initial: (content) =>
        matchMedia("(pointer: coarse)").matches
          ? content
          : content.querySelector<HTMLElement>(
              '[data-slot="panel-body"] :is(input, textarea, select, button, [contenteditable="true"]):not(:disabled, [readonly], [type="hidden"])',
            ),
    });
  }
</script>

<PanelPrimitive.Portal {...portalProps}>
  <PanelPrimitive.Overlay
    bind:ref={overlay}
    {...overlayProps}
    data-slot="panel-overlay"
    class="fixed inset-0 isolate z-50 bg-scrim/83 transition-opacity duration-(--theme-motion-entry-duration) ease-(--theme-easing) data-closed:pointer-events-none! data-closed:opacity-0 data-closed:duration-(--theme-motion-exit-duration) sm:bg-scrim/33 sm:dark:bg-scrim/50 starting:opacity-0"
  />
  <PanelPrimitive.Content
    bind:ref
    data-slot="panel-content"
    tabindex={-1}
    onOpenAutoFocus={handleOpenAutoFocus}
    class={cn(
      "group/panel fixed z-50 flex flex-col bg-background text-(length:--app-text-ui)/relaxed shadow-(--theme-shadow-dialog) ring-1 ring-foreground/10 outline-none data-closed:pointer-events-none!",
      "[--dialog-padding:0px] [--panel-padding:1rem] sm:[--panel-padding:1.25rem]",
      // Phone: a drawer. The skirt under it shows when it is pulled up past its open position.
      "max-sm:inset-x-0 max-sm:bottom-(--panel-keyboard,0px) max-sm:max-h-[min(92dvh,calc(var(--panel-visible,100dvh)-0.75rem))] max-sm:rounded-t-2xl max-sm:after:pointer-events-none max-sm:after:absolute max-sm:after:inset-x-0 max-sm:after:top-full max-sm:after:h-16 max-sm:after:bg-background",
      "max-sm:[--panel-away:translateY(100%)] max-sm:[--panel-entry:360ms] max-sm:[--panel-ease:cubic-bezier(0.32,0.72,0,1)] max-sm:[--panel-exit:220ms]",
      // Desktop: a card beside the page.
      "sm:inset-y-3 sm:end-3 sm:max-w-[calc(100%-1.5rem)] sm:rounded-xl sm:starting:opacity-0 sm:data-closed:opacity-0",
      "sm:[--panel-away:translateX(1.5rem)] sm:[--panel-ease:var(--theme-motion-entry-easing)] sm:[--panel-entry:var(--theme-motion-entry-duration)] sm:[--panel-exit:var(--theme-motion-exit-duration)] sm:rtl:[--panel-away:translateX(-1.5rem)]",
      "transition-[opacity,transform] duration-(--panel-entry) ease-(--panel-ease) data-closed:duration-(--panel-exit)",
      "motion-safe:starting:transform-(--panel-away) motion-safe:data-closed:transform-(--panel-away) motion-reduce:starting:opacity-0 motion-reduce:data-closed:opacity-0",
      // Typing on a small phone: the drawing gives its room to the field.
      "data-cramped:[&>[data-slot=dialog-stage]]:h-0",
      sizes[size],
      className,
    )}
    {...restProps}
  >
    {#snippet child({ props })}
      <div
        {...props}
        data-keyboard={keyboard.inset ? "" : undefined}
        data-cramped={keyboard.inset && keyboard.visible < 420 ? "" : undefined}
        style:--panel-keyboard={keyboard.inset ? `${keyboard.inset}px` : undefined}
        style:--panel-visible={keyboard.inset ? `${keyboard.visible}px` : undefined}
        {@attach drag}
        {@attach smoothHeight}
      >
        <div
          data-slot="panel-handle"
          aria-hidden="true"
          class="absolute inset-x-0 top-0 z-10 grid h-5 touch-none place-items-center sm:hidden"
        >
          <span class="h-1 w-9 rounded-full bg-foreground/20"></span>
        </div>
        {@render children?.()}
      </div>
    {/snippet}
  </PanelPrimitive.Content>
</PanelPrimitive.Portal>
