<script lang="ts">
  import { Select as SelectPrimitive } from "bits-ui";
  import SelectPortal from "./select-portal.svelte";
  import { cn, type WithoutChild } from "../../utils.js";
  import type { ComponentProps } from "svelte";
  import type { WithoutChildrenOrChild } from "../../utils.js";

  let {
    ref = $bindable(null),
    class: className,
    sideOffset = 4,
    portalProps,
    children,
    preventScroll = true,
    ...restProps
  }: WithoutChild<SelectPrimitive.ContentProps> & {
    portalProps?: WithoutChildrenOrChild<ComponentProps<typeof SelectPortal>>;
  } = $props();
</script>

<SelectPortal {...portalProps}>
  <SelectPrimitive.Content
    bind:ref
    {sideOffset}
    {preventScroll}
    data-slot="select-content"
    class={cn(
      "relative isolate z-50 max-h-[min(70dvh,28rem,var(--bits-select-content-available-height,var(--bits-combobox-content-available-height,100dvh)))] min-w-[min(8rem,calc(100vw-1rem))] max-w-[calc(100vw-1rem)] wrap-anywhere origin-[var(--bits-select-content-transform-origin,var(--bits-combobox-content-transform-origin))] overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-(--theme-shadow-popover) duration-100 data-[side=bottom]:slide-in-from-top-1 data-[side=inline-end]:slide-in-from-start-1 data-[side=inline-start]:slide-in-from-end-1 data-[side=left]:slide-in-from-right-1 data-[side=right]:slide-in-from-left-1 data-[side=top]:slide-in-from-bottom-1 **:data-[slot$=-item]:focus:bg-primary/10 **:data-[slot$=-item]:data-highlighted:bg-primary/10 **:data-[slot$=-separator]:bg-foreground/5 **:data-[slot$=-trigger]:focus:bg-primary/10 **:data-[slot$=-trigger]:aria-expanded:bg-primary/10! **:data-[variant=destructive]:**:text-accent-foreground! **:data-[variant=destructive]:text-accent-foreground! **:data-[variant=destructive]:focus:bg-foreground/10! data-open:animate-in data-open:fade-in-0 data-open:zoom-in-98 motion-reduce:animate-none!",
      className,
    )}
    {...restProps}
  >
    <SelectPrimitive.Viewport
      data-slot="select-viewport"
      class={cn(
        "max-h-[inherit] min-h-0 w-full min-w-[min(calc(100vw-1rem-2px),var(--bits-select-anchor-width,var(--bits-combobox-anchor-width)))] scroll-my-1 overflow-y-auto overscroll-contain",
      )}
    >
      {@render children?.()}
    </SelectPrimitive.Viewport>
  </SelectPrimitive.Content>
</SelectPortal>
